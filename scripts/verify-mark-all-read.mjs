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
  const { xStatusId, xStatusTime } = await vite.ssrLoadModule('/src/shared/xFeed.ts');
  // 글 번호에서 작성 시각을 읽는다(목록 인용 상자의 날짜). 옛 짧은 번호는 읽지 않는다.
  assert.equal(xStatusTime('https://x.com/Jamie1Coutts/status/2128785720492147009'), '2026-12-04T09:37:21.348Z');
  assert.equal(xStatusTime('https://x.com/quoted/status/1999'), null);
  assert.equal(xStatusTime(null), null);
  const { groupReposts, repostKey } = await vite.ssrLoadModule('/src/client/repostGroups.ts');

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

  const insertX = (id, feedId, statusId, minutesAgo, repostTitle, guid = `x:${statusId}`, url = `https://x.com/orig/status/${statusId}`) => db.prepare(
    'INSERT INTO articles(id,feed_id,guid,title,url,published_at,created_at) VALUES(?,?,?,?,?,?,?)'
  ).bind(
    id, feedId, guid, repostTitle, url,
    new Date(now - minutesAgo * 60_000).toISOString(), stamp,
  ).run();

  // 기준 X 글 묶음(x:9001): 같은 시각(30분 전)에 재게시되어 ID 순서상 anchor-a < anchor-b
  await insertX('anchor-a', 'x1', '9001', 30, 'RT by @acc1: Anchor');
  await insertX('anchor-b', 'x2', '9001', 30, 'RT by @acc2: Anchor');

  // 묶음(x:9002)의 글은 기준 위아래에 있지만 최신순에서는 위쪽에만 하나 나온다.
  await insertX('repost-below', 'x1', '9002', 50, 'RT by @acc1: Shared');
  await insertX('repost-above', 'x2', '9002', 10, 'RT by @acc2: Shared');
  await insertX('repost-outside', 'x3', '9002', 50, 'RT by @outside: Shared');

  // 예전 주소와 GUID를 쓰는 두 번째 글도 같은 X 번호로 묶인다.
  await insertX('top-read', 'x1', '9003', 5, 'RT by @acc1: Top');
  await insertX('top-unread', 'x2', '9003', 40, 'RT by @acc2: Top', 'legacy-9003', 'https://mobile.twitter.com/orig/status/9003?s=20');
  await insertX('plain-below', 'x1', '9004', 60, 'Other article', 'news-9004', 'https://example.test/status/9004');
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

  const folder = { scope: 'folder', folderId: 'folder-x' };
  const markedOlder = await markAll({ ...folder, sort: 'newest', olderThan: 'anchor-b' });
  assert.equal(markedOlder, 1);
  let read = await readSet();
  assert.deepEqual([...read].sort(), ['plain-below', 'top-read'], '최신순 기준보다 위에 보이는 묶음과 기준 묶음은 남긴다.');

  const markedNewer = await markAll({ ...folder, sort: 'newest', newerThan: 'anchor-b' });
  assert.equal(markedNewer, 3);
  read = await readSet();
  assert.deepEqual([...read].sort(), ['plain-below', 'repost-above', 'repost-below', 'top-read', 'top-unread'], '다른 주소의 글은 함께 읽고 다른 폴더는 건드리지 않는다.');

  const reset = () => db.prepare("DELETE FROM article_states WHERE user_id = ? AND article_id != 'top-read'").bind(owner.user.id).run();
  await reset();
  assert.equal(await markAll({ ...folder, sort: 'oldest', newerThan: 'anchor-a' }), 0, '오래된순에서 두 묶음 모두 기준 위에 있다.');
  assert.equal(await markAll({ ...folder, sort: 'oldest', olderThan: 'anchor-a' }), 4);

  await reset();
  assert.equal(await markAll({ ...folder, unreadOnly: true, sort: 'newest', newerThan: 'anchor-b' }), 2, '안 읽은 목록에 없는 읽은 글은 대표로 쓰지 않는다.');
  assert.equal((await readSet()).has('top-unread'), false);
  assert.equal(await markAll({ ...folder, unreadOnly: true, sort: 'newest', newerThan: 'anchor-b', visibleArticleIds: ['top-read', 'anchor-b'] }), 1, '화면에 남아 있던 읽은 대표는 목록의 위치를 유지한다.');

  await reset();
  assert.equal(await markAll({ ...folder, sort: 'newest', newerThan: 'anchor-b', visibleArticleIds: ['top-unread', 'anchor-b', 'repost-above'] }), 1, '화면에서 유지한 순서가 발행 시각과 다를 때에는 위에 보이는 묶음만 처리한다.');
  assert.deepEqual([...(await readSet())].sort(), ['top-read', 'top-unread']);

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
  const visibleArticleIds = groupReposts(localPool.filter((row) => folderFeeds.has(row.feed_id))
    .sort((a, b) => b.published_at.localeCompare(a.published_at) || b.id.localeCompare(a.id))).rows.map((row) => row.id);
  const localTarget = { scope: 'folder', folderId: 'folder-x', feedId: null, name: 'X', search: '', savedOnly: false };
  const edgeBelow = { articleId: 'a2', side: 'below', older: true, sort: 'newest', unreadOnly: false, visibleArticleIds };
  const picked = collectMarkAllReadIds(
    localPool,
    { ...localTarget, edge: edgeBelow },
    localPool[1],
    folderFeeds,
    now,
  );
  assert.deepEqual([...picked], [], '최신순에서 아래 글을 읽어도 위에 보이는 묶음을 남긴다.');
  const above = collectMarkAllReadIds(localPool, { ...localTarget, edge: { ...edgeBelow, side: 'above', older: false } }, localPool[1], folderFeeds, now);
  assert.deepEqual([...above].sort(), ['b1', 'b2'], '위에 보이는 묶음의 모든 형제를 함께 처리한다.');
  const anchored = collectMarkAllReadIds(localPool, { ...localTarget, edge: { ...edgeBelow, visibleArticleIds: ['a2', 'b2'] } }, localPool[1], folderFeeds, now);
  assert.deepEqual([...anchored].sort(), ['b1', 'b2'], '화면이 유지한 순서에서 아래쪽으로 내려온 묶음을 읽음 처리한다.');

  assert.equal(shouldRefreshAfterMarkAllRead(
    { scope: 'folder', folderId: 'folder-x', feedId: null, name: 'X', search: '', savedOnly: false },
    { scope: 'folder', folderId: 'folder-x', feedId: null },
  ), true);
  assert.equal(shouldRefreshAfterMarkAllRead(
    { ...localTarget, edge: edgeBelow },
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
