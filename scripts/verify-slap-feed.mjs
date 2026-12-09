import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { parseHTML } from 'linkedom';

const vite = await createServer({
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: 'custom',
  logLevel: 'silent',
});

try {
  const { app } = await vite.ssrLoadModule('/src/server/app.ts');
  const { LocalD1Database } = await vite.ssrLoadModule('/src/server/localD1.ts');
  const { slapChannelToParsedFeed } = await vite.ssrLoadModule('/src/server/slapFeed.ts');
  const { serveSlapAsset } = await vite.ssrLoadModule('/src/server/pageAssets.ts');
  const { loadStoredFeed, refreshStoredFeeds } = await vite.ssrLoadModule('/src/server/feedLoader.ts');
  const { initialSyncCursor, readerDelta } = await vite.ssrLoadModule('/src/server/readerSync.ts');
  const { slapChannelFeedUrl, slapFolderIds, slapMessageUrl, slapSharedUrl } = await vite.ssrLoadModule('/src/shared/slapFeed.ts');
  const { readerPageKind } = await vite.ssrLoadModule('/src/shared/readerPageKind.ts');
  const { Sidebar } = await vite.ssrLoadModule('/src/components/Sidebar.tsx');
  const { MobileLibrary } = await vite.ssrLoadModule('/src/components/MobileLibrary.tsx');
  const { ArticleDrawer } = await vite.ssrLoadModule('/src/components/ArticleDrawer.tsx');
  const { ArticleList } = await vite.ssrLoadModule('/src/components/ArticleList.tsx');
  const { extractSlapThreadLabel, upgradeSlapMarkup } = await vite.ssrLoadModule('/src/client/slapMarkup.ts');
  const { upsertFeedAndArticles } = await vite.ssrLoadModule('/src/server/seedService.ts');

  const OWNER_EMAIL = 'owner@example.test';
  const TEAMMATE_EMAIL = 'teammate@example.test';
  const STRANGER_EMAIL = 'stranger@example.test';

  // mock Slap RPC 상태(테스트 후반에 새 메시지 추가 시 동적으로 바뀐다).
  let extraRefreshMessage = false;
  let selfReadRound = 0;
  const slapCalls = { list: [], read: [], image: [] };

  const baseMessages = {
    'team-1:ch-eng': [
      {
        id: 'msg-1',
        channelId: 'ch-eng',
        userId: 'u-alice',
        name: 'Alice',
        body: '*배포 완료*\n> 체크리스트 확인 _완료_\n<https://example.test/release|릴리스 노트>',
        ts: '1764500100.000100',
        threadTs: '1764500000.000100',
        parentName: 'Bob',
        parentBody: '오늘 배포 일정 공유 부탁드립니다.',
        replies: 0,
        files: [
          { id: 'file-img-1', name: 'architecture.png', mime: 'image/png', size: 1200, isImage: true },
          { id: 'file-pdf-1', name: 'spec.pdf', mime: 'application/pdf', size: 4200, isImage: false },
        ],
        previews: [
          {
            url: 'https://example.test/release',
            title: 'v2.4 Release Notes',
            description: 'Latency down 40%',
            site: 'Example Docs',
            image: 'https://example.test/og-release.png',
          },
        ],
      },
    ],
    'team-1:ch-design': [
      {
        id: 'msg-2',
        channelId: 'ch-design',
        userId: 'u-bob',
        name: 'Bob',
        body: '새 아이콘 시안 공유합니다.',
        ts: '1764500200.000100',
        threadTs: null,
        parentName: null,
        parentBody: null,
        replies: 2,
        files: [],
        previews: [],
      },
    ],
    'team-2:ch-ops': [
      {
        id: 'msg-3',
        channelId: 'ch-ops',
        userId: 'u-carol',
        name: 'Carol',
        body: '야간 점검 안내',
        ts: '1764500300.000100',
        threadTs: null,
        parentName: null,
        parentBody: null,
        replies: 0,
        files: [],
        previews: [],
      },
    ],
  };

  const mockSlap = {
    async listChannels(email) {
      slapCalls.list.push(email);
      if (email !== OWNER_EMAIL) return { workspaces: [] };
      return {
        workspaces: [
          {
            id: 'team-1',
            name: 'Alpha Studio',
            role: 'owner',
            channels: [
              { id: 'ch-eng', teamId: 'team-1', teamName: 'Alpha Studio', name: 'engineering', kind: 'public', topic: '백엔드 & 배포', archived: false, messageCount: 1, lastTs: '1764500100.000100' },
              { id: 'ch-design', teamId: 'team-1', teamName: 'Alpha Studio', name: 'design-sync', kind: 'private', topic: '디자인 리뷰', archived: false, messageCount: 1, lastTs: '1764500200.000100' },
            ],
          },
          {
            id: 'team-2',
            name: 'Beta Ops',
            role: 'member',
            channels: [
              { id: 'ch-ops', teamId: 'team-2', teamName: 'Beta Ops', name: 'ops', kind: 'public', topic: '', archived: false, messageCount: 1, lastTs: '1764500300.000100' },
            ],
          },
        ],
      };
    },
    async readChannel(email, teamId, channelId) {
      slapCalls.read.push({ email, teamId, channelId });
      if (email !== OWNER_EMAIL && !(email === TEAMMATE_EMAIL && teamId === 'team-1' && channelId === 'ch-self')) return null;
      const key = `${teamId}:${channelId}`;
      const nowSec = Math.floor(Date.now() / 1000);
      if (key === 'team-1:ch-self') {
        const msgs = [
          {
            id: 'msg-self-init',
            channelId: 'ch-self',
            userId: 'u-owner',
            authorEmail: OWNER_EMAIL,
            name: 'Owner',
            body: '내가 먼저 올린 글',
            ts: `${nowSec - 60}.000100`,
            threadTs: null,
            parentName: null,
            parentBody: null,
            replies: 0,
            files: [],
            previews: [],
          },
          {
            id: 'msg-peer-init',
            channelId: 'ch-self',
            userId: 'u-peer',
            authorEmail: TEAMMATE_EMAIL,
            name: 'Teammate',
            body: '팀원이 먼저 올린 글',
            ts: `${nowSec - 50}.000100`,
            threadTs: null,
            parentName: null,
            parentBody: null,
            replies: 0,
            files: [],
            previews: [],
          },
        ];
        if (selfReadRound >= 1) {
          msgs.unshift(
            {
              id: 'msg-peer-new',
              channelId: 'ch-self',
              userId: 'u-peer',
              authorEmail: TEAMMATE_EMAIL,
              name: 'Teammate',
              body: '팀원이 새로 올린 글',
              ts: `${nowSec - 10}.000100`,
              threadTs: null,
              parentName: null,
              parentBody: null,
              replies: 0,
              files: [],
              previews: [],
            },
            {
              id: 'msg-self-new',
              channelId: 'ch-self',
              userId: 'u-owner',
              authorEmail: OWNER_EMAIL,
              name: 'Owner',
              body: '내가 새로 올린 글',
              ts: `${nowSec - 5}.000100`,
              threadTs: null,
              parentName: null,
              parentBody: null,
              replies: 0,
              files: [],
              previews: [],
            },
          );
        }
        return {
          team: { id: 'team-1', name: 'Alpha Studio' },
          channel: { id: 'ch-self', name: 'self-test', kind: 'public', topic: '', archived: false },
          messages: msgs,
        };
      }
      if (!(key in baseMessages)) return null;
      const meta = key === 'team-1:ch-eng'
        ? { team: { id: 'team-1', name: 'Alpha Studio' }, channel: { id: 'ch-eng', name: 'engineering', kind: 'public', topic: '백엔드 & 배포', archived: false } }
        : key === 'team-1:ch-design'
        ? { team: { id: 'team-1', name: 'Alpha Studio' }, channel: { id: 'ch-design', name: 'design-sync', kind: 'private', topic: '디자인 리뷰', archived: false } }
        : { team: { id: 'team-2', name: 'Beta Ops' }, channel: { id: 'ch-ops', name: 'ops', kind: 'public', topic: '', archived: false } };
      const msgs = [...baseMessages[key]];
      if (key === 'team-1:ch-eng' && extraRefreshMessage) {
        msgs.unshift({
          id: 'msg-1-new',
          channelId: 'ch-eng',
          userId: 'u-alice',
          name: 'Alice',
          body: '동기화로 새로 들어온 Slap 메시지입니다.',
          ts: '1764500900.000100',
          threadTs: null,
          parentName: null,
          parentBody: null,
          replies: 0,
          files: [],
          previews: [],
        });
      }
      return { ...meta, messages: msgs };
    },
    async readAttachmentImage(email, teamId, messageId, fileId) {
      slapCalls.image.push({ email, teamId, messageId, fileId });
      if (email !== OWNER_EMAIL) return null;
      if (teamId === 'team-1' && messageId === 'msg-1' && fileId === 'file-img-1') {
        return { bytes: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), type: 'image/png' };
      }
      return null;
    },
  };

  const db = new LocalD1Database(':memory:', 'migrations/0001_schema.sql');
  const env = {
    DB: db,
    ALLOW_QUICK_LOGIN: 'true',
    X_SETTINGS_SECRET: 'test-slap-secret-key-with-32-plus-characters',
    SLAP: mockSlap,
  };
  const envWithoutSlap = {
    DB: db,
    ALLOW_QUICK_LOGIN: 'true',
    X_SETTINGS_SECRET: 'test-slap-secret-key-with-32-plus-characters',
  };

  const login = async (email) => {
    const res = await app.request('/api/auth/google/quick', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email }),
    }, env);
    assert.equal(res.status, 200);
    return res.json();
  };
  const owner = await login(OWNER_EMAIL);
  const stranger = await login(STRANGER_EMAIL);

  // 1. /api/slap/config 확인 (바인딩 유무)
  {
    const noBinding = await app.request('/api/slap/config', {
      headers: { authorization: `Bearer ${owner.token}` },
    }, envWithoutSlap);
    assert.equal(noBinding.status, 200);
    assert.deepEqual(await noBinding.json(), { available: false });

    const withBinding = await app.request('/api/slap/config', {
      headers: { authorization: `Bearer ${owner.token}` },
    }, env);
    assert.equal(withBinding.status, 200);
    assert.deepEqual(await withBinding.json(), { available: true });
  }

  // 2. /api/slap/channels 확인 (사용자 이메일 기반 조회)
  {
    const res = await app.request('/api/slap/channels', {
      headers: { authorization: `Bearer ${owner.token}` },
    }, env);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.workspaces.length, 2);
    assert.equal(data.workspaces[0].channels[0].id, 'ch-eng');
    assert.equal(slapCalls.list.at(-1), OWNER_EMAIL);
  }

  // 3. slapChannelToParsedFeed 포맷 변환 + 서명된 이미지 URL + 중복 링크 제거 + slapSharedUrl 확인
  const engData = await mockSlap.readChannel(OWNER_EMAIL, 'team-1', 'ch-eng');
  const parsedEng = slapChannelToParsedFeed({
    ...engData,
    messages: [
      {
        ...engData.messages[0],
        body: `${engData.messages[0].body}\nhttps://example.test/release`,
      },
    ],
  }, env, 'https://feedex.example.test');
  assert.equal(parsedEng.xmlUrl, slapChannelFeedUrl('team-1', 'ch-eng'));
  assert.equal(parsedEng.articles.length, 1);
  const engArticle = parsedEng.articles[0];
  assert.match(engArticle.contentHtml, /<strong>배포 완료<\/strong>/);
  assert.match(engArticle.contentHtml, /<em>완료<\/em>/);
  assert.match(engArticle.contentHtml, /class="feedex-slap-thread"/);
  assert.match(engArticle.contentHtml, /<strong>Bob<\/strong>: 오늘 배포 일정 공유 부탁드립니다\./);
  assert.match(engArticle.contentHtml, /class="feedex-slap-preview"/);
  assert.match(engArticle.contentHtml, /v2\.4 Release Notes/);
  assert.match(engArticle.contentHtml, /📎 spec\.pdf/);
  // 첨부 파일은 그 메시지를 Slap에서 여는 링크로 둔다.
  assert.match(engArticle.contentHtml, /<a href="[^"]*#msg-[^"]*"[^>]*>📎 spec\.pdf<\/a>/);
  assert.equal(
    (engArticle.contentHtml.match(/https:\/\/example\.test\/release/g) || []).length,
    2,
    'standalone duplicate preview URL line is stripped from message body',
  );
  assert.equal(slapSharedUrl(engArticle.contentHtml), 'https://example.test/release');
  assert.equal(
    slapSharedUrl('<p>note</p><blockquote class="feedex-slap-preview"><p><a href="https://x.com/user/status/123">tweet</a></p></blockquote>'),
    'https://x.com/user/status/123',
  );
  assert.equal(slapSharedUrl('<figure><img src="https://slap.jyk.workers.dev/?team=t&open=c" /></figure><p>chat only</p>'), null);

  // Slap에 공유된 지갑 조회 사이트는 미리보기 문구 대신 주소를 제목으로 쓴다.
  const walletUrl = 'https://hiddenfunds.xyz/check';
  const walletPreview = { url: walletUrl, title: 'Check your wallets', description: 'Paste wallet addresses', site: 'hiddenfunds.xyz', image: null };
  const walletFeed = slapChannelToParsedFeed({
    ...engData,
    messages: [{ ...engData.messages[0], body: walletUrl, threadTs: null, files: [], previews: [walletPreview] }],
  }, env, 'https://feedex.example.test');
  const walletArticle = walletFeed.articles[0];
  assert.equal(walletArticle.title, 'hiddenfunds.xyz');
  assert.match(walletArticle.contentHtml, />hiddenfunds\.xyz<\/a>/);
  assert.doesNotMatch(walletArticle.contentHtml, /Check your wallets|feedex-slap-preview-site/);
  assert.equal(slapSharedUrl(walletArticle.contentHtml), walletUrl);

  // 저장된 옛 카드와 기사 판별을 끝낸 다른 사이트도 화면에서 제목을 고친다.
  const legacyCard = (url, site, title) => `<div class="feedex-slap-preview"><div class="feedex-slap-preview-body"><small class="feedex-slap-preview-site">${site}</small><a class="feedex-slap-preview-title" href="${url}">${title}</a></div></div>`;
  const toolUrl = 'https://tools.example.test/start';
  const { document: cardDoc } = parseHTML(`<div id="cards">${legacyCard(walletUrl, 'hiddenfunds.xyz', 'Check your wallets')}${legacyCard(toolUrl, 'Tools', 'Get started')}${legacyCard('https://news.example.test/story', 'News', 'Article headline')}</div>`);
  const cards = cardDoc.getElementById('cards');
  upgradeSlapMarkup(cards, null, undefined, toolUrl);
  const cardTitles = [...cards.querySelectorAll('.feedex-slap-preview-title')].map((node) => node.textContent);
  assert.deepEqual(cardTitles, ['hiddenfunds.xyz', 'tools.example.test', 'Article headline']);
  assert.equal(cards.querySelector('.feedex-slap-preview-title').getAttribute('href'), walletUrl);
  assert.equal(cards.querySelectorAll('.feedex-slap-preview-site').length, 1);
  assert.match(cards.querySelector('.feedex-slap-preview-action').textContent, /사이트 열기|Open site/);
  assert.ok(engArticle.thumbnailUrl?.startsWith('https://feedex.example.test/slap-asset/'), 'first image uses signed /slap-asset URL');

  // 4. serveSlapAsset 서명·미구독·활성 구독자 바이트 반환 확인
  {
    const assetUrl = new URL(engArticle.thumbnailUrl);
    const badSigRes = await serveSlapAsset(
      new Request(`https://feedex.example.test/slap-asset/invalid-sig${assetUrl.search}`),
      env,
    );
    assert.equal(badSigRes.status, 403);

    // 아직 아무도 구독하지 않았으므로 404
    const unsubscribedRes = await serveSlapAsset(new Request(engArticle.thumbnailUrl), env);
    assert.equal(unsubscribedRes.status, 404);
  }

  // 5. /api/slap/subscribe: workspace 모드 + single 모드 + 중복 방지 + 권한 없는 채널 실패
  {
    const subRes = await app.request('/api/slap/subscribe', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${owner.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        channels: [
          { teamId: 'team-1', channelId: 'ch-eng' },
          { teamId: 'team-1', channelId: 'ch-secret-denied' },
        ],
        folderMode: 'workspace',
      }),
    }, env);
    assert.equal(subRes.status, 200);
    const body = await subRes.json();
    assert.equal(body.subscribed, 1);
    assert.equal(body.existing, 0);
    assert.equal(body.failed.length, 1);
    assert.equal(body.failed[0].channelId, 'ch-secret-denied');

    const folderRow = await db.prepare('SELECT id, name FROM folders WHERE user_id = ? AND name = ?')
      .bind(owner.user.id, 'Alpha Studio')
      .first();
    assert.ok(folderRow, 'workspace folder must be created');

    const viewModeRow = await db.prepare(
      `SELECT fvm.view_mode FROM feed_view_modes fvm
       JOIN feeds f ON f.id = fvm.feed_id
       WHERE fvm.user_id = ? AND f.xml_url = ?`
    ).bind(owner.user.id, slapChannelFeedUrl('team-1', 'ch-eng')).first();
    assert.equal(viewModeRow?.view_mode, 'feed');

    // 이제 활성 구독자가 존재하므로 /slap-asset/ 요청이 200 및 PNG 바이트를 내려준다.
    const validAssetRes = await serveSlapAsset(new Request(engArticle.thumbnailUrl), env);
    assert.equal(validAssetRes.status, 200);
    assert.equal(validAssetRes.headers.get('content-type'), 'image/png');
    assert.match(validAssetRes.headers.get('cache-control') || '', /^private/);
    const assetBytes = new Uint8Array(await validAssetRes.arrayBuffer());
    assert.equal(assetBytes[0], 137);
    assert.equal(assetBytes[1], 80);

    // single 폴더 모드 + 이미 구독된 채널 중복 skipped 확인
    const singleRes = await app.request('/api/slap/subscribe', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${owner.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        channels: [
          { teamId: 'team-1', channelId: 'ch-eng' },
          { teamId: 'team-1', channelId: 'ch-design' },
        ],
        folderMode: 'single',
        folderName: 'Slap 모음',
      }),
    }, env);
    assert.equal(singleRes.status, 200);
    const singleBody = await singleRes.json();
    assert.equal(singleBody.subscribed, 1);
    assert.equal(singleBody.existing, 1);
    assert.equal(singleBody.failed.length, 0);
  }

  // 6. /api/discover/preview, /api/subscriptions, /api/opml/import 권한 검증
  {
    const opsFeedUrl = slapChannelFeedUrl('team-2', 'ch-ops');
    const engFeedUrl = slapChannelFeedUrl('team-1', 'ch-eng');

    // preview: owner 성공, stranger 403
    const previewOwner = await app.request('/api/discover/preview', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${owner.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ url: opsFeedUrl }),
    }, env);
    assert.equal(previewOwner.status, 200);
    const previewData = await previewOwner.json();
    assert.equal(previewData.feed.xmlUrl, opsFeedUrl);

    const previewStranger = await app.request('/api/discover/preview', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${stranger.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ url: opsFeedUrl }),
    }, env);
    assert.equal(previewStranger.status, 403);

    // /api/subscriptions: stranger가 타인의 Slap 채널 구독 시도 시 403 차단
    const subStranger = await app.request('/api/subscriptions', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${stranger.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ url: engFeedUrl }),
    }, env);
    assert.equal(subStranger.status, 403);

    // /api/opml/parse -> /api/opml/import: stranger는 실패(403), owner는 성공 (ch-ops를 미분류로 추가해 사이드바 테스트에도 활용)
    const opmlXml = `<?xml version="1.0" encoding="UTF-8"?><opml version="2.0"><body><outline type="rss" text="#ops" xmlUrl="${opsFeedUrl}" /></body></opml>`;
    const parsedOpmlRes = await app.request('/api/opml/parse', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${owner.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ opmlXml }),
    }, env);
    assert.equal(parsedOpmlRes.status, 200);
    const { items: opmlItems } = await parsedOpmlRes.json();
    assert.equal(opmlItems.length, 1);

    const opmlStranger = await app.request('/api/opml/import', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${stranger.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ item: opmlItems[0] }),
    }, env);
    const opmlStrangerBody = await opmlStranger.json();
    assert.equal(opmlStranger.ok ? opmlStrangerBody.status : 'failed', 'failed');
    assert.match(opmlStrangerBody.error || '', /Slap 채널|access/);

    const opmlOwner = await app.request('/api/opml/import', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${owner.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ item: opmlItems[0] }),
    }, env);
    assert.equal(opmlOwner.status, 200);
    const opmlOwnerBody = await opmlOwner.json();
    assert.equal(opmlOwnerBody.status, 'imported');
  }

  // 7. loadStoredFeed / refreshStoredFeeds + readerDelta (Slap 메시지 본문 포함 및 body_deferred: false)
  {
    const cursor = await initialSyncCursor(db, owner.user.id);
    const engFeed = await db.prepare(
      'SELECT id, xml_url, NULL AS builder_source_url, NULL AS builder_selector, NULL AS builder_title FROM feeds WHERE xml_url = ?'
    ).bind(slapChannelFeedUrl('team-1', 'ch-eng')).first();
    assert.ok(engFeed);

    const loaded = await loadStoredFeed(env, engFeed);
    assert.equal(loaded.xmlUrl, engFeed.xml_url);

    extraRefreshMessage = true;
    const progress = { done: 0, inserted: 0 };
    await refreshStoredFeeds(env, [engFeed], progress);
    assert.equal(progress.inserted, 1);

    const delta = await readerDelta(db, owner.user.id, cursor);
    assert.equal(delta.changed, true);
    const newArticle = delta.articles.find((a) => a.guid === 'slap:msg-1-new');
    assert.ok(newArticle, 'readerDelta must include newly synced Slap message');
    assert.equal(newArticle.body_deferred, false, 'Slap message must carry inline body in delta');
    assert.match(newArticle.content_html || '', /동기화로 새로 들어온 Slap 메시지/);
  }

  // 8. slapFolderIds + Sidebar · MobileLibrary · ArticleDrawer SSR 렌더링 검증
  {
    const bootstrapRes = await app.request('/api/bootstrap', {
      headers: { authorization: `Bearer ${owner.token}` },
    }, env);
    assert.equal(bootstrapRes.status, 200);
    const data = await bootstrapRes.json();

    // 일반 폴더 하나 추가해 분리 확인
    data.folders.push({ id: 'fld-regular', name: 'Tech News', color: '#10b981', sort_order: 1 });
    data.subscriptions.push({
      id: 'sub-regular',
      feed_id: 'feed-regular',
      folder_id: 'fld-regular',
      title: 'Regular Blog',
      xml_url: 'https://blog.example.test/rss.xml',
      html_url: 'https://blog.example.test',
      favicon_url: null,
      total_count: 1,
      unread_count: 1,
      saved_count: 0,
      paused_at: null,
    });

    const detectedSlapFolders = slapFolderIds(data.folders, data.subscriptions);
    assert.equal(detectedSlapFolders.has('fld-regular'), false);
    const alphaFolder = data.folders.find((f) => f.name === 'Alpha Studio');
    assert.ok(alphaFolder && detectedSlapFolders.has(alphaFolder.id));

    const sidebarHtml = renderToStaticMarkup(React.createElement(Sidebar, {
      ...data,
      user: owner.user,
      unreadOnly: false,
      activeScope: 'all',
      activeFolderId: null,
      activeFeedId: null,
      isDark: true,
      mobileOpen: false,
      onSelectScope() {},
      onSelectLibraryTab() {},
      onOpenDiscover() {},
      onCreateFolder: async () => {},
      onDeleteFolder: async () => {},
      onUnsubscribe: async () => {},
      onToggleUpdates() {},
      onLogout() {},
      onCloseMobile() {},
    }));
    const sidebarText = sidebarHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    assert.match(sidebarText, /Slap \(3\)/, 'Sidebar renders Slap section with total Slap channels');
    assert.match(sidebarText, /Alpha Studio/, 'Sidebar renders Slap workspace folder');
    assert.match(sidebarText, /#ops 1/, 'Sidebar renders uncategorized Slap channel in Slap section');
    assert.equal((sidebarHtml.match(/data-folder-id="/g) || []).length, data.folders.length, 'Slap folders are not duplicated in regular folders');
    assert.equal((sidebarHtml.match(/>#ops</g) || []).length, 1, 'uncategorized Slap channel is not duplicated in regular unfiled feeds');

    const mobileHtml = renderToStaticMarkup(React.createElement(MobileLibrary, {
      user: owner.user,
      folders: data.folders,
      subscriptions: data.subscriptions,
      counts: data.counts,
      countTab: 'all',
      onChangeCountTab() {},
      onSelectTab() {},
      onSelectFolder() {},
      onSelectFeed() {},
      onAdd() {},
      onRefresh() {},
      refreshing: false,
      onCreateFolder: async () => {},
      onDeleteFolder() {},
      onUnsubscribe() {},
      onToggleUpdates() {},
      onLogout() {},
      isDark: true,
      onToggleTheme() {},
      isKo: true,
      onToggleLanguage() {},
      feedexAppInstalled: false,
    }));
    const mobileText = mobileHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    assert.match(mobileText, /Slap/, 'MobileLibrary renders Slap section');
    assert.equal((mobileHtml.match(/<span>#ops<\/span>/g) || []).length, 1, 'MobileLibrary keeps ungrouped Slap channel only in Slap section');

    // ArticleDrawer SSR: 순수 Slap 메시지는 feed 모드만 노출하고 중복 h1 제목을 숨긴다.
    const slapArticle = {
      id: 'art-slap-1',
      feed_id: 'feed-slap-1',
      feed_title: 'Alpha Studio · #engineering',
      feed_favicon: null,
      feed_html_url: 'https://slap.jyk.workers.dev/?team=team-1&open=ch-eng',
      title: '↳ 배포 완료',
      url: slapMessageUrl('team-1', 'ch-eng', 'msg-1'),
      author: 'Alice',
      summary: '배포 완료',
      content_html: '<div class="feedex-slap-thread"><p><strong>Bob</strong>: 원글</p></div><p><strong>배포 완료</strong></p>',
      thumbnail_url: null,
      published_at: new Date().toISOString(),
      is_read: false,
      is_saved: false,
    };
    const drawerHtml = renderToStaticMarkup(React.createElement(ArticleDrawer, {
      article: slapArticle,
      accountId: owner.user.id,
      onClose() {},
      onToggleRead() {},
      onToggleSaved() {},
      onUpdateArticleFields() {},
      viewMode: 'web',
      onChangeViewMode() {},
      onNavigateRelative() {},
      onCopyLink() {},
      onNotice() {},
      hasPrev: false,
      hasNext: false,
      isDark: true,
    }));
    assert.match(drawerHtml, /Slap에서 보기|Open in Slap/);
    assert.doesNotMatch(drawerHtml, /원문 사이트에서 보기|View on the original site/);
    assert.doesNotMatch(drawerHtml, /role="radio"[^>]*aria-label="(?:리더|Reader)"/);
    assert.doesNotMatch(drawerHtml, /role="radio"[^>]*aria-label="(?:웹|Web)"/);
    assert.doesNotMatch(drawerHtml, /<h1[^>]*>/, 'duplicate leading chat title is hidden');
    assert.match(drawerHtml, /스레드 답글|Thread reply/);
    // Slap 메시지는 대화처럼 보낸 사람을 머리글에 먼저 보여 주고, 아래 출처 줄은 되풀이하지 않는다.
    assert.match(drawerHtml, /class="feedex-slap-head"[\s\S]*feedex-slap-avatar/);
    assert.doesNotMatch(drawerHtml, /Slap · <span/);
    // 공유 링크 없는 짧은 메시지에는 요약 단추를 두지 않는다.
    assert.doesNotMatch(drawerHtml, /aria-label="(?:요약|Summary)"/);

    const renderSlapLink = (content_html, full_content_html) => renderToStaticMarkup(React.createElement(ArticleDrawer, {
      article: {
        ...slapArticle,
        id: 'art-slap-link',
        title: '릴리스 노트 공유',
        content_html,
        full_content_html,
      },
      accountId: owner.user.id,
      onClose() {},
      onToggleRead() {},
      onToggleSaved() {},
      onUpdateArticleFields() {},
      viewMode: 'feed',
      onChangeViewMode() {},
      onNavigateRelative() {},
      onCopyLink() {},
      onNotice() {},
      hasPrev: false,
      hasNext: false,
      isDark: true,
    }));
    const originalFetch = globalThis.fetch;
    const sharedArticle = await db.prepare(
      'SELECT a.id, a.content_html, a.full_content_html FROM articles a JOIN feeds f ON f.id=a.feed_id WHERE f.xml_url=? AND a.guid=?'
    ).bind(slapChannelFeedUrl('team-1', 'ch-eng'), 'slap:msg-1').first();
    const releaseUrl = 'https://news.example.test/release';
    const releaseMarkup = sharedArticle.content_html.replaceAll(slapSharedUrl(sharedArticle.content_html), releaseUrl);
    const landingUrl = 'https://join.example.test/?invite=preview';
    const landingMarkup = `<div class="feedex-slap-preview"><a href="${landingUrl}">Founding Traders Wave 2</a></div>`;
    const landingCopy = '<p>Unlock founding trader status and lifetime discounts. Invited members get early access to new features and exclusive benefits. Check your eligibility to get started.</p>';
    const legacyBody = `<!--feedex-reader-body:2-->${landingCopy}`;
    const requests = [];
    const readerRequest = async () => {
      const response = await app.request(`/api/articles/${sharedArticle.id}/reader-view`, {
        method: 'POST',
        headers: { authorization: `Bearer ${owner.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ slapInline: true }),
      }, env);
      assert.equal(response.status, 200);
      return response.json();
    };
    let slapLinkDrawer;
    try {
      globalThis.fetch = async (url) => {
        requests.push(String(url));
        if (url === landingUrl) return new Response(`<html><body><main><h1>Founding Traders</h1>${landingCopy}<a href="/eligibility">Check eligibility</a></main></body></html>`);
        assert.equal(url, releaseUrl);
        return new Response(`<html><head><meta property="og:type" content="article"></head><body><article><h1>Release notes</h1><p>${'This release includes a new article reader and collection tools. '.repeat(4)}</p></article></body></html>`);
      };
      await db.prepare('UPDATE articles SET content_html=?, full_content_html=? WHERE id=?')
        .bind(landingMarkup, legacyBody, sharedArticle.id).run();
      assert.doesNotMatch(renderSlapLink(landingMarkup, legacyBody), /class="feedex-slap-original"/);
      const landing = await readerRequest();
      assert.equal(readerPageKind(landing.fullContentHtml, landingUrl), 'site');
      assert.equal((await readerRequest()).cached, true);
      const landingDrawer = renderSlapLink(landingMarkup, landing.fullContentHtml);
      assert.doesNotMatch(landingDrawer, /class="feedex-slap-original"|링크 원문|Linked article/);
      assert.match(landingDrawer, /join\.example\.test\/\?invite=preview/);
      await db.prepare('UPDATE articles SET content_html=? WHERE id=?')
        .bind(releaseMarkup, sharedArticle.id).run();
      const release = await readerRequest();
      assert.equal(readerPageKind(release.fullContentHtml, releaseUrl), 'article');
      assert.equal(readerPageKind(release.fullContentHtml, landingUrl), null);
      assert.doesNotMatch(renderSlapLink(landingMarkup, release.fullContentHtml), /class="feedex-slap-original"/);
      slapLinkDrawer = renderSlapLink(releaseMarkup, release.fullContentHtml);
      assert.deepEqual(requests, [landingUrl, releaseUrl]);
    } finally {
      globalThis.fetch = originalFetch;
      await db.prepare('UPDATE articles SET content_html=?, full_content_html=? WHERE id=?')
        .bind(sharedArticle.content_html, sharedArticle.full_content_html, sharedArticle.id).run();
    }
    // 공유 기사 본문은 메시지 아래에 바로 붙이므로 리더 단추는 두지 않고, 사이트 그대로 보는 웹만 둔다.
    assert.doesNotMatch(slapLinkDrawer, /role="radio"[^>]*aria-label="(?:리더|Reader)"/);
    assert.match(slapLinkDrawer, /aria-label="(?:웹|Web)"/);
    assert.match(slapLinkDrawer, /class="feedex-slap-original"/);
    assert.match(slapLinkDrawer, /링크 원문|Linked article/);
    // Slap 메시지의 주 단추는 늘 Slap에서 보기이고, 공유 링크는 보조 단추 '링크 열기'로 연다.
    assert.doesNotMatch(slapLinkDrawer, /원문 사이트에서 보기|View on the original site/);
    assert.match(slapLinkDrawer, /Slap에서 보기|Open in Slap/);
    assert.match(slapLinkDrawer, /href="https:\/\/news\.example\.test\/release"[^>]*>(?:<span>)?(?:링크 열기|Open link)/);

    // 공유 기사 링크가 있는 메시지를 채널 보기 설정이 리더인 상태로 연다.
    const slapReaderContextHtml = renderToStaticMarkup(React.createElement(ArticleDrawer, {
      article: {
        ...slapArticle,
        id: 'art-slap-reader-ctx',
        title: '릴리스 노트 공유',
        content_html: engArticle.contentHtml,
      },
      accountId: owner.user.id,
      onClose() {},
      onToggleRead() {},
      onToggleSaved() {},
      onUpdateArticleFields() {},
      viewMode: 'reader',
      onChangeViewMode() {},
      onNavigateRelative() {},
      onCopyLink() {},
      onNotice() {},
      hasPrev: false,
      hasNext: false,
      isDark: true,
    }));
    // 채널 보기 설정이 리더여도 Slap 메시지는 늘 메시지로 먼저 연다. 링크 보기는 메시지 안에서 따로 고른다.
    assert.doesNotMatch(slapReaderContextHtml, /feedex-slap-context-bar/);
    assert.match(slapReaderContextHtml, /class="feedex-slap-head"/);
    assert.match(slapReaderContextHtml, /aria-label="(?:피드|Feed)"[^>]*aria-checked="true"/);

    // X 글이 텍스트 링크로만 공유된(미리보기 카드 없는) Slap 메시지도 메시지 아래에 X 글을 붙인다.
    const slapXDrawer = renderToStaticMarkup(React.createElement(ArticleDrawer, {
      article: {
        ...slapArticle,
        id: 'art-slap-x',
        title: 'One last anti-FUD post…',
        content_html: '<p>One last anti-FUD post <a href="https://x.com/dario_nakamoto/status/2128830798987993449">post</a></p>',
      },
      accountId: owner.user.id,
      onClose() {},
      onToggleRead() {},
      onToggleSaved() {},
      onUpdateArticleFields() {},
      viewMode: 'feed',
      onChangeViewMode() {},
      onNavigateRelative() {},
      onCopyLink() {},
      onNotice() {},
      hasPrev: false,
      hasNext: false,
      isDark: true,
    }));
    assert.doesNotMatch(slapXDrawer, /role="radio"[^>]*aria-label="(?:리더|Reader)"/);
    assert.match(slapXDrawer, /role="radio"[^>]*aria-label="(?:웹|Web)"/);
    // X 글은 메시지 아래에 X 대화 사본을 바로 붙이므로 따로 여는 단추를 두지 않는다.
    assert.doesNotMatch(slapXDrawer, /앱에서 X 원문 보기|View X post in app/);
    assert.match(slapXDrawer, /aria-label="(?:X 원문|X post)"/);
    assert.match(slapXDrawer, /X 글을 불러오는 중|Loading the X post/);

    // extractSlapThreadLabel & ArticleList Slap 행(답글 배지 + 중복 요약 숨김) 확인
    assert.equal(
      extractSlapThreadLabel('<div class="feedex-slap-thread"><p><strong>김종윤</strong>: Bitcoin</p></div>'),
      '김종윤: Bitcoin',
    );
    const slapListHtml = renderToStaticMarkup(React.createElement(ArticleList, {
      articles: [{
        ...slapArticle,
        id: 'slap-list-1',
        title: '↳ 배포가 완료되었습니다',
        summary: '배포가 완료되었습니다',
      }],
      layout: 'list',
      selectedArticleId: null,
      onSelectArticle() {},
      onToggleRead() {},
      onToggleSaved() {},
      onOpenDiscover() {},
      isDark: true,
      loading: false,
      hasSubscriptions: true,
    }));
    const slapListText = slapListHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    assert.match(slapListText, /답글|Reply/);
    assert.doesNotMatch(slapListText, /↳ /);
    assert.doesNotMatch(slapListText, /— 배포가 완료되었습니다/);

    // upsertFeedAndArticles가 기존 slap: 메시지의 변경된 contentHtml을 갱신하는지 확인
    const engFeedUrl = slapChannelFeedUrl('team-1', 'ch-eng');
    const existingMsg = await db.prepare(
      `SELECT id, content_html FROM articles WHERE guid = 'slap:msg-1' AND feed_id = (SELECT id FROM feeds WHERE xml_url = ?)`
    ).bind(engFeedUrl).first();
    assert.ok(existingMsg);
    await upsertFeedAndArticles(db, {
      ...parsedEng,
      articles: [{ ...engArticle, contentHtml: '<div class="feedex-slap-thread"><p>updated</p></div><p>수정된 메시지</p>' }],
    });
    const updatedMsg = await db.prepare('SELECT content_html FROM articles WHERE id = ?').bind(existingMsg.id).first();
    assert.match(updatedMsg.content_html, /수정된 메시지/);

    // 외부 링크가 없는 순수 Slap 메시지에 reader-view 요청 시 422 반환
    const noLinkDesign = await db.prepare(
      `SELECT a.id FROM articles a JOIN feeds f ON f.id = a.feed_id WHERE f.xml_url = ? LIMIT 1`
    ).bind(slapChannelFeedUrl('team-1', 'ch-design')).first();
    const readerDenied = await app.request(`/api/articles/${noLinkDesign.id}/reader-view`, {
      method: 'POST',
      headers: { authorization: `Bearer ${owner.token}`, 'content-type': 'application/json' },
      body: '{}',
    }, env);
    assert.equal(readerDenied.status, 422);
  }

  // 9. Slap 작성자 본인 글 자동 읽음 처리 + 알림(newArticleIds) 제외 + 타 구독자 독립 유지 + 수동 안 읽음 보존
  {
    const teammate = await login(TEAMMATE_EMAIL);
    const subOwner = await app.request('/api/slap/subscribe', {
      method: 'POST',
      headers: { authorization: `Bearer ${owner.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ channels: [{ teamId: 'team-1', channelId: 'ch-self' }], folderMode: 'workspace' }),
    }, env);
    assert.equal(subOwner.status, 200);
    assert.equal((await subOwner.json()).subscribed, 1);

    // 같은 채널을 다른 팀원이 뒤이어 구독해도 기존 본인 글만 읽음 처리되어야 한다.
    const subPeer = await app.request('/api/slap/subscribe', {
      method: 'POST',
      headers: { authorization: `Bearer ${teammate.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ channels: [{ teamId: 'team-1', channelId: 'ch-self' }], folderMode: 'workspace' }),
    }, env);
    assert.equal(subPeer.status, 200);
    assert.equal((await subPeer.json()).subscribed, 1);

    const selfFeedUrl = slapChannelFeedUrl('team-1', 'ch-self');
    const stateFor = async (userId, guid) => {
      const row = await db.prepare(
        `SELECT COALESCE(st.is_read, 0) AS is_read
         FROM articles a JOIN feeds f ON f.id = a.feed_id
         LEFT JOIN article_states st ON st.article_id = a.id AND st.user_id = ?
         WHERE f.xml_url = ? AND a.guid = ?`
      ).bind(userId, selfFeedUrl, guid).first();
      return Boolean(Number(row?.is_read));
    };

    assert.equal(await stateFor(owner.user.id, 'slap:msg-self-init'), true, 'owner initial self message starts read');
    assert.equal(await stateFor(owner.user.id, 'slap:msg-peer-init'), false, 'teammate initial message stays unread for owner');
    assert.equal(await stateFor(teammate.user.id, 'slap:msg-peer-init'), true, 'teammate initial self message starts read');
    assert.equal(await stateFor(teammate.user.id, 'slap:msg-self-init'), false, 'owner initial message stays unread for teammate');

    // 새 글이 동기화로 들어올 때: 본인 글만 자동 읽음 + 알림(newArticleIds) 제외, 팀원 글은 안 읽음 + 알림 포함.
    const ownerCursor = await initialSyncCursor(db, owner.user.id);
    const peerCursor = await initialSyncCursor(db, teammate.user.id);
    const selfFeed = await db.prepare(
      'SELECT id, xml_url, NULL AS builder_source_url, NULL AS builder_selector, NULL AS builder_title FROM feeds WHERE xml_url = ?'
    ).bind(selfFeedUrl).first();
    assert.ok(selfFeed);

    selfReadRound = 1;
    await refreshStoredFeeds(env, [selfFeed], { done: 0, inserted: 0 }, OWNER_EMAIL);

    const ownerDelta = await readerDelta(db, owner.user.id, ownerCursor);
    const ownerSelfNew = ownerDelta.articles.find((a) => a.guid === 'slap:msg-self-new');
    const ownerPeerNew = ownerDelta.articles.find((a) => a.guid === 'slap:msg-peer-new');
    assert.equal(ownerSelfNew?.is_read, true, 'owner new self message is read in delta');
    assert.equal(ownerPeerNew?.is_read, false, 'teammate new message is unread in owner delta');
    assert.equal(ownerDelta.newArticleIds.includes(ownerSelfNew.id), false, 'owner self message must not notify owner');
    assert.equal(ownerDelta.newArticleIds.includes(ownerPeerNew.id), true, 'teammate new message notifies owner');

    const peerDelta = await readerDelta(db, teammate.user.id, peerCursor);
    const peerSelfNew = peerDelta.articles.find((a) => a.guid === 'slap:msg-peer-new');
    const peerOwnerNew = peerDelta.articles.find((a) => a.guid === 'slap:msg-self-new');
    assert.equal(peerSelfNew?.is_read, true, 'teammate new self message is read in peer delta');
    assert.equal(peerOwnerNew?.is_read, false, 'owner new message is unread in peer delta');
    assert.equal(peerDelta.newArticleIds.includes(peerSelfNew.id), false, 'teammate self message must not notify teammate');
    assert.equal(peerDelta.newArticleIds.includes(peerOwnerNew.id), true, 'owner new message notifies teammate');

    // 사용자가 본인 글을 수동으로 안 읽음 처리하면, 다음 새로고침에도 덮어쓰지 않는다.
    const markUnreadRes = await app.request(`/api/articles/${ownerSelfNew.id}/state`, {
      method: 'POST',
      headers: { authorization: `Bearer ${owner.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ isRead: false }),
    }, env);
    assert.equal(markUnreadRes.status, 200);
    await refreshStoredFeeds(env, [selfFeed], { done: 0, inserted: 0 }, OWNER_EMAIL);
    assert.equal(await stateFor(owner.user.id, 'slap:msg-self-new'), false, 'manual unread override must survive subsequent refreshes');
  }

  console.log(
    'PASS: /api/slap/config & /channels, slapChannelToParsedFeed rich text/quote/preview/files, signed /slap-asset privacy & streaming, /api/slap/subscribe workspace/single modes & dedupe, preview/subscriptions/OPML permission checks, loadStoredFeed & readerDelta inline body, Sidebar/MobileLibrary/ArticleDrawer Slap UI.'
  );
} finally {
  await vite.close();
}
