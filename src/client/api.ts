import { LANG_HEADER, lang, t, locale } from '../shared/i18n';
import type { ReaderSyncCursor } from '../shared/readerSync';
export type LayoutMode = 'magazine' | 'cards' | 'list';
export type ThemeMode = 'dark' | 'light';
/** 사용자가 고른 화면 모드. system이면 기기의 밝은·어두운 모드를 따른다. */
export type ThemePreference = ThemeMode | 'system';
export type ScopeType = 'all' | 'today' | 'saved' | 'folder' | 'feed';

export interface UserPreferences {
  layout: LayoutMode;
  theme: ThemePreference;
  unreadOnly: boolean;
  markReadOnScroll: boolean;
  autoRefreshMinutes: number;
}

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  picture: string | null;
  preferences: UserPreferences;
  /** 운영자 계정인지. 예전 응답에는 없다. */
  owner?: boolean;
}

export interface FolderItem {
  id: string;
  user_id: string;
  name: string;
  color: string;
  sort_order: number;
  created_at: string;
}

export interface SubscriptionItem {
  id: string;
  feed_id: string;
  folder_id: string | null;
  custom_title: string | null;
  xml_url: string;
  html_url: string | null;
  title: string;
  description: string | null;
  favicon_url: string | null;
  last_fetched_at: string | null;
  last_error: string | null;
  unread_count: number;
  total_count: number;
  saved_count: number;
  view_mode?: ArticleViewMode | null;
  /** 피드의 새 글을 받지 않는 동안 값이 있다. 0004가 적용되기 전에는 없다. */
  paused_at?: string | null;
  /** 현재 계정이 만든 RSS 빌더 피드만 수정 메뉴를 연다. */
  builder_id?: string | null;
}

// RSS 리더가 주는 본문 보기: 피드 본문, 원문 페이지에서 뽑은 전체 기사,
// 또는 원문 페이지 그대로.
export type ArticleViewMode = 'feed' | 'reader' | 'web';

export interface ArticleItem {
  id: string;
  /** 화면에서만 쓴다. 같은 X 글을 여러 계정이 재게시해 하나로 묶었을 때 재게시한 계정 이름들. */
  reposters?: string[];
  feed_id: string;
  feed_title: string;
  feed_favicon: string | null;
  feed_html_url: string | null;
  folder_id: string | null;
  folder_name: string | null;
  guid: string;
  title: string;
  url: string;
  author: string | null;
  summary: string | null;
  content_html: string | null;
  full_content_html: string | null;
  ai_summary: string | null;
  thumbnail_url: string | null;
  published_at: string;
  date_source?: 'original' | 'feed' | 'updated' | 'collected';
  is_read: boolean;
  is_saved: boolean;
  body_deferred?: boolean;
  body_load_error?: boolean;
}

export interface CuratedFeedItem {
  id: string;
  title: string;
  xmlUrl: string;
  htmlUrl: string;
  description: string;
  category: string;
  folderSuggest: string;
  language: 'KO' | 'EN';
  tags: string[];
}

export interface BootstrapResponse {
  syncCursor?: ReaderSyncCursor;
  cacheEpoch?: string;
  folders: FolderItem[];
  subscriptions: SubscriptionItem[];
  counts: {
    totalUnread: number;
    totalArticles: number;
    savedCount: number;
    todayCount: number;
    todayTotal: number;
  };
  curatedFeeds: CuratedFeedItem[];
}

export interface FeedPreviewResponse {
  feed: { title: string; xmlUrl: string; htmlUrl: string | null; description: string | null };
  articles: {
    title: string;
    url: string;
    summary: string | null;
    publishedAt: string;
    dateSource?: ArticleItem['date_source'];
  }[];
}

const SESSION_STORAGE_KEY = 'sfeed_session_token';

export function getStoredToken(): string | null {
  return localStorage.getItem(SESSION_STORAGE_KEY);
}

export function setStoredToken(token: string | null): void {
  if (token) {
    localStorage.setItem(SESSION_STORAGE_KEY, token);
  } else {
    localStorage.removeItem(SESSION_STORAGE_KEY);
    localStorage.removeItem('sfeed_verified_profile');
  }
}

export function rememberProfile(user: UserProfile) {
  try { localStorage.setItem('sfeed_verified_profile', JSON.stringify({ token: getStoredToken(), user })); } catch {}
}
export function rememberedProfile(token: string): UserProfile | null {
  try { const saved = JSON.parse(localStorage.getItem('sfeed_verified_profile') || 'null'); return saved?.token === token && saved.user?.id ? saved.user : null; } catch { return null; }
}
// retryAfter는 서버가 Retry-After로 알려 준, 다시 시도해도 되는 때까지 남은 초다.
export class ApiError extends Error { constructor(message: string, readonly status: number, readonly retryAfter?: number) { super(message); } }

export function apiRequest<T>(path: string, options?: RequestInit): Promise<T>;
export function apiRequest(path: string, options: RequestInit, responseType: 'blob'): Promise<Blob>;
export async function apiRequest<T>(
  path: string,
  options: RequestInit = {},
  responseType: 'json' | 'blob' = 'json',
): Promise<T | Blob> {
  const token = getStoredToken();
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  // 서버가 오류·안내 문구와 AI 결과를 화면 언어로 돌려주게 한다.
  if (!headers.has(LANG_HEADER)) headers.set(LANG_HEADER, lang());

  const endpoint = path.split('?')[0];
  const tracked = ['/api/bootstrap', '/api/sync', '/api/feeds/refresh'].includes(endpoint);
  const report = (ok: boolean) => {
    if (!tracked || (ok && endpoint === '/api/feeds/refresh') || typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
    window.dispatchEvent(new CustomEvent('feedex-sync-status', { detail: { token, ok, at: Date.now() } }));
  };
  try {
    const res = await fetch(path, { ...options, headers });
    if (!res.ok) {
      let errorMsg = `HTTP ${res.status}`;
      try { const data = await res.json(); if (data?.error) errorMsg = data.error; } catch { /* 오류 본문이 없으면 상태 코드를 쓴다. */ }
      const retryAfter = Number(res.headers.get('Retry-After'));
      throw new ApiError(errorMsg, res.status, Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined);
    }
    const data = responseType === 'blob' ? await res.blob() : await res.json() as T;
    report(true);
    return data;
  } catch (error) {
    if (!options.signal?.aborted && !(error instanceof Error && error.name === 'AbortError')) report(false);
    throw error;
  }
}

export function formatRelativeTime(isoDate: string): string {
  try {
    const date = new Date(isoDate);
    const diffMs = Date.now() - date.getTime();
    const diffMinutes = Math.floor(diffMs / 60_000);
    if (diffMinutes < 1) return t('방금 전', 'just now');
    if (diffMinutes < 60) return t(`${diffMinutes}분 전`, `${diffMinutes}m ago`);
    const diffHours = Math.floor(diffMinutes / 60);
    if (diffHours < 24) return t(`${diffHours}시간 전`, `${diffHours}h ago`);
    const diffDays = Math.floor(diffHours / 24);
    if (diffDays < 7) return t(`${diffDays}일 전`, `${diffDays}d ago`);
    // 지난해 이전의 글은 연도를 붙여야 한다. 안 그러면 2018년 글이 올해 글로 읽힌다.
    return date.toLocaleDateString(locale(), {
      ...(date.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }),
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return '';
  }
}

export type ArticlePublication = Pick<ArticleItem, 'published_at' | 'date_source'>;

export function formatArticleDate(article: ArticlePublication): string {
  if (article.date_source === 'updated' || article.date_source === 'collected') return t('발행일 미제공', 'No publish date');
  return formatRelativeTime(article.published_at);
}

/** 정기 제목을 비교할 때 상대 시간이 아닌 원문 발행일과 시각을 보여 준다. */
export function formatPublicationDate(article: ArticlePublication): string {
  const date = new Date(article.published_at);
  if (article.date_source === 'updated' || article.date_source === 'collected' || !Number.isFinite(date.getTime())) return t('발행일 미제공', 'No publish date');
  return date.toLocaleString(locale(), { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}
