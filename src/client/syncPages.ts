import { scopedExcludedFeeds } from '../shared/feedExclusions';
import type { ArticleItem, BootstrapResponse } from './api';
import { compileArticleBlocks, readArticleBlocks } from './articleBlocks';
import type { ArticlePage } from './readerCache';

// 차단 규칙이나 피드 제외 규칙을 거친 뒤 실제로 화면에 보일 글이 하나라도 있는지 확인한다.
export function hasVisibleArticles(articles: readonly ArticleItem[], query: URLSearchParams, account = ''): boolean {
  if (!articles.length) return false;
  const scope = query.get('scope');
  const saved = scope === 'saved' || query.get('savedOnly') === 'true';
  const excluded = new Set(scopedExcludedFeeds(scope, saved, query.get('excludedFeedIds')));
  const isBlocked = account ? compileArticleBlocks(readArticleBlocks(account)) : () => false;
  return articles.some((article) => !excluded.has(article.feed_id) && !isBlocked(article));
}

export function matchesPage(query: URLSearchParams, article: ArticleItem, now = Date.now()) {
  if (!article) return false;
  const scope = query.get('scope');
  if (scope === 'folder' && article.folder_id !== query.get('folderId')) return false;
  if (scope === 'feed' && article.feed_id !== query.get('feedId')) return false;
  const saved = scope === 'saved' || query.get('savedOnly') === 'true';
  if (scopedExcludedFeeds(scope, saved, query.get('excludedFeedIds')).includes(article.feed_id)) return false;
  if (saved && !article.is_saved) return false;
  const parsedTime = article.published_at ? Date.parse(article.published_at) : NaN;
  const age = Number.isFinite(parsedTime) ? now - parsedTime : 0;
  if (scope === 'today' && age > 86400_000) return false;
  if (!saved && query.get('unreadOnly') === 'true' && (article.is_read || age > 30 * 86400_000)) return false;
  const search = query.get('search')?.trim().toLocaleLowerCase();
  return !search || [article.title, article.summary, article.feed_title, article.author].some((value) => value?.toLocaleLowerCase().includes(search));
}
export type ArticleOrderKey = Pick<ArticleItem, 'id' | 'published_at'>;
export function compareArticleOrder(a: ArticleOrderKey, b: ArticleOrderKey, sort: 'newest' | 'oldest' = 'newest') {
  const pubA = a?.published_at || '', pubB = b?.published_at || '';
  const idA = a?.id || '', idB = b?.id || '';
  return (sort === 'oldest' ? -1 : 1) * (pubB.localeCompare(pubA) || idB.localeCompare(idA));
}
// 목록에서 빠진 선택 글만 정렬 위치에 넣고 이미 불러온 행들의 순서는 유지한다.
export function insertArticleInOrder(rows: ArticleItem[], article: ArticleItem, sort: 'newest' | 'oldest'): ArticleItem[] {
  const index = rows.findIndex((row) => compareArticleOrder(article, row, sort) < 0);
  if (index < 0) return [...rows, article];
  return [...rows.slice(0, index), article, ...rows.slice(index)];
}
// 같은 목록에서 탭(전체·안 읽음·저장)만 바꿀 때, 이미 받은 글로 새 탭의 목록을 먼저 그린다. 서버 답이 오면 그것으로 바꾼다.
export function filteredPage(query: URLSearchParams, pool: Iterable<ArticleItem>, now = Date.now()): ArticleItem[] {
  const sort = query.get('sort') === 'oldest' ? 'oldest' : 'newest';
  return [...pool].filter((article) => matchesPage(query, article, now)).sort((a, b) => compareArticleOrder(a, b, sort)).slice(0, Math.min(200, Number(query.get('limit') || 80)));
}
// 백그라운드 갱신은 첫 페이지만 바꾸므로, 오래된순에서는 이미 불러온 읽기 범위를 유지하되
// 동기화된 행을 기준으로 삭제·읽음·저장·제외 규칙을 반영한다.
export function mergeOldestWindow(query: URLSearchParams, loaded: ArticleItem[], incoming: ArticleItem[], cache: ReadonlyMap<string, ArticleItem>, complete: boolean, tail: ArticleOrderKey | undefined = loaded.at(-1)): ArticleItem[] {
  const rows = new Map<string, ArticleItem>();
  for (const article of cache.values()) {
    if (article && matchesPage(query, article) && (complete || (tail && compareArticleOrder(article, tail, 'oldest') <= 0))) rows.set(article.id, article);
  }
  for (const article of incoming) if (article?.id) rows.set(article.id, article);
  return [...rows.values()].sort((a, b) => compareArticleOrder(a, b, 'oldest'));
}

/** 앞 목록과 탭(안 읽음·저장 거르기)만 다른 목록인지. */
export function sameListOtherTab(before: string, after: URLSearchParams): boolean {
  const list = (query: URLSearchParams) => { const copy = new URLSearchParams(query); copy.delete('unreadOnly'); copy.delete('savedOnly'); copy.sort(); return copy.toString(); };
  return Boolean(before) && before !== after.toString() && list(new URLSearchParams(before)) === list(after);
}
export function patchPage(page: ArticlePage, key: string, changes: ArticleItem[], removed: Set<string>, changedBodies: Set<string>, bootstrap?: BootstrapResponse, account = ''): ArticlePage {
  const query = new URLSearchParams(key.slice(9));
  const sort = query.get('sort') === 'oldest' ? 'oldest' : 'newest';
  const compare = (a: ArticleOrderKey, b: ArticleOrderKey) => compareArticleOrder(a, b, sort);
  const rows = new Map(page.articles.map((article) => [article.id, article]));
  const last = page.pageTail ?? page.articles.at(-1);
  for (const article of changes) {
    const before = rows.get(article.id);
    if (!before && page.hasMore && last && compare(article, last) > 0) continue;
    // 본문 없이 남은 글에 본문이 함께 오면(X 글) 그 본문을 쓴다.
    rows.set(article.id, before && !changedBodies.has(article.id) && !(before.body_deferred && !article.body_deferred) ? { ...before, ...article,
      content_html: before.content_html, full_content_html: before.full_content_html, ai_summary: before.ai_summary, body_deferred: before.body_deferred,
    } : article);
  }
  const subscriptions = bootstrap ? new Map(bootstrap.subscriptions.map((sub) => [sub.feed_id, sub])) : null;
  const folders = new Map(bootstrap?.folders.map((folder) => [folder.id, folder.name]) ?? []);
  const articles = [...rows.values()].filter((article) => !removed.has(article.id) && (!subscriptions || subscriptions.has(article.feed_id))).map((article) => {
    const sub = subscriptions?.get(article.feed_id);
    return sub ? { ...article, feed_title: sub.title, feed_favicon: sub.favicon_url, feed_html_url: sub.html_url, folder_id: sub.folder_id, folder_name: sub.folder_id ? folders.get(sub.folder_id) ?? null : null } : article;
  }).filter((article) => matchesPage(query, article)).sort(compare);
  const limit = Math.min(200, Number(query.get('limit') || 80));
  const slice = articles.slice(0, limit);
  const hasMore = Boolean(page.hasMore || articles.length > limit);
  // 캐시에서 날짜가 바뀐 행이 끝에 오더라도 서버에서 아직 읽지 않은 범위를 넘기지 않는다.
  const end = slice.at(-1);
  const edge = page.hasMore && last && (!end || compare(last, end) < 0) ? last : end;
  const pageTail = hasMore && edge ? { id: edge.id, published_at: edge.published_at } : undefined;
  return { ...page, articles: slice, hasMore, pageTail, needsRefresh: Boolean(page.needsRefresh || hasMore && !hasVisibleArticles(slice, query, account)), syncEpoch: bootstrap?.cacheEpoch ?? page.syncEpoch };
}
