import { scopedExcludedFeeds } from '../shared/feedExclusions';
import type { ArticleItem, ScopeType } from './api';
import { repostKey } from './repostGroups';

export interface MarkAllReadTarget {
  scope: ScopeType;
  folderId: string | null;
  feedId: string | null;
  name: string;
  // 목록의 검색어와 저장 필터. 목록에 보이는 글만 읽음 처리하기 위해 둔다.
  search: string;
  excludedFeedIds?: string[];
  savedOnly: boolean;
  // Q / W: 열린 글 위나 아래의 글만 처리한다. `older`는 그쪽이 시간상 더 오래된 쪽인지를 뜻한다.
  edge?: { articleId: string; side: 'above' | 'below'; older: boolean };
  // 키보드로 열었으므로 Enter로 확인한다.
  keyboard?: boolean;
}

const DAY_MS = 86_400_000;
const UNREAD_WINDOW_MS = 30 * DAY_MS;

function beforeOrAfter(article: ArticleItem, anchor: ArticleItem, older: boolean): boolean {
  const pub = article.published_at || '';
  const anchorPub = anchor.published_at || '';
  if (pub !== anchorPub) return older ? pub < anchorPub : pub > anchorPub;
  const id = article.id || '';
  const anchorId = anchor.id || '';
  return older ? id < anchorId : id > anchorId;
}

/**
 * 모두 읽음·위/아래 모두 읽음 확정 직후 서버 응답에 맞춰 로컬 캐시·목록에서 즉시 읽음 처리할 글 ID를 찾는다.
 * 서버 `/api/articles/mark-all-read`와 동일한 범위·경계·X 재게시 묶음 규칙을 따른다.
 */
export function collectMarkAllReadIds(
  articles: Iterable<ArticleItem>,
  target: MarkAllReadTarget,
  anchor: ArticleItem | null,
  folderFeedIds: ReadonlySet<string>,
  now = Date.now(),
): Set<string> {
  const cutoff = now - UNREAD_WINDOW_MS;
  const excluded = new Set(scopedExcludedFeeds(target.scope, target.savedOnly, target.excludedFeedIds));
  const search = target.search.trim().toLocaleLowerCase();

  const matchesBase = (article: ArticleItem): boolean => {
    if (!article?.id) return false;
    const published = Date.parse(article.published_at);
    if (!Number.isFinite(published) || published < cutoff) return false;
    if (target.scope === 'folder' && target.folderId && !folderFeedIds.has(article.feed_id)) return false;
    if (target.scope === 'feed' && target.feedId && article.feed_id !== target.feedId) return false;
    if ((target.scope === 'saved' || target.savedOnly) && !article.is_saved) return false;
    if (target.scope === 'today' && now - published > DAY_MS) return false;
    if (excluded.has(article.feed_id)) return false;
    if (search) {
      const matched = [article.title, article.summary, article.author, article.feed_title]
        .some((value) => value?.toLocaleLowerCase().includes(search));
      if (!matched) return false;
    }
    return true;
  };

  const scoped = [...articles].filter(matchesBase);
  if (!target.edge) {
    return new Set(scoped.filter((article) => !article.is_read).map((article) => article.id));
  }
  if (!anchor) return new Set();

  const anchorKey = repostKey(anchor);
  const isAnchorSibling = (article: ArticleItem) =>
    article.id === anchor.id || (anchorKey !== null && repostKey(article) === anchorKey);

  const ids = new Set<string>();
  const matchedRepostKeys = new Set<string>();

  for (const article of scoped) {
    if (isAnchorSibling(article)) continue;
    if (!beforeOrAfter(article, anchor, target.edge.older)) continue;
    if (!article.is_read) ids.add(article.id);
    const key = repostKey(article);
    if (key) matchedRepostKeys.add(key);
  }

  // 경계 범위에 들어온 X 글이 다른 계정의 재게시 글과 묶여 있다면 같은 범위의 안 읽은 형제도 함께 반영한다.
  if (matchedRepostKeys.size > 0) {
    for (const article of scoped) {
      if (article.is_read || isAnchorSibling(article)) continue;
      const key = repostKey(article);
      if (key && matchedRepostKeys.has(key)) ids.add(article.id);
    }
  }

  return ids;
}

/**
 * 모두 읽음 직후 새 글 확인용 조용한 피드 새로고침(`refreshFeeds(true)`)을 이어서 돌릴지 판단한다.
 * 위/아래 일부만 읽었거나 검색/저장/다른 목록을 읽음 처리한 경우에는 목록 흐름을 깨지 않게 건너뛴다.
 */
export function shouldRefreshAfterMarkAllRead(
  target: MarkAllReadTarget,
  active: { scope: ScopeType; folderId: string | null; feedId: string | null },
): boolean {
  if (target.edge || target.search.trim() || target.savedOnly || target.scope === 'saved') return false;
  if (target.scope !== active.scope) return false;
  if (target.scope === 'folder') return target.folderId === active.folderId;
  if (target.scope === 'feed') return target.feedId === active.feedId;
  return true;
}
