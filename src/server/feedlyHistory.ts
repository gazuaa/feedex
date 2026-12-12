import { SLAP_FEED_PREFIX } from '../shared/slapFeed';
import type { D1DatabaseLike } from './types';

// Feedly 과거 글 채우기 (서버판).
//
// 예전에는 운영자 컴퓨터에서 scripts/import-feedly-history.mjs를 사용자마다 돌려야 했다. 이제 예약 실행이
// 새로 구독한 피드의 과거 글을 Feedly 공개 스트림에서 조금씩 받아 넣는다. 계정 로그인은 쓰지 않는다.
//
// - 기록은 피드 단위로 한 번만 받는다. 같은 피드를 여러 사람이 구독해도 요청은 한 번이다.
// - 공식으로 열린 길이 아니라서 요청 간격을 넉넉히 두고, 429를 받으면 길게 쉰다.
// - 부가 기능이다. 무엇이 실패해도 구독과 평소 RSS 수집은 그대로 돌아간다.
// - 기능을 켠 뒤에 생긴 구독만 대상이다. 운영자가 그전에 구독한 피드는 예전 스크립트로 이미 받았다.

export const FEEDLY_STREAM_URL = 'https://cloud.feedly.com/v3/streams/contents';
const MIN_GAP_MS = 8_000;
const MAX_GAP_MS = 60_000;
const BASE_COOLDOWN_MS = 15 * 60_000;
const MAX_COOLDOWN_MS = 6 * 60 * 60_000;
const RECOVERY_STREAK = 20;
/** 한 번의 예약 실행(5분마다)에서 보내는 최대 요청 수. 하루 1,000개 남짓이다. */
const REQUESTS_PER_RUN = 4;
/** 이보다 오래 기다려야 하면 이번 실행은 건너뛴다. */
const MAX_WAIT_MS = 60_000;
const LEASE_MS = 4.5 * 60_000;
const MAX_ATTEMPTS = 5;
/** 피드 하나에 쓰는 최대 페이지 수(50개씩, 약 10만 개). */
const MAX_PAGES = 2_000;

export const FEEDLY_HISTORY_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS feedly_history (
    feed_id TEXT PRIMARY KEY REFERENCES feeds(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'queued',
    cursor INTEGER,
    stalled INTEGER NOT NULL DEFAULT 0,
    pages INTEGER NOT NULL DEFAULT 0,
    added INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_at INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_feedly_history_pick ON feedly_history(status, next_at, updated_at)`,
  // 모든 피드가 함께 쓰는 Feedly 요청 간격과 동시 실행 잠금. 한 줄뿐이다.
  `CREATE TABLE IF NOT EXISTS feedly_history_limiter (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    installed_at INTEGER NOT NULL,
    not_before INTEGER NOT NULL DEFAULT 0,
    gap_ms INTEGER NOT NULL DEFAULT ${MIN_GAP_MS},
    strikes INTEGER NOT NULL DEFAULT 0,
    ok_streak INTEGER NOT NULL DEFAULT 0,
    lease_until INTEGER NOT NULL DEFAULT 0,
    total_requests INTEGER NOT NULL DEFAULT 0
  )`,
];

export type FeedlyHistoryStatus = 'queued' | 'running' | 'done' | 'failed' | 'skipped';

/** Feedly 스트림 항목 중 우리가 읽는 칸. */
export interface FeedlyEntry {
  id?: string;
  originId?: string;
  canonicalUrl?: string;
  alternate?: { href?: string }[];
  title?: string;
  author?: string;
  summary?: { content?: string };
  content?: { content?: string };
  visual?: { url?: string };
  published?: number;
  crawled?: number;
}

interface Limiter { installed_at: number; not_before: number; gap_ms: number; strikes: number; ok_streak: number }
interface Job { feed_id: string; xml_url: string; cursor: number | null; stalled: number; pages: number; attempts: number }

const installs = new WeakMap<object, Promise<void>>();

/** 표가 없으면 만든다. 운영 DB에 따로 마이그레이션하지 않아도 처음 쓸 때 생긴다. */
export function ensureFeedlyHistory(db: D1DatabaseLike, now = Date.now()): Promise<void> {
  let installing = installs.get(db);
  if (!installing) {
    installing = (async () => {
      for (const statement of FEEDLY_HISTORY_SCHEMA) await db.prepare(statement).run();
      await db.prepare('INSERT OR IGNORE INTO feedly_history_limiter(id,installed_at) VALUES(1,?)').bind(now).run();
    })();
    installs.set(db, installing);
    installing.catch(() => installs.delete(db));
  }
  return installing;
}

const SECRET_PARAM = /token|key|auth|secret|sig|pass|session|access|private|hash|user|uid|email/i;

/**
 * Feedly에 피드 주소를 알려도 되는지. 비공개 피드 주소에는 토큰이 들어 있을 수 있으므로
 * 그런 모양이면 보내지 않는다. X·Slap처럼 Feedly가 모르는 피드도 건너뛴다.
 */
export function feedlyCanSee(xmlUrl: string): boolean {
  let url: URL;
  try { url = new URL(xmlUrl); } catch { return false; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  if (url.username || url.password) return false;
  if (xmlUrl.startsWith(SLAP_FEED_PREFIX)) return false;
  if (/^(?:www\.)?(?:x|twitter)\.com$/i.test(url.hostname)) return false;
  if (/^(?:localhost|127\.|10\.|192\.168\.|\[)/i.test(url.hostname) || url.hostname.endsWith('.local')) return false;
  for (const name of url.searchParams.keys()) if (SECRET_PARAM.test(name)) return false;
  // 길고 무작위인 문자열(32자 이상)은 비공개 주소의 열쇠일 가능성이 높다.
  if (/[A-Za-z0-9_-]{32,}/.test(url.pathname + url.search)) return false;
  return true;
}

/**
 * 기능을 켠 뒤에 새로 구독된 피드를 대기열에 올린다. userId를 주면 그 사람의 구독만 본다.
 * 운영자가 기능을 켜기 전부터 구독하던 피드는 예전 스크립트로 이미 받았으므로 올리지 않는다.
 */
export async function queueFeedlyHistory(db: D1DatabaseLike, options: { ownerEmail?: string; userId?: string; now?: number } = {}): Promise<number> {
  const now = options.now ?? Date.now();
  await ensureFeedlyHistory(db, now);
  const limiter = await db.prepare('SELECT installed_at FROM feedly_history_limiter WHERE id=1').first<{ installed_at: number }>();
  const since = new Date(limiter?.installed_at ?? now).toISOString();
  const owner = (options.ownerEmail || '').trim().toLowerCase();
  const rows = await db.prepare(
    `SELECT f.id, f.xml_url FROM feeds f
     WHERE NOT EXISTS(SELECT 1 FROM feedly_history h WHERE h.feed_id=f.id)
       AND EXISTS(SELECT 1 FROM subscriptions s WHERE s.feed_id=f.id AND s.created_at>=? ${options.userId ? 'AND s.user_id=?' : ''})
     LIMIT 200`
  ).bind(since, ...(options.userId ? [options.userId] : [])).all<{ id: string; xml_url: string }>();
  let queued = 0;
  for (const feed of rows.results || []) {
    // 운영자의 예전 구독과 직접 만든 RSS(웹 목록에서 만든 피드)는 대상이 아니다.
    const known = owner ? await db.prepare(
      `SELECT 1 AS ok FROM subscriptions s JOIN users u ON u.id=s.user_id WHERE s.feed_id=? AND lower(u.email)=? AND s.created_at<? LIMIT 1`
    ).bind(feed.id, owner, since).first<{ ok: number }>() : null;
    const built = await db.prepare('SELECT 1 AS ok FROM rss_builders WHERE feed_id=? LIMIT 1').bind(feed.id).first<{ ok: number }>().catch(() => null);
    const status: FeedlyHistoryStatus = known || built || !feedlyCanSee(feed.xml_url) ? 'skipped' : 'queued';
    const result = await db.prepare(
      'INSERT OR IGNORE INTO feedly_history(feed_id,status,created_at,updated_at) VALUES(?,?,?,?)'
    ).bind(feed.id, status, now, now).run();
    if (status === 'queued' && Number(result.meta?.changes)) queued++;
  }
  return queued;
}

export interface FeedlyRunOptions {
  /** 받은 항목을 글로 저장하고 새로 넣은 개수를 돌려준다. */
  save: (feedId: string, entries: FeedlyEntry[]) => Promise<number>;
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  maxRequests?: number;
}

export function retryDelay(headers: Headers, now: number): number {
  const retryAfter = headers.get('retry-after');
  const seconds = retryAfter == null || retryAfter.trim() === '' ? NaN : Number(retryAfter);
  const retryAt = Number.isFinite(seconds) ? now + Math.max(0, seconds) * 1000 : Date.parse(retryAfter || '');
  const reset = Number(headers.get('x-ratelimit-reset'));
  return Math.max(0, Number.isFinite(retryAt) ? retryAt - now : 0, Number.isFinite(reset) ? reset * 1000 : 0);
}

/** 예약 실행 한 번 분량의 Feedly 요청을 보낸다. 다른 실행이 돌고 있으면 아무것도 하지 않는다. */
export async function runFeedlyHistory(db: D1DatabaseLike, options: FeedlyRunOptions): Promise<{ requests: number }> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const fetchImpl = options.fetchImpl ?? fetch;
  const random = options.random ?? Math.random;
  const maxRequests = options.maxRequests ?? REQUESTS_PER_RUN;
  await ensureFeedlyHistory(db, now());

  const lease = now() + LEASE_MS;
  const locked = await db.prepare('UPDATE feedly_history_limiter SET lease_until=? WHERE id=1 AND lease_until<=?').bind(lease, now()).run();
  if (!Number(locked.meta?.changes)) return { requests: 0 };

  let requests = 0;
  const setLimiter = (values: Partial<Limiter>) => {
    const keys = Object.keys(values) as (keyof Limiter)[];
    return db.prepare(`UPDATE feedly_history_limiter SET ${keys.map((key) => `${key}=?`).join(',')} WHERE id=1`).bind(...keys.map((key) => values[key])).run();
  };
  const failJob = (job: Job, message: string) => {
    const attempts = job.attempts + 1;
    return db.prepare('UPDATE feedly_history SET status=?,attempts=?,next_at=?,last_error=?,updated_at=? WHERE feed_id=?')
      .bind(attempts >= MAX_ATTEMPTS ? 'failed' : 'running', attempts, now() + 30 * 60_000 * attempts, message.slice(0, 300), now(), job.feed_id).run();
  };
  const finishJob = (job: Job, reason: string | null) =>
    db.prepare("UPDATE feedly_history SET status='done',last_error=?,attempts=0,updated_at=? WHERE feed_id=?").bind(reason, now(), job.feed_id).run();

  try {
    while (requests < maxRequests) {
      const limiter = await db.prepare('SELECT installed_at,not_before,gap_ms,strikes,ok_streak FROM feedly_history_limiter WHERE id=1').first<Limiter>();
      if (!limiter) break;
      const wait = limiter.not_before - now();
      if (wait > MAX_WAIT_MS) break;
      // 구독이 남아 있는 피드만, 가장 오래 기다린 것부터 돌아가며 받는다.
      const job = await db.prepare(
        `SELECT h.feed_id,f.xml_url,h.cursor,h.stalled,h.pages,h.attempts FROM feedly_history h JOIN feeds f ON f.id=h.feed_id
         WHERE h.status IN ('queued','running') AND h.next_at<=? AND EXISTS(SELECT 1 FROM subscriptions s WHERE s.feed_id=h.feed_id)
         ORDER BY h.updated_at ASC LIMIT 1`
      ).bind(now() + Math.max(0, wait)).first<Job>();
      if (!job) break;
      if (wait > 0) await sleep(wait);
      requests++;

      const params = new URLSearchParams({ streamId: `feed/${job.xml_url}`, count: '50', ranked: 'oldest' });
      if (job.cursor != null) params.set('newerThan', String(job.cursor));
      let response: Response;
      try {
        response = await fetchImpl(`${FEEDLY_STREAM_URL}?${params}`, {
          headers: { 'User-Agent': 'Mozilla/5.0 (compatible; FeedEx history import)', Accept: 'application/json' },
          signal: AbortSignal.timeout(20_000),
        });
      } catch (error) {
        await setLimiter({ not_before: now() + limiter.gap_ms });
        await failJob(job, error instanceof Error ? error.message : 'network error');
        continue;
      }
      await db.prepare('UPDATE feedly_history_limiter SET total_requests=total_requests+1 WHERE id=1').run();

      if (response.status === 429) {
        await response.body?.cancel();
        const strikes = limiter.strikes + 1;
        const backoff = Math.min(MAX_COOLDOWN_MS, BASE_COOLDOWN_MS * 2 ** Math.min(strikes - 1, 5));
        // 서버가 정한 대기 시간은 최소값이다. 우리 상한보다 길어도 따른다.
        const delay = Math.max(backoff, retryDelay(response.headers, now())) + Math.floor(random() * 30_000);
        await setLimiter({ strikes, ok_streak: 0, gap_ms: Math.min(MAX_GAP_MS, Math.max(MIN_GAP_MS, limiter.gap_ms * 2)), not_before: now() + delay });
        break;
      }
      if (response.status === 404) {
        await response.body?.cancel();
        await setLimiter({ not_before: now() + limiter.gap_ms });
        await finishJob(job, 'not_found');
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        await setLimiter({ not_before: now() + Math.max(limiter.gap_ms, retryDelay(response.headers, now())) });
        await failJob(job, `Feedly HTTP ${response.status}`);
        continue;
      }

      // 성공이 꾸준히 이어질 때만 간격을 다시 줄인다.
      let { gap_ms: gap, strikes, ok_streak: streak } = limiter;
      streak++;
      if (streak >= RECOVERY_STREAK && (strikes > 0 || gap > MIN_GAP_MS)) { gap = Math.max(MIN_GAP_MS, Math.floor(gap / 2)); strikes = Math.max(0, strikes - 1); streak = 0; }
      const limit = Number(response.headers.get('x-ratelimit-limit')), count = Number(response.headers.get('x-ratelimit-count'));
      const quotaNotBefore = limit > 0 && count >= limit ? now() + retryDelay(response.headers, now()) : 0;
      await setLimiter({ gap_ms: gap, strikes, ok_streak: streak, not_before: Math.max(quotaNotBefore, now() + gap) });

      let entries: FeedlyEntry[];
      try {
        const body = await response.json() as { items?: unknown };
        entries = Array.isArray(body.items) ? body.items as FeedlyEntry[] : [];
      } catch {
        await failJob(job, 'invalid response');
        continue;
      }
      if (!entries.length) { await finishJob(job, null); continue; }

      let added: number;
      try { added = await options.save(job.feed_id, entries); }
      catch (error) { await failJob(job, error instanceof Error ? error.message : 'save failed'); continue; }

      // newerThan은 그 값을 넣지 않는다. 가장 늦은 수집 시각보다 1ms 앞에서 다시 시작해 같은 시각의 글을
      // 놓치지 않고, 그래도 앞으로 가지 못하면 그 시각을 넘긴다(예전 스크립트와 같은 규칙).
      const newest = Math.max(...entries.map((entry) => entry.crawled || entry.published || 0));
      const previous = job.cursor ?? -1;
      const next = newest - 1 > previous ? newest - 1 : newest;
      const stalled = next <= previous ? job.stalled + 1 : 0;
      const pages = job.pages + 1;
      const status: FeedlyHistoryStatus = stalled >= 3 ? 'failed' : pages >= MAX_PAGES ? 'done' : 'running';
      const reason = stalled >= 3 ? 'cursor stalled' : pages >= MAX_PAGES ? 'page_limit' : null;
      await db.prepare('UPDATE feedly_history SET status=?,cursor=?,stalled=?,pages=?,added=added+?,attempts=0,next_at=0,last_error=?,updated_at=? WHERE feed_id=?')
        .bind(status, Math.max(next, previous), stalled, pages, added, reason, now(), job.feed_id).run();
    }
  } finally {
    await db.prepare('UPDATE feedly_history_limiter SET lease_until=0 WHERE id=1 AND lease_until=?').bind(lease).run();
  }
  return { requests };
}

export interface FeedlyHistorySummary {
  total: number;
  done: number;
  active: number;
  failed: number;
  added: number;
  /** Feedly가 잠시 쉬라고 해서 기다리는 중이면 다시 시작할 시각(ms). */
  pausedUntil: number | null;
}

/** 한 사람의 구독 기준 진행 상황. 부르는 김에 그 사람의 새 구독을 대기열에 올린다. */
export async function feedlyHistorySummary(db: D1DatabaseLike, userId: string, ownerEmail?: string, now = Date.now()): Promise<FeedlyHistorySummary> {
  await queueFeedlyHistory(db, { ownerEmail, userId, now });
  const row = await db.prepare(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(h.status='done'),0) AS done,
            COALESCE(SUM(h.status IN ('queued','running')),0) AS active,
            COALESCE(SUM(h.status='failed'),0) AS failed,
            COALESCE(SUM(h.added),0) AS added
     FROM subscriptions s JOIN feedly_history h ON h.feed_id=s.feed_id
     WHERE s.user_id=? AND h.status!='skipped'`
  ).bind(userId).first<{ total: number; done: number; active: number; failed: number; added: number }>();
  const limiter = await db.prepare('SELECT not_before FROM feedly_history_limiter WHERE id=1').first<{ not_before: number }>();
  const pausedUntil = limiter && limiter.not_before - now > MAX_WAIT_MS ? limiter.not_before : null;
  return {
    total: Number(row?.total || 0), done: Number(row?.done || 0), active: Number(row?.active || 0),
    failed: Number(row?.failed || 0), added: Number(row?.added || 0), pausedUntil,
  };
}
