// Feedly 과거 글 채우기(서버판) 시험. 설치한 패키지 없이 Node만으로 돈다.
//   node --experimental-strip-types scripts/verify-feedly-history.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

// 소스는 확장자 없이 서로를 부른다(Vite 방식). Node가 .ts를 찾도록 이름 풀이만 돕는다.
register('data:text/javascript,' + encodeURIComponent(`
export async function resolve(specifier, context, next) {
  try { return await next(specifier, context); }
  catch (error) { if (specifier.startsWith('.') && !/\\.[cm]?[jt]s$/.test(specifier)) return next(specifier + '.ts', context); throw error; }
}`));
const { queueFeedlyHistory, runFeedlyHistory, feedlyHistorySummary, feedlyCanSee } = await import('../src/server/feedlyHistory.ts');

/** 시험용 D1. 실제 D1처럼 run()이 바뀐 행 수를 meta.changes로 알려 준다. */
function d1() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE users(id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL);
    CREATE TABLE feeds(id TEXT PRIMARY KEY, xml_url TEXT UNIQUE NOT NULL);
    CREATE TABLE rss_builders(feed_id TEXT UNIQUE NOT NULL);
    CREATE TABLE subscriptions(user_id TEXT, feed_id TEXT, created_at TEXT, UNIQUE(user_id, feed_id));
  `);
  const statement = (sql, params = []) => ({
    bind: (...values) => statement(sql, values.map((v) => v === undefined ? null : v)),
    first: async () => db.prepare(sql).get(...params) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...params), success: true }),
    run: async () => { const r = db.prepare(sql).run(...params); return { success: true, meta: { changes: Number(r.changes) } }; },
  });
  return { raw: db, prepare: (sql) => statement(sql), batch: async () => [], exec: async (sql) => { db.exec(sql); return { count: 0, duration: 0 }; } };
}
const iso = (ms) => new Date(ms).toISOString();
const page = (from, count) => ({ items: Array.from({ length: count }, (_, i) => ({ id: `e${from + i}`, originId: `https://a.test/${from + i}`, crawled: 1000 + from + i })) });

test('비공개 주소와 Feedly가 모르는 피드는 보내지 않는다', () => {
  assert.equal(feedlyCanSee('https://blog.test/feed.xml'), true);
  assert.equal(feedlyCanSee('https://www.youtube.com/feeds/videos.xml?channel_id=UC1234567890abcdefghij'), true);
  assert.equal(feedlyCanSee('https://news.test/rss?token=abc'), false);
  assert.equal(feedlyCanSee('https://news.test/private/0123456789abcdef0123456789abcdef/rss'), false);
  assert.equal(feedlyCanSee('https://me:pw@news.test/rss'), false);
  assert.equal(feedlyCanSee('https://x.com/someone'), false);
  assert.equal(feedlyCanSee('https://slap.jyk.workers.dev/feed/T1/C1'), false);
});

test('기능을 켠 뒤의 새 구독만 올리고, 운영자의 예전 구독과 직접 만든 RSS는 건너뛴다', async () => {
  const db = d1();
  db.raw.exec(`INSERT INTO users VALUES('owner','Owner@test'),('guest','guest@test');
    INSERT INTO feeds VALUES('old','https://old.test/rss'),('new','https://new.test/rss'),('mine','https://mine.test/rss'),('built','https://built.test/list'),('secret','https://s.test/rss?key=1');
    INSERT INTO rss_builders VALUES('built');
    INSERT INTO subscriptions VALUES('guest','old','${iso(500)}');`);
  await queueFeedlyHistory(db, { ownerEmail: 'owner@test', now: 1000 });
  db.raw.exec(`INSERT INTO subscriptions VALUES('owner','mine','${iso(900)}'),('guest','mine','${iso(2000)}'),('guest','new','${iso(2000)}'),('guest','built','${iso(2000)}'),('guest','secret','${iso(2000)}');`);
  assert.equal(await queueFeedlyHistory(db, { ownerEmail: 'owner@test', now: 3000 }), 1);
  const rows = Object.fromEntries(db.raw.prepare('SELECT feed_id,status FROM feedly_history').all().map((r) => [r.feed_id, r.status]));
  assert.deepEqual(rows, { mine: 'skipped', new: 'queued', built: 'skipped', secret: 'skipped' });
});

test('스트림을 첫 글부터 따라가고 빈 페이지에서 끝내며, 요청 사이를 넉넉히 띄운다', async () => {
  const db = d1();
  await queueFeedlyHistory(db, { now: 0 });
  db.raw.exec(`INSERT INTO users VALUES('u','u@test'); INSERT INTO feeds VALUES('f','https://blog.test/feed');
    INSERT INTO subscriptions VALUES('u','f','${iso(10)}');`);
  await queueFeedlyHistory(db, { now: 50 });
  let clock = 100_000;
  const asked = [], saved = [];
  const pages = [page(0, 50), page(50, 20), { items: [] }];
  const options = {
    now: () => clock, sleep: async (ms) => { clock += ms; }, random: () => 0,
    fetchImpl: async (url) => { asked.push({ at: clock, url: new URL(url) }); return Response.json(pages.shift()); },
    save: async (feedId, entries) => { saved.push(...entries.map((e) => e.id)); return entries.length; },
  };
  assert.equal((await runFeedlyHistory(db, options)).requests, 3);
  assert.equal(asked[0].url.searchParams.get('streamId'), 'feed/https://blog.test/feed');
  assert.equal(asked[0].url.searchParams.get('ranked'), 'oldest');
  assert.equal(asked[0].url.searchParams.get('newerThan'), null);
  assert.equal(asked[1].url.searchParams.get('newerThan'), String(1000 + 49 - 1));
  assert.ok(asked[1].at - asked[0].at >= 8000, '요청 간격은 8초 이상');
  assert.equal(saved.length, 70);
  const job = db.raw.prepare('SELECT status,added,pages FROM feedly_history').get();
  assert.deepEqual({ ...job }, { status: 'done', added: 70, pages: 2 });
  const summary = await feedlyHistorySummary(db, 'u', undefined, clock);
  assert.deepEqual(summary, { total: 1, done: 1, active: 0, failed: 0, added: 70, pausedUntil: null });
});

test('429를 받으면 길게 쉬고, 그동안의 실행은 요청하지 않는다', async () => {
  const db = d1();
  await queueFeedlyHistory(db, { now: 0 });
  db.raw.exec(`INSERT INTO users VALUES('u','u@test'); INSERT INTO feeds VALUES('f','https://blog.test/feed');
    INSERT INTO subscriptions VALUES('u','f','${iso(10)}');`);
  await queueFeedlyHistory(db, { now: 50 });
  let clock = 100_000, calls = 0;
  const options = {
    now: () => clock, sleep: async (ms) => { clock += ms; }, random: () => 0,
    fetchImpl: async () => { calls++; return new Response('', { status: 429, headers: { 'retry-after': '60' } }); },
    save: async () => 0,
  };
  await runFeedlyHistory(db, options);
  assert.equal(calls, 1);
  clock += 5 * 60_000;
  await runFeedlyHistory(db, options);
  assert.equal(calls, 1, '15분 쉬는 동안은 보내지 않는다');
  const summary = await feedlyHistorySummary(db, 'u', undefined, clock);
  assert.ok(summary.pausedUntil > clock);
  assert.equal(summary.active, 1);
});

test('저장이나 네트워크가 실패해도 예외를 밖으로 내지 않고, 다섯 번 실패하면 그 피드만 멈춘다', async () => {
  const db = d1();
  await queueFeedlyHistory(db, { now: 0 });
  db.raw.exec(`INSERT INTO users VALUES('u','u@test'); INSERT INTO feeds VALUES('f','https://blog.test/feed');
    INSERT INTO subscriptions VALUES('u','f','${iso(10)}');`);
  await queueFeedlyHistory(db, { now: 50 });
  let clock = 100_000;
  const options = {
    now: () => clock, sleep: async (ms) => { clock += ms; }, random: () => 0,
    fetchImpl: async () => { throw new Error('offline'); }, save: async () => 0,
  };
  for (let i = 0; i < 5; i++) { await runFeedlyHistory(db, options); clock += 3 * 60 * 60_000; }
  const job = db.raw.prepare('SELECT status,attempts,last_error FROM feedly_history').get();
  assert.deepEqual({ ...job }, { status: 'failed', attempts: 5, last_error: 'offline' });
});

test('다른 실행이 잠금을 잡고 있으면 아무것도 하지 않는다', async () => {
  const db = d1();
  await queueFeedlyHistory(db, { now: 0 });
  db.raw.exec(`UPDATE feedly_history_limiter SET lease_until=${10 ** 12}`);
  const result = await runFeedlyHistory(db, { now: () => 1000, fetchImpl: async () => { throw new Error('보내면 안 된다'); }, save: async () => 0 });
  assert.equal(result.requests, 0);
});
