import { Hono } from 'hono';
import type { Env, UserRecord } from './types';
import { t } from '../shared/i18n';
import { slapChannelFeedUrl } from '../shared/slapFeed';
import { generateId, markSubscribedAuthorArticlesRead, upsertFeedAndArticles } from './seedService';
import { slapChannelToParsedFeed } from './slapFeed';

type Variables = {
  user: UserRecord;
};

export const slapRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

async function resolveFolderId(
  db: Env['DB'],
  userId: string,
  folderName: string | null | undefined,
): Promise<string | null> {
  const clean = folderName?.trim().slice(0, 100);
  if (!clean) return null;
  const existing = await db.prepare('SELECT id FROM folders WHERE user_id = ? AND name = ? COLLATE NOCASE')
    .bind(userId, clean)
    .first<{ id: string }>();
  if (existing) return existing.id;

  const id = generateId('fld');
  await db.prepare(
    `INSERT OR IGNORE INTO folders (id, user_id, name, color, sort_order, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).bind(id, userId, clean, '#10b981', 10, new Date().toISOString()).run();
  const resolved = await db.prepare('SELECT id FROM folders WHERE user_id = ? AND name = ? COLLATE NOCASE')
    .bind(userId, clean)
    .first<{ id: string }>();
  if (!resolved) throw new Error(t('폴더를 만들지 못했습니다.', 'Could not create the folder.'));
  return resolved.id;
}

// Slap 서비스 바인딩 사용 가능 여부
slapRoutes.get('/config', (c) => {
  c.header('Cache-Control', 'no-store');
  return c.json({ available: Boolean(c.env.SLAP?.listChannels) });
});

// 로그인한 사용자 이메일로 접근 가능한 Slap 워크스페이스와 채널 목록 조회
slapRoutes.get('/channels', async (c) => {
  c.header('Cache-Control', 'private, no-store');
  const user = c.get('user');
  if (!c.env.SLAP?.listChannels) {
    return c.json({ error: t('Slap 서비스가 연결되어 있지 않습니다.', 'Slap service binding is unavailable.') }, 503);
  }
  const result = await c.env.SLAP.listChannels(user.email);
  // 워크스페이스가 없을 때 어떤 이메일로 찾았는지 화면에서 알려 주려고 함께 돌려준다.
  return c.json({ ...result, email: user.email });
});

// 선택한 Slap 채널들을 feedex 구독으로 연결
slapRoutes.post('/subscribe', async (c) => {
  const user = c.get('user');
  if (!c.env.SLAP?.readChannel) {
    return c.json({ error: t('Slap 서비스가 연결되어 있지 않습니다.', 'Slap service binding is unavailable.') }, 503);
  }
  const body = await c.req.json<{
    channels?: Array<{ teamId?: unknown; channelId?: unknown; customTitle?: unknown }>;
    folderMode?: unknown;
    folderName?: unknown;
  }>().catch(() => null);

  const items = Array.isArray(body?.channels) ? body.channels : [];
  if (!items.length || items.length > 50) {
    return c.json({ error: t('연결할 Slap 채널을 1~50개 선택해 주세요.', 'Select 1 to 50 Slap channels to connect.') }, 400);
  }

  const folderMode = body?.folderMode === 'single' ? 'single' : 'workspace';
  const singleFolderName = typeof body?.folderName === 'string'
    ? (body.folderName.trim() ? body.folderName.trim() : null)
    : 'Slap';
  const origin = new URL(c.req.url).origin;

  let subscribed = 0;
  let existing = 0;
  const failed: Array<{ teamId: string; channelId: string; error: string }> = [];

  for (const raw of items) {
    const teamId = typeof raw?.teamId === 'string' ? raw.teamId.trim() : '';
    const channelId = typeof raw?.channelId === 'string' ? raw.channelId.trim() : '';
    const customTitle = typeof raw?.customTitle === 'string' && raw.customTitle.trim()
      ? raw.customTitle.trim().slice(0, 200)
      : null;
    if (!teamId || teamId.length > 200 || !channelId || channelId.length > 200) {
      failed.push({ teamId, channelId, error: t('채널 식별자가 올바르지 않습니다.', 'Invalid channel identifier.') });
      continue;
    }

    try {
      const feedUrl = slapChannelFeedUrl(teamId, channelId);
      const existingRow = await c.env.DB.prepare(
        `SELECT s.id FROM subscriptions s JOIN feeds f ON f.id = s.feed_id
         WHERE s.user_id = ? AND f.xml_url = ?`
      ).bind(user.id, feedUrl).first<{ id: string }>();
      if (existingRow) {
        existing++;
        continue;
      }

      const data = await c.env.SLAP.readChannel(user.email, teamId, channelId, { limit: 50 });
      if (!data) {
        failed.push({ teamId, channelId, error: t('Slap 채널을 찾을 수 없거나 접근 권한이 없습니다.', 'Slap channel not found or you do not have access.') });
        continue;
      }

      const parsed = slapChannelToParsedFeed(data, c.env, origin);
      const { feedId } = await upsertFeedAndArticles(c.env.DB, parsed);
      const alreadySub = await c.env.DB.prepare('SELECT id FROM subscriptions WHERE user_id = ? AND feed_id = ?')
        .bind(user.id, feedId)
        .first<{ id: string }>();
      if (alreadySub) {
        existing++;
        continue;
      }

      const folderId = await resolveFolderId(
        c.env.DB,
        user.id,
        folderMode === 'workspace' ? data.team.name : singleFolderName,
      );
      const now = new Date().toISOString();
      const inserted = await c.env.DB.prepare(
        `INSERT INTO subscriptions (id, user_id, feed_id, folder_id, custom_title, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, feed_id) DO NOTHING RETURNING id`
      ).bind(generateId('sub'), user.id, feedId, folderId, customTitle, now).first<{ id: string }>();

      if (inserted) {
        await markSubscribedAuthorArticlesRead(c.env.DB, user.id, user.email, feedId, parsed.articles, now);
        await c.env.DB.prepare(
          `INSERT INTO feed_view_modes (user_id, feed_id, view_mode, updated_at)
           VALUES (?, ?, 'feed', ?)
           ON CONFLICT(user_id, feed_id) DO NOTHING`
        ).bind(user.id, feedId, now).run();
        subscribed++;
      } else {
        existing++;
      }
    } catch (error) {
      failed.push({
        teamId,
        channelId,
        error: error instanceof Error ? error.message : t('채널을 연결하지 못했습니다.', 'Could not connect the channel.'),
      });
    }
  }

  return c.json({ subscribed, existing, failed });
});
