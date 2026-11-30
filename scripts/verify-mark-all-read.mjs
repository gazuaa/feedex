import assert from 'node:assert/strict';
import { createServer } from 'vite';

const vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false }, appType: 'custom', logLevel: 'silent' });
const originalNow = Date.now;
let now = Date.parse('2026-12-01T00:00:00.000Z');
Date.now = () => now;

try {
  const { app } = await vite.ssrLoadModule('/src/server/app.ts');
  const { LocalD1Database } = await vite.ssrLoadModule('/src/server/localD1.ts');
  const { ReaderCache, articlePageKey } = await vite.ssrLoadModule('/src/client/readerCache.ts');
  const { ReaderSync } = await vite.ssrLoadModule('/src/client/readerSync.ts');
  const { collectMarkAllReadIds, shouldRefreshAfterMarkAllRead } = await vite.ssrLoadModule('/src/client/markAllRead.ts');
  const { xStatusId } = await vite.ssrLoadModule('/src/shared/xFeed.ts');
  const { repostKey } = await vite.ssrLoadModule('/src/client/repostGroups.ts');

  // 1. xStatusId / repostKey 검증
  assert.equal(xStatusId('https://x.com/alice/status/12345', 'x:12345'), '12345');
  assert.equal(xStatusId('https://mobile.twitter.com/bob/status/67890?s=20'), '67890');
  assert.equal(xStatusId('https://example.com/news/1', 'x:999'), '999');
  assert.equal(xStatusId('https://example.com/news/1', 'rss-guid-1'), null);
  assert.equal(repostKey({ url: 'https://x.com/alice/status/12345', guid: 'x:12345' }), 'x:12345');

  // 2. 서버 /api/articles/mark-all-read: X 재게시 묶음의 위/아래 모두 읽음 + 기준 묶음 보존 + 폴더 격리
  const db = new LocalD1Database(':memory:', 'migrations/0001_schema.sql');
  const env = { DB: db, ALLOW_QUICK_LOGIN: 'true' };
  const owner = await (await app.request('/api/auth/google/quick', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'mark@example.test' }),
  }, env)).json();

  const stamp = new Date(now).toISOString();
  await db.prepare('INSERT INTO folders(id,user_id,name,created_at) VALUES(?,?,?,?)').bind('folder-x', owner.user.id, 'X', stamp).run();
  await db.prepare('INSERT INTO folders(id,user_id,name,created_at) VALUES(?,?,?,?)').bind('folder-other', owner.user.id, 'Other', stamp).run();

  for (const [feedId, url, title, folderId] of [
    ['x1', 'https://x.com/acc1', 'Acc1 (@acc1)', 'folder-x'],
    ['x2', 'https://x.com/acc2', 'Acc2 (@acc2)', 'folder-x'],
    ['x3', 'https://x.com/outside', 'Outside (@outside)', 'folder-other'],
  ]) {
    await db.prepare('INSERT INTO feeds(id,xml_url,title,created_at) VALUES(?,?,?,?)').bind(feedId, url, title, stamp).run();
    await db.prepare('INSERT INTO subscriptions(id,user_id,feed_id,folder_id,created_at) VALUES(?,?,?,?,?)').bind(`sub-${feedId}`, owner.user.id, feedId, folderId, stamp).run();
  }

  const insertX = (id, feedId, statusId, minutesAgo, repostTitle) => db.prepare(
    'INSERT INTO articles(id,feed_id,guid,title,url,published_at,created_at) VALUES(?,?,?,?,?,?,?)'
  ).bind(
    id, feedId, `x:${statusId}`, repostTitle, `https://x.com/orig/status/${statusId}`,
    new Date(now - minutesAgo * 60_000).toISOString(), stamp,
  ).run();

  // 기준 X 글 묶음(x:9001): 같은 시각(30분 전)에 재게시되어 ID 순서상 anchor-a < anchor-b
  await insertX('anchor-a', 'x1', '9001', 30, 'RT by @acc1: Anchor');
  await insertX('anchor-b', 'x2', '9001', 30, 'RT by @acc2: Anchor');

  // 아래쪽 범위(olderThan)에 걸친 X 재게시 묶음(x:9002): 하나는 50분 전(below), 하나는 10분 전(above), 다른 폴더 하나는 outside
  await insertX('repost-below', 'x1', '9002', 50, 'RT by @acc1: Shared');
  await insertX('repost-above', 'x2', '9002', 10, 'RT by @acc2: Shared');
  await insertX('repost-outside', 'x3', '9002', 50, 'RT by @outside: Shared');

  // 위쪽 범위(newerThan)에 걸친 X 재게시 묶음(x:9003): 대표(top-read, 5분 전)는 이미 읽음이고 형제(top-unread, 40분 전)만 안 읽음
  await insertX('top-read', 'x1', '9003', 5, 'RT by @acc1: Top');
  await insertX('top-unread', 'x2', '9003', 40, 'RT by @acc2: Top');
  await db.prepare('INSERT INTO article_states(user_id,article_id,is_read) VALUES(?,?,1)').bind(owner.user.id, 'top-read').run();

  const markAll = async (body) => {
    const res = await app.request('/api/articles/mark-all-read', {
      method: 'POST',
      headers: { authorization: `Bearer ${owner.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }, env);
    assert.equal(res.status, 200);
    return (await res.json()).markedCount;
  };
  const readSet = async () => {
    const rows = await db.prepare('SELECT article_id, is_read FROM article_states WHERE user_id = ?').bind(owner.user.id).all();
    return new Set(rows.results.filter((row) => Number(row.is_read) === 1).map((row) => row.article_id));
  };

  // folder-x에서 anchor-b보다 아래(olderThan) 읽음 처리:
  // anchor-a(같은 시각 30분 전, id < anchor-b)는 기준 X 글 묶음이므로 읽음 처리되면 안 된다!
  // repost-below는 물론 같은 X 글 묶음인 repost-above도 함께 읽음 처리돼야 하며, 다른 폴더의 repost-outside는 건드리지 않아야 한다.
  const markedOlder = await markAll({ scope: 'folder', folderId: 'folder-x', olderThan: 'anchor-b' });
  assert.equal(markedOlder, 3);
  let read = await readSet();
  assert.equal(read.has('anchor-a'), false, '기준 X 글의 재게시 형제는 olderThan에서 제외돼야 한다.');
  assert.equal(read.has('anchor-b'), false);
  assert.equal(read.has('repost-below'), true);
  assert.equal(read.has('repost-above'), true, '범위 내 X 재게시 형제는 함께 읽음 처리돼야 한다.');
  assert.equal(read.has('repost-outside'), false, '다른 폴더의 X 글은 건드리지 않는다.');
  assert.equal(read.has('top-unread'), true, '아래쪽에 있는 안 읽은 형제도 함께 읽음 처리된다.');

  // 이번에는 top-unread와 anchor-a가 안 읽음인 상태에서 anchor-a보다 위(newerThan) 읽음 처리
  await db.prepare('DELETE FROM article_states WHERE user_id = ? AND article_id = ?').bind(owner.user.id, 'top-unread').run();
  const markedNewer = await markAll({ scope: 'folder', folderId: 'folder-x', newerThan: 'anchor-a' });
  assert.equal(markedNewer, 1);
  read = await readSet();
  assert.equal(read.has('anchor-b'), false, '기준 X 글의 재게시 형제는 newerThan에서도 제외돼야 한다.');
  assert.equal(read.has('top-unread'), true, '위쪽 범위의 대표가 이미 읽음이어도 묶인 안 읽은 형제가 읽음 처리돼야 한다.');

  // 3. ReaderCache + ReaderSync 검증: X 본문·썸네일 보강 시 revision 불변 + markListsStale 동작
  const snapshots = new Map();
  const storage = {
    async read(account, key) { return structuredClone(snapshots.get(`${account}:${key}`)); },
    async write(row) { snapshots.set(`${row.account}:${row.key}`, structuredClone(row)); },
    async remove(account) { for (const [key, row] of snapshots) if (row.account === account) snapshots.delete(key); },
    async keys(account) { return [...snapshots.values()].filter((row) => row.account === account).map((row) => row.key); },
  };
  let deferredResolve;
  const deferredPromise = new Promise((resolve) => { deferredResolve = resolve; });
  let phase = 'wait';
  const cache = new ReaderCache(owner.user.id, storage, () => now);
  const query = new URLSearchParams('scope=folder&folderId=folder-x&unreadOnly=true');
  const key = articlePageKey(query);
  const xArticle = {
    id: 'x-deferred-1', feed_id: 'x1', feed_title: 'Acc1', feed_favicon: null, feed_html_url: 'https://x.com/acc1',
    folder_id: 'folder-x', folder_name: 'X', guid: 'x:777', title: 'X post', url: 'https://x.com/acc1/status/777',
    author: '@acc1', summary: 'X post', content_html: null, full_content_html: null, ai_summary: null,
    thumbnail_url: null, published_at: stamp, is_read: false, is_saved: false, body_deferred: true,
  };
  cache.put('bootstrap', {
    syncCursor: { sequence: 1, checkedAt: now, nextBoundary: now + 86_400_000, account: owner.user.id, blockRevision: 0 },
    cacheEpoch: 'epoch-1',
    folders: [],
    subscriptions: [{ id: 'sub-x1', feed_id: 'x1', folder_id: 'folder-x', custom_title: null, xml_url: 'https://x.com/acc1', html_url: 'https://x.com/acc1', title: 'Acc1', description: null, favicon_url: null, last_fetched_at: null, last_error: null, unread_count: 1, total_count: 1, saved_count: 0 }],
    counts: { totalUnread: 1, totalArticles: 1, savedCount: 0, todayCount: 1, todayTotal: 1 },
    curatedFeeds: [],
  });
  cache.put(key, { articles: [xArticle], hasMore: false, syncEpoch: 'epoch-1' });

  // 강제로 캐시를 stale 시켜 sync.page()가 네트워크 요청을 타게 하고, 응답 도중 X 본문 보강 실행
  cache.markListsStale();
  const revBefore = cache.revision;
  const sync = new ReaderSync(cache, async (path) => {
    if (path.startsWith('/api/articles?')) {
      if (phase === 'wait') await deferredPromise;
      return { articles: [xArticle], hasMore: false };
    }
    return { cursor: { sequence: 2, checkedAt: now, nextBoundary: now + 86_400_000, account: owner.user.id, blockRevision: 0 }, changed: false, articles: [], articleChangedIds: [], removedIds: [], subscriptionCounts: [] };
  });

  const pagePromise = sync.page(query, () => true, async () => {});
  await Promise.resolve();
  await Promise.resolve();
  cache.updateMany(new Map([['x-deferred-1', { content_html: '<p>X body</p>', body_deferred: false, thumbnail_url: 'https://pbs.twimg.com/media/test.jpg' }]]));
  assert.equal(cache.revision, revBefore, 'X 본문/썸네일 보강만으로는 캐시 세대(revision)를 올리지 않는다.');
  deferredResolve();
  const loadedPage = await pagePromise;
  assert.ok(loadedPage, 'X 본문 보강이 진행 중인 sync.page() 응답을 취소시키지 않는다.');

  // 읽음 변경 등 목록 영향 필드는 revision을 올린다.
  cache.updateMany(new Map([['x-deferred-1', { is_read: true }]]));
  assert.equal(cache.revision, revBefore + 1);

  // markListsStale()이 이전 unread override를 제거하고 캐시 페이지를 stale로 표시하는지 검증
  cache.updateArticle(xArticle, { ...xArticle, is_read: false });
  phase = 'fresh';
  cache.markListsStale();
  assert.equal(sync.ready(query), undefined, '모두 읽음 직후 markListsStale() 뒤에는 낡은 ready 캐시를 쓰지 않는다.');
  const refreshed = await sync.page(query, () => true, async () => {});
  assert.equal(refreshed.articles.length, 1);

  // 4. collectMarkAllReadIds / shouldRefreshAfterMarkAllRead 검증
  const localPool = [
    { ...xArticle, id: 'a1', feed_id: 'x1', url: 'https://x.com/orig/status/9001', guid: 'x:9001', published_at: new Date(now - 30 * 60_000).toISOString() },
    { ...xArticle, id: 'a2', feed_id: 'x2', url: 'https://x.com/orig/status/9001', guid: 'x:9001', published_at: new Date(now - 30 * 60_000).toISOString() },
    { ...xArticle, id: 'b1', feed_id: 'x1', url: 'https://x.com/orig/status/9002', guid: 'x:9002', published_at: new Date(now - 50 * 60_000).toISOString() },
    { ...xArticle, id: 'b2', feed_id: 'x2', url: 'https://x.com/orig/status/9002', guid: 'x:9002', published_at: new Date(now - 10 * 60_000).toISOString() },
    { ...xArticle, id: 'out', feed_id: 'x3', url: 'https://x.com/orig/status/9002', guid: 'x:9002', published_at: new Date(now - 50 * 60_000).toISOString() },
  ];
  const folderFeeds = new Set(['x1', 'x2']);
  const picked = collectMarkAllReadIds(
    localPool,
    { scope: 'folder', folderId: 'folder-x', feedId: null, name: 'X', search: '', savedOnly: false, edge: { articleId: 'a2', side: 'below', older: true } },
    localPool[1],
    folderFeeds,
    now,
  );
  assert.deepEqual([...picked].sort(), ['b1', 'b2'], '로컬 즉시 반영도 기준 X 묶음은 남기고 범위 내 X 형제는 모두 포함한다.');

  assert.equal(shouldRefreshAfterMarkAllRead(
    { scope: 'folder', folderId: 'folder-x', feedId: null, name: 'X', search: '', savedOnly: false },
    { scope: 'folder', folderId: 'folder-x', feedId: null },
  ), true);
  assert.equal(shouldRefreshAfterMarkAllRead(
    { scope: 'folder', folderId: 'folder-x', feedId: null, name: 'X', search: '', savedOnly: false, edge: { articleId: 'a2', side: 'below', older: true } },
    { scope: 'folder', folderId: 'folder-x', feedId: null },
  ), false, '위/아래 일부 읽음 뒤에는 불필요한 피드 새로고침으로 스크롤을 흔들지 않는다.');
  assert.equal(shouldRefreshAfterMarkAllRead(
    { scope: 'folder', folderId: 'folder-other', feedId: null, name: 'Other', search: '', savedOnly: false },
    { scope: 'folder', folderId: 'folder-x', feedId: null },
  ), false);

  console.log('PASS: mark-all-read X repost grouping (above/below), cache revision stability on X enrichment, stale list invalidation, and optimistic selection.');
} finally {
  Date.now = originalNow;
  await vite.close();
}
