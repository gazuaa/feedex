import type { D1DatabaseLike } from './types';
import type { ParsedFeed } from './rssParser';
import { normalizeBlockTitle } from '../shared/articleBlocks';
import { isXStatusUrl } from '../shared/xFeed';
import { findOriginalPublication } from './articlePublication';

export function generateId(prefix = ''): string {
  const uuid = crypto.randomUUID();
  return prefix ? `${prefix}_${uuid}` : uuid;
}

interface ExistingArticle {
  id: string;
  guid: string;
  date_source: string | null;
  published_at: string;
  created_at: string;
  no_thumbnail: number;
  no_content: number;
  slap_content_html: string | null;
  slap_title: string | null;
}

const FETCH_TIME_TOLERANCE_MS = 5 * 60_000;
const FUTURE_AT_FETCH_MS = 10 * 60_000;
const DATE_REPAIR_MIN_SHIFT_MS = 60 * 60_000;
const KST_OFFSET_MS = 9 * 60 * 60_000;
const INITIAL_DATE_TIMEOUT_MS = 2500;
const INITIAL_DATE_LIMIT = 3;

function publisherHost(url: string) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
}

async function checkNewPublicationDates(articles: ParsedFeed['articles'], existing: ReadonlyMap<string, ExistingArticle>) {
  // 같은 피드에서 RSS 시각과 확인된 발행 시각이 어긋난 사이트는 다음 새 글도 원문으로 확인한다.
  const unreliable = new Set(articles.flatMap((article) => {
    const previous = existing.get(article.guid);
    return previous?.date_source === 'original' && article.dateSource === 'feed'
      && Math.abs(Date.parse(previous.published_at) - Date.parse(article.publishedAt)) > FETCH_TIME_TOLERANCE_MS ? [publisherHost(article.url)] : [];
  }));
  const candidates = articles.filter((article) => !existing.has(article.guid) && article.dateSource !== 'original' && !article.originalPublishedAt
    && !isXStatusUrl(article.url) && (article.dateSource === 'collected' || article.dateSource === 'updated' || unreliable.has(publisherHost(article.url))));
  if (!candidates.length) return articles;

  // 피드당 기다리는 시간과 요청을 제한한다. 응답이 없으면 원래 피드 정보로 저장하고 나중에 다시 확인한다.
  const signal = AbortSignal.timeout(INITIAL_DATE_TIMEOUT_MS);
  const confirmed = new Map<string, string>();
  for (const article of candidates.slice(0, INITIAL_DATE_LIMIT)) {
    if (signal.aborted) break;
    const publishedAt = await findOriginalPublication({ ...article, content_html: article.contentHtml }, signal);
    if (publishedAt) confirmed.set(article.guid, publishedAt);
  }
  return articles.map((article) => {
    const publishedAt = confirmed.get(article.guid);
    return publishedAt ? { ...article, publishedAt, originalPublishedAt: publishedAt, dateSource: 'original' as const } : article;
  });
}

// 아래 upsert의 published_at CASE와 똑같이 맞춘다.
function needsDateRepair(row: ExistingArticle, feedDate: string): boolean {
  const stored = Date.parse(row.published_at);
  const fetched = Date.parse(row.created_at);
  const fromFeed = Date.parse(feedDate);
  const suspect =
    Math.abs(stored - fetched) < FETCH_TIME_TOLERANCE_MS || stored > fetched + FUTURE_AT_FETCH_MS;
  return (
    (suspect && fromFeed < stored - DATE_REPAIR_MIN_SHIFT_MS) ||
    Math.abs(stored - fromFeed - KST_OFFSET_MS) < 1000
  );
}

export async function upsertFeedAndArticles(
  db: D1DatabaseLike,
  parsed: ParsedFeed
): Promise<{ feedId: string; insertedCount: number }> {
  const now = new Date().toISOString();

  // xml_url로 피드가 이미 있는지 확인한다
  const existingFeed = await db
    .prepare('SELECT id FROM feeds WHERE xml_url = ?')
    .bind(parsed.xmlUrl)
    .first<{ id: string }>();

  const feedId = existingFeed?.id ?? generateId('feed');
  if (!existingFeed) {
    await db
      .prepare(
        `INSERT INTO feeds (id, xml_url, html_url, title, description, favicon_url, last_fetched_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        feedId,
        parsed.xmlUrl,
        parsed.htmlUrl,
        parsed.title,
        parsed.description,
        parsed.faviconUrl,
        now,
        now
      )
      .run();
  }

  const { insertedCount } = await saveFeedArticles(db, feedId, parsed.articles, now, true);
  if (existingFeed) {
    await db
      .prepare(
        `UPDATE feeds
         SET title = ?, description = COALESCE(?, description), html_url = COALESCE(?, html_url),
             favicon_url = COALESCE(?, favicon_url), last_fetched_at = ?, last_error = NULL
         WHERE id = ?`
      )
      .bind(
        parsed.title,
        parsed.description,
        parsed.htmlUrl,
        parsed.faviconUrl,
        now,
        feedId
      )
      .run();
  }
  return { feedId, insertedCount };
}

/** 피드 하나의 글을 저장한다. 새로 들어간 글의 id도 돌려준다(X 예전 글 채우기가 읽음 표시에 쓴다). */
export async function saveFeedArticles(db: D1DatabaseLike, feedId: string, articles: ParsedFeed['articles'], now = new Date().toISOString(), checkNewDates = false): Promise<{ insertedCount: number; insertedIds: string[] }> {
  // 기존 행을 한꺼번에 가져오고, 한 문장에 글을 최대 여덟 개까지 쓴다.
  // 그래서 피드 새로고침이 Workers/D1 쿼리 한도 아래에 머문다 (매개변수 최대 96개).
  const existing = new Map<string, ExistingArticle>();
  for (let offset = 0; offset < articles.length; offset += 80) {
    const chunk = articles.slice(offset, offset + 80);
    const rows = await db.prepare(
      `SELECT a.id,a.guid,a.published_at,a.created_at,d.source AS date_source,
              (a.thumbnail_url IS NULL OR a.thumbnail_url = '') AS no_thumbnail,a.content_html IS NULL AS no_content,
              CASE WHEN a.guid LIKE 'slap:%' THEN a.content_html ELSE NULL END AS slap_content_html,
              CASE WHEN a.guid LIKE 'slap:%' THEN a.title ELSE NULL END AS slap_title
       FROM articles a LEFT JOIN article_date_checks d ON d.article_id=a.id WHERE a.feed_id = ? AND a.guid IN (${chunk.map(() => '?').join(', ')})`
    ).bind(feedId, ...chunk.map((article) => article.guid)).all<ExistingArticle>();
    for (const row of rows.results || []) existing.set(row.guid, row);
  }
  if (checkNewDates) articles = await checkNewPublicationDates(articles, existing);

  // 피드는 몇 분마다 새로고침하므로 바뀌는 것만 쓴다: 새 글, 그리고 아래 ON CONFLICT 절이
  // 나아지게 할 기존 행. 새로고침마다 모든 항목을 다시 쓰면 매번 D1 행 쓰기 비용이 든다.
  const toWrite = articles.filter((article) => {
    const row = existing.get(article.guid);
    if (!row) return true;
    return (
      (Boolean(row.no_thumbnail) && Boolean(article.thumbnailUrl)) ||
      (Boolean(row.no_content) && Boolean(article.contentHtml)) ||
      (article.guid.startsWith('slap:') && Boolean(article.contentHtml) && row.slap_content_html !== article.contentHtml) ||
      // Slap 제목 만드는 규칙이 바뀌면(예: 본문 속 주소를 링크 제목으로) 본문이 같아도 제목을 고쳐 쓴다.
      (article.guid.startsWith('slap:') && Boolean(article.title) && row.slap_title !== article.title) ||
      (Boolean(article.originalPublishedAt) && row.published_at !== article.publishedAt) ||
      (row.date_source !== 'original' && needsDateRepair(row, article.publishedAt))
    );
  });

  // 명시적인 원문 발행 메타데이터는 옛 시각이 우리 수집 시각(created_at)과 닮지 않았어도
  // 생성기 시각을 고친다.
  // 그 밖의 published_at 보정: 피드의 날짜 필드를 알아보기 전에 저장된 행은 수집 시각을
  // 갖고 있고(published_at ≈ created_at), 시간대 없는 KST 시각을 UTC로 읽은 행은 자기 수집
  // 시각보다 뒤에 있다. 피드가 실제로 분명히 더 이른 날짜를 주면 그 날짜로 되돌린다.
  // 저장된 날짜가 피드 날짜보다 정확히 9시간 뒤면, 이미 지난 시각이어도 같은 KST 오독이다.
  // 날짜가 없는 항목은 "지금"으로 대신하는데, 이 값은 더 이를 수 없으므로 날짜를 덮어쓰지 않는다.
  let insertedCount = 0;
  const insertedIds: string[] = [];
  const freshAuthored: Array<{ articleId: string; authorEmail: string }> = [];
  const seenGuids = new Set(existing.keys());
  const articleIds = new Map([...existing].map(([guid, row]) => [guid, row.id]));
  const statements = [];
  for (let offset = 0; offset < toWrite.length; offset += 7) {
    const chunk = toWrite.slice(offset, offset + 7);
    const originalDateGuids = chunk.filter((article) => article.originalPublishedAt).map((article) => article.guid);
    const values: unknown[] = [];
    for (const article of chunk) {
      const fresh = !seenGuids.has(article.guid);
      if (fresh) insertedCount++;
      seenGuids.add(article.guid);
      const id = articleIds.get(article.guid) || generateId('art');
      if (fresh) {
        insertedIds.push(id);
        const authorEmail = article.authorEmail?.trim().toLowerCase();
        if (authorEmail) freshAuthored.push({ articleId: id, authorEmail });
      }
      articleIds.set(article.guid, id);
      values.push(
        id, feedId, article.guid, article.title, article.url,
        article.author, article.summary, article.contentHtml, article.thumbnailUrl,
        article.publishedAt, now, normalizeBlockTitle(article.title)
      );
    }
    statements.push(db.prepare(
      `INSERT INTO articles (
        id, feed_id, guid, title, url, author, summary, content_html, thumbnail_url, published_at, created_at, block_title
      ) VALUES ${chunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}
      ON CONFLICT(feed_id, guid) DO UPDATE SET
        thumbnail_url = COALESCE(NULLIF(articles.thumbnail_url, ''), excluded.thumbnail_url),
        title = CASE WHEN excluded.guid LIKE 'slap:%' THEN excluded.title ELSE articles.title END,
        summary = CASE WHEN excluded.guid LIKE 'slap:%' THEN excluded.summary ELSE articles.summary END,
        content_html = CASE
          WHEN excluded.guid LIKE 'slap:%' THEN COALESCE(excluded.content_html, articles.content_html)
          ELSE COALESCE(articles.content_html, excluded.content_html)
        END,
        block_title = CASE WHEN excluded.guid LIKE 'slap:%' OR articles.title=excluded.title THEN excluded.block_title ELSE articles.block_title END,
        published_at = CASE
          ${originalDateGuids.length ? `WHEN articles.guid IN (${originalDateGuids.map(() => '?').join(', ')}) THEN excluded.published_at` : ''}
          WHEN EXISTS(SELECT 1 FROM article_date_checks d WHERE d.article_id=articles.id AND d.source='original') THEN articles.published_at
          WHEN ((abs(julianday(articles.published_at) - julianday(articles.created_at)) < 5.0 / 1440
                OR julianday(articles.published_at) > julianday(articles.created_at) + 10.0 / 1440)
              AND julianday(excluded.published_at) < julianday(articles.published_at) - 1.0 / 24)
            OR abs(julianday(articles.published_at) - julianday(excluded.published_at) - 9.0 / 24) < 1.0 / 86400
          THEN excluded.published_at
          ELSE articles.published_at
        END`
    ).bind(...values, ...originalDateGuids));
  }
  const dates = articles.filter((article) => {
    const previous = existing.get(article.guid)?.date_source;
    return !previous || (previous !== 'original' && previous !== (article.dateSource || 'feed'));
  });
  const dateStatements = [];
  for (let offset = 0; offset < dates.length; offset += 30) {
    const chunk = dates.slice(offset, offset + 30);
    dateStatements.push(db.prepare(`INSERT INTO article_date_checks(article_id,source,checked_at) VALUES ${chunk.map(() => '(?,?,?)').join(',')} ON CONFLICT(article_id) DO UPDATE SET source=excluded.source,checked_at=COALESCE(excluded.checked_at,article_date_checks.checked_at)`).bind(...chunk.flatMap((article) => [articleIds.get(article.guid), article.dateSource || 'feed', article.originalPublishedAt ? now : null])));
  }
  if (statements.length || dateStatements.length) await db.batch([...statements, ...dateStatements]);
  if (freshAuthored.length) await markAuthorArticlesRead(db, feedId, freshAuthored, now);

  return { insertedCount, insertedIds };
}

/**
 * 새로 저장된 글 중 작성자 이메일과 같은 구독자 본인에게는 바로 읽음 표시를 남긴다.
 * 이미 상태 행이 있는 경우(예: 사용자가 수동으로 안 읽음 전환)는 덮어쓰지 않는다.
 */
async function markAuthorArticlesRead(
  db: D1DatabaseLike,
  feedId: string,
  entries: ReadonlyArray<{ articleId: string; authorEmail: string }>,
  now: string,
): Promise<void> {
  const uniqueEmails = [...new Set(entries.map((entry) => entry.authorEmail))];
  const subscribersByEmail = new Map<string, string[]>();
  for (let offset = 0; offset < uniqueEmails.length; offset += 50) {
    const chunk = uniqueEmails.slice(offset, offset + 50);
    const rows = await db
      .prepare(
        `SELECT s.user_id, LOWER(u.email) AS email
         FROM subscriptions s JOIN users u ON u.id = s.user_id
         WHERE s.feed_id = ? AND LOWER(u.email) IN (${chunk.map(() => '?').join(', ')})`
      )
      .bind(feedId, ...chunk)
      .all<{ user_id: string; email: string }>();
    for (const row of rows.results || []) {
      const list = subscribersByEmail.get(row.email) || [];
      list.push(row.user_id);
      subscribersByEmail.set(row.email, list);
    }
  }
  const pairs: Array<{ userId: string; articleId: string }> = [];
  for (const entry of entries) {
    const users = subscribersByEmail.get(entry.authorEmail);
    if (!users) continue;
    for (const userId of users) pairs.push({ userId, articleId: entry.articleId });
  }
  if (!pairs.length) return;
  const statements = [];
  for (let offset = 0; offset < pairs.length; offset += 24) {
    const chunk = pairs.slice(offset, offset + 24);
    statements.push(
      db
        .prepare(
          `INSERT INTO article_states(user_id, article_id, is_read, is_saved, read_at)
           VALUES ${chunk.map(() => '(?, ?, 1, 0, ?)').join(', ')}
           ON CONFLICT(user_id, article_id) DO NOTHING`
        )
        .bind(...chunk.flatMap((pair) => [pair.userId, pair.articleId, now]))
    );
  }
  await db.batch(statements);
}

/**
 * 새 구독을 연결한 직후, 이미 피드에 저장된 글 가운데 구독자 본인이 작성한 글만 읽음 처리한다.
 */
export async function markSubscribedAuthorArticlesRead(
  db: D1DatabaseLike,
  userId: string,
  userEmail: string,
  feedId: string,
  articles: ReadonlyArray<ParsedFeed['articles'][number]>,
  now = new Date().toISOString(),
): Promise<void> {
  const email = userEmail.trim().toLowerCase();
  if (!email) return;
  const guids = articles
    .filter((article) => article.authorEmail?.trim().toLowerCase() === email)
    .map((article) => article.guid);
  if (!guids.length) return;
  const statements = [];
  for (let offset = 0; offset < guids.length; offset += 40) {
    const chunk = guids.slice(offset, offset + 40);
    statements.push(
      db
        .prepare(
          `INSERT INTO article_states(user_id, article_id, is_read, is_saved, read_at)
           SELECT ?, a.id, 1, 0, ? FROM articles a
           WHERE a.feed_id = ? AND a.guid IN (${chunk.map(() => '?').join(', ')})
           ON CONFLICT(user_id, article_id) DO NOTHING`
        )
        .bind(userId, now, feedId, ...chunk)
    );
  }
  await db.batch(statements);
}
