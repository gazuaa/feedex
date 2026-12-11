import { isEnglish, t } from './shared/i18n';
import { Filter, RefreshCw, ShieldBan } from 'lucide-react';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  apiRequest,
  ApiError,
  rememberProfile,
  rememberedProfile,
  getStoredToken,
  setStoredToken,
  type ArticleItem,
  type ArticleViewMode,
  type BootstrapResponse,
  type CuratedFeedItem,
  type FolderItem,
  type LayoutMode,
  type ScopeType,
  type SubscriptionItem,
  type ThemeMode,
  type ThemePreference,
  type UserProfile,
} from './client/api';
import { LoginView } from './components/LoginView';
import { Sidebar } from './components/Sidebar';
import { HeaderBar } from './components/HeaderBar';
import { ArticleList } from './components/ArticleList';
import { LoadMoreArticles } from './components/LoadMoreArticles';
import { ArticleDrawer } from './components/ArticleDrawer';
import { ArticleShareMenu } from './components/ArticleShareMenu';
import { XPostPanel, type XPostTarget } from './components/XPostPanel';
import { XProfilePanel, type XProfileTarget } from './components/XProfilePanel';
import { ResizableWorkspace } from './components/ResizableWorkspace';
import { DiscoverModal } from './components/DiscoverModal';
import { OPML_BROWSER_PANEL } from './client/opmlDownload';
import { MarkAllReadDialog } from './components/MarkAllReadDialog';
import { MoveFeedDialog } from './components/MoveFeedDialog';
import { ConfirmDialog } from './components/ConfirmDialog';
import { applyTheme, readStoredTheme, useResolvedTheme } from './client/theme';
import { emptiesUnreadList, useMobileViewport, useScrollChrome } from './client/mobile';
import { useTextSize } from './client/textSize';
import { useMobileNavigation } from './client/navigation';
import { useMobileScrollRecovery } from './client/mobileScrollRecovery';
import { useStatusBarTap } from './client/statusBarTap';
import { mobileOriginalArticle, opensOriginalSeparately, originalArticleUrl } from './client/originalWindow';
import { installPlatform } from './client/pwa';
import { NativeHandoff } from './components/NativeHandoff';
import { inNativeApp, inNativeSignInWindow, nativeBridge } from './client/nativeApp';
import { openInDeepL } from './client/deeplWeb';
import { MobileHeader, MobileDock, type LibraryTab } from './components/MobileChrome';
import { MobileLibrary } from './components/MobileLibrary';
import { ReaderCache, articlePageKey, updateCounts, updateSubscription, type ArticlePage } from './client/readerCache';
import { feedCacheVersion, preloadArticleQueries, ReaderPreloader } from './client/readerPreload';
import { filteredPage, insertArticleInOrder, matchesPage, mergeOldestWindow, sameListOtherTab, type ArticleOrderKey } from './client/syncPages';
import { usePullRefresh } from './client/pullRefresh';
import { keepResumePoint, startedAfterUpdate, startListAtTop, takeResumePoint, watchAppVersion } from './client/appVersion';
import { askLink, copyText, openAsk, tookExternalTrip, type AskService } from './client/share';
import { PullRefreshIndicator } from './components/PullRefreshIndicator';
import { suppressScrollRead, useScrollRead } from './client/scrollRead';
import { readRowsExpired, UnreadSession } from './client/unreadSession';
import { groupReposts, withoutReposters } from './client/repostGroups';
import { collectMarkAllReadIds, shouldRefreshAfterMarkAllRead, type MarkAllReadTarget } from './client/markAllRead';
import { useSyncStatus } from './client/syncStatus';
import { setShareMenuOwner } from './client/shareMenu';
import { useAutoRefresh } from './client/autoRefresh';
import { DEFAULT_AUTO_REFRESH_MINUTES } from './shared/preferences';
import { isXProfileFeed, xProfile } from './shared/xFeed';
import { listenFrameKeys, SHARE_ARTICLE_EVENT } from './client/frameKeys';
import { X_PROFILE_EVENT, type XQuoteHint } from './client/xPostFrame';
import { xFolderIds, parseXPost } from './client/xTimeline';
import { rememberXAvatars } from './client/xAvatars';
import { ReaderSync } from './client/readerSync';
import { DesktopContextMenu, type AppContextAction, type AppContextTarget } from './components/DesktopContextMenu';
import { ArticleResources } from './client/articleResources';
import { maintainDeviceCache } from './client/deviceContent';
import { readDevicePreferences, saveDevicePreferences, readFeedPreference, saveFeedPreference, feedViewPreference } from './client/devicePreferences';
import { useListAnchor } from './client/listAnchor';
import { nativeNotificationBridge } from './client/nativeNotifications';
import { notifyNewArticles, useLocalNotifications } from './client/localNotifications';
import { listenLibraryTabShortcut, shortcutKey } from './client/shortcutKey';
import { compileArticleBlocks, useArticleBlocks, useArticleBlockAccountSync, useArticleBlockRevision, syncArticleBlocks, visibleArticleNeighbors } from './client/articleBlocks';
import { RssBuilderEditor } from './components/RssBuilderEditor';
import { FeedHistoryDialog } from './components/FeedHistoryDialog';
import { RenameFeedDialog } from './components/RenameFeedDialog';
import { useFeedExclusions } from './client/feedExclusions';
import { FeedExclusionsDialog } from './components/FeedExclusionsDialog';
import { ArticleBlockDialog } from './components/ArticleBlockDialog';
import { ErrorBoundary } from './components/ErrorBoundary';

// 워커는 응답 뒤에 30초까지 일한다. 그 뒤에 받은 글을 한 번 더 맞춘다.
const REFRESH_FOLLOW_UP_MS = 31_000;
/** 실패한 동기화를 다시 보내기까지 기다리는 시간. 모두 실패하면 '새로고침 실패'가 남고 다음 동기화를 기다린다. */
const SYNC_RETRY_DELAYS = [2_000, 6_000, 20_000];

/** 차단 규칙 칩. 누르면 차단 규칙을 관리하는 창을 연다. 숫자는 이 목록에서 규칙 때문에 숨겨진 글 수다. */
function BlockedArticlesChip({ blockedCount, onManage }: { blockedCount: number; onManage: () => void }) {
  return (
    <button type="button" className="feedex-filter-chip feedex-block-chip" onClick={onManage} title={t('차단 규칙을 보고 바꿔요', 'View and edit block rules')}>
      {/* 숨긴 글 수는 알림 배지처럼 방패 오른쪽 위에 붙인다. */}
      <span className="feedex-block-icon">
        <ShieldBan size={15} aria-hidden="true" />
        <span className="feedex-block-badge" aria-label={t(`${blockedCount}개 숨김`, `${blockedCount} hidden`)}>{blockedCount > 99 ? '99+' : blockedCount}</span>
      </span>
      <span>{t('차단 규칙', 'Block rules')}</span>
    </button>
  );
}

export const App: React.FC = () => {
  const [user, setUser] = useState<UserProfile | null>(null);
  const { feedIds: excludedFeedIds, save: saveFeedExclusions } = useFeedExclusions(user?.id || '');
  const excludedFeedSet = useMemo(() => new Set(excludedFeedIds), [excludedFeedIds]);
  const [feedExclusionsOpen, setFeedExclusionsOpen] = useState(false);
  const syncStatus = useSyncStatus(user?.id || '');
  const articleBlocks = useArticleBlocks(user?.id || '');
  const articleBlockRevision = useArticleBlockRevision(user?.id || '');
  useArticleBlockAccountSync(user?.id || '');
  const isBlockedArticle = useMemo(() => compileArticleBlocks(articleBlocks), [articleBlocks]);
  const [authChecking, setAuthChecking] = useState(true);
  const authenticatedToken = useRef<string | null>(null);
  const readerCache = useMemo(() => user ? new ReaderCache(user.id) : null, [user?.id]);
  const readerSync = useMemo(() => readerCache ? new ReaderSync(readerCache, apiRequest, (articles) => notifyNewArticles(readerCache.account, articles, undefined, () => readerCache.active)) : null, [readerCache]);
  const localNotifications = useLocalNotifications(readerCache?.account ?? '');
  const notificationArticle = useRef<string | null>(null);
  const publishSyncedPage = useRef<(preserveRange?: boolean, beforeReplace?: () => void) => Promise<void>>(async () => {});
  const warmListsRef = useRef<() => Promise<void>>(async () => {});
  const loggingOut = useRef(false);
  const applySyncedChanges = useRef<(delta: import('./shared/readerSync').ReaderSyncDelta) => void>(() => {});
  const readerPreloader = useMemo(() => readerCache ? new ReaderPreloader(readerCache) : null, [readerCache]);
  const [preloadVersion, setPreloadVersion] = useState<{ cache: ReaderCache; version: string } | null>(null);
  const activeCache = useRef(readerCache);
  activeCache.current = readerCache;
  const articleResources = useMemo(() => readerCache ? new ArticleResources(readerCache.account, () => readerCache.active && activeCache.current === readerCache) : null, [readerCache]);
  const stateWrites = useRef(new Map<string, Promise<unknown>>());
  const confirmedStates = useRef(new Map<string, ArticleItem>());
  const confirmedFeedViews = useRef(new Map<string, ArticleViewMode | null>());
  const importedFeedViews = useMemo(() => new Set<string>(), [readerCache]);
  const bootstrapFlight = useRef<{ cache: ReaderCache; revision: number; promise: Promise<void> } | null>(null);
  const bootstrapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 실패한 동기화를 곧 다시 보내는 타이머와 지금까지 다시 보낸 횟수(fetchBootstrap 참고).
  const syncRetryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syncRetries = useRef(0);
  useEffect(() => () => {
    if (bootstrapTimer.current) clearTimeout(bootstrapTimer.current); bootstrapTimer.current = null;
    if (syncRetryTimer.current) clearTimeout(syncRetryTimer.current); syncRetryTimer.current = null; syncRetries.current = 0;
  }, [readerCache]);

  // 처음 불러오는 데이터
  const [folders, setFolders] = useState<FolderItem[]>([]);
  const [subscriptions, setSubscriptions] = useState<SubscriptionItem[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [counts, setCounts] = useState({
    totalUnread: 0,
    totalArticles: 0,
    savedCount: 0,
    todayCount: 0,
    todayTotal: 0,
  });
  const [curatedFeeds, setCuratedFeeds] = useState<CuratedFeedItem[]>([]);
  const [loadingBootstrap, setLoadingBootstrap] = useState(true);

  // 현재 위치와 필터
  const [activeScope, setActiveScope] = useState<ScopeType>('all');
  const [activeFolderId, setActiveFolderId] = useState<string | null>(null);
  const [activeFeedId, setActiveFeedId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [committedSearch, setCommittedSearch] = useState('');
  const [articleSort, setArticleSort] = useState<'newest' | 'oldest'>('newest');
  useEffect(() => {
    if (!searchQuery) { setCommittedSearch(''); return; }
    const timer = setTimeout(() => setCommittedSearch(searchQuery), 150);
    return () => clearTimeout(timer);
  }, [searchQuery]);
  const commitSearch = useCallback((value?: string) => {
    setCommittedSearch(typeof value === 'string' ? value.trim() : searchQuery.trim());
  }, [searchQuery]);

  // 사용자 설정
  const [layout, setLayout] = useState<LayoutMode>('magazine');
  // themePreference는 고른 모드(낮·밤·시스템), theme은 지금 실제로 그리는 색이다.
  const [themePreference, setThemePreference] = useState<ThemePreference>(readStoredTheme);
  const theme: ThemeMode = useResolvedTheme(themePreference);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [desktopLibraryTab, setDesktopLibraryTab] = useState<LibraryTab>('all');
  const [markReadOnScroll, setMarkReadOnScroll] = useState(false);
  const [autoRefreshMinutes, setAutoRefreshMinutes] = useState(DEFAULT_AUTO_REFRESH_MINUTES);
  // 휴대폰 전용: 폴더나 피드 목록 안의 저장 탭은 그 목록을 유지한다.
  const [savedOnly, setSavedOnly] = useState(false);

  // 글 목록과 리더 상태
  const [articles, setArticles] = useState<ArticleItem[]>([]);
  const [selectedArticleId, setSelectedArticleId] = useState<string | null>(null);
  const [translateArticleId, setTranslateArticleId] = useState<string | null>(null);
  const consumeTranslationRequest = useCallback(() => setTranslateArticleId(null), []);
  const articleCache = useRef(new Map<string, ArticleItem>());
  const [showBlockedArticles, setShowBlockedArticles] = useState(false);
  const [xPostTarget, setXPostTarget] = useState<XPostTarget | null>(null);
  // X 글의 프로필을 누르면 보던 글 자리에 앱이 그린 그 계정 화면을 띄운다(XProfilePanel).
  const [xProfileTarget, setXProfileTarget] = useState<XProfileTarget | null>(null);
  const [renameFeed, setRenameFeed] = useState<{ accountId: string; feed: SubscriptionItem } | null>(null);
  const [historyFeed, setHistoryFeed] = useState<{ accountId: string; feed: SubscriptionItem } | null>(null);
  const [builderEditor, setBuilderEditor] = useState<{ accountId: string; id: string } | null>(null);
  const [blockDialog, setBlockDialog] = useState<{ accountId: string; article: ArticleItem | null } | null>(null);
  const [shareFromList, setShareFromList] = useState<{ accountId: string; article: ArticleItem } | null>(null);
  const filterAllFeeds = activeScope === 'all' && !savedOnly;
  const excludedSubscriptionCount = subscriptions.filter(feed => excludedFeedSet.has(feed.feed_id)).length;
  const includedArticles = useMemo(() => {
    const validArticles = articles.filter(Boolean);
    const base = filterAllFeeds ? validArticles.filter(article => !excludedFeedSet.has(article.feed_id)) : validArticles;
    if (!selectedArticleId || base.some(a => a?.id === selectedArticleId)) return base;
    const current = articleCache.current.get(selectedArticleId);
    if (!current?.id) return base;
    const folderFeeds = activeFolderId ? subscriptions.filter((s) => s.folder_id === activeFolderId).map((s) => s.feed_id) : [];
    const matches = (activeScope === 'all' || (activeScope === 'saved' ? current.is_saved : true))
      && (!activeFeedId || current.feed_id === activeFeedId)
      && (!activeFolderId || folderFeeds.includes(current.feed_id));
    if (matches && (!filterAllFeeds || !excludedFeedSet.has(current.feed_id))) {
      return insertArticleInOrder(base, current, articleSort);
    }
    return base;
  }, [articles, filterAllFeeds, excludedFeedSet, selectedArticleId, activeScope, activeFolderId, activeFeedId, subscriptions, articleSort]);
  const { blocked: blockedArticles, visible: unblockedArticles } = useMemo(() => {
    const blocked: ArticleItem[] = [], visible: ArticleItem[] = [];
    for (const article of includedArticles) (isBlockedArticle(article) ? blocked : visible).push(article);
    return { blocked, visible: blocked.length ? visible : includedArticles };
  }, [includedArticles, isBlockedArticle]);
  const blockedArticleIds = useMemo(() => new Set(blockedArticles.map((article) => article.id)), [blockedArticles]);
  const visibleArticles = showBlockedArticles ? includedArticles : unblockedArticles;
  // 여러 X 계정이 재게시한 같은 글은 목록에서 하나로 묶는다. 읽음·저장은 묶인 글 모두에 함께 적용한다.
  const repostGroups = useMemo(() => groupReposts(visibleArticles), [visibleArticles]);
  const listedArticles = repostGroups.rows;
  const repostSiblings = useRef(repostGroups.siblings); repostSiblings.current = repostGroups.siblings;
  const [loadingArticles, setLoadingArticles] = useState(false);
  const [hasMoreArticles, setHasMoreArticles] = useState(false);
  const hasMoreArticlesRef = useRef(hasMoreArticles); hasMoreArticlesRef.current = hasMoreArticles;
  const articleReset = useRef(0), displayedArticleReset = useRef(0);
  const [loadingMoreArticles, setLoadingMoreArticles] = useState(false);
  // 지금 보이는 목록의 조회 조건. 그사이 보기가 바뀌었으면 늦게 온 이전 페이지는 버린다.
  const articleQueryRef = useRef('');
  const displayedArticleQuery = useRef('');
  const articlePageCursor = useRef<{ query: string; tail: ArticleOrderKey } | null>(null);
  const articleRequestRef = useRef(0);
  const articleListRef = useRef<HTMLElement>(null);
  const pendingScroll = useRef<number | null>(null);
  const blockPreviewArticles = useMemo(() => blockDialog ? [...new Map([...articleCache.current.values(), ...articles].map((article) => [article.id, article])).values()] : [], [articles, blockDialog]);
  const [restoredArticle, setRestoredArticle] = useState<ArticleItem | null>(null);
  const [refreshingFeeds, setRefreshingFeeds] = useState(false);
  const refreshingFeedsRef = useRef(false);
  // 직접 새로고침을 마친 뒤 목록을 맨 위로 올릴지. 자동 새로고침은 다른 기기에서 읽은 글이 빠지거나 새 글이 들어와도 읽던 위치를 지킨다.
  const [refreshScroll, setRefreshScroll] = useState<{ cache: ReaderCache; query: string } | null>(null);
  // 앱을 켤 때, 앱으로 돌아올 때, 새로고침 주기마다 하는 동기화는 새로고침 버튼을 돌려서
  // 목록이 저절로 바뀌는 이유를 보여 준다.
  const [backgroundSyncs, setBackgroundSyncs] = useState(0);
  const showSync = useCallback((task: Promise<unknown>) => {
    setBackgroundSyncs((count) => count + 1);
    return task.finally(() => setBackgroundSyncs((count) => count - 1));
  }, []);

  // 대화상자와 모바일 사이드바
  const [discoverTab, setDiscoverTab] = useState<'curated' | 'opml' | 'x' | 'slap'>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.has('x_callback') ? 'x' : params.get('panel') === OPML_BROWSER_PANEL ? 'opml' : 'curated';
  });
  const [discoverOpen, setDiscoverOpen] = useState(() => discoverTab !== 'curated');
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 1023px)').matches);
  const isMobile = useMobileViewport();
  const platform = installPlatform(navigator.userAgent, navigator.maxTouchPoints);
  const desktopArticleLinks = inNativeApp() || platform === 'desktop' || platform === 'mac-safari';
  useMobileScrollRecovery(articleListRef, isMobile && Boolean(user) && !mobileSidebarOpen && !selectedArticleId, `${user?.id}:${activeScope}:${activeFolderId}:${activeFeedId}:${unreadOnly}:${savedOnly}:${searchQuery}:${articleSort}`);
  const chromeHidden = useScrollChrome(articleListRef, isMobile && Boolean(user) && !mobileSidebarOpen && !selectedArticleId, `${activeScope}:${activeFolderId}:${activeFeedId}:${unreadOnly}:${savedOnly}:${searchQuery}`);
  useStatusBarTap(articleListRef, isMobile && Boolean(user) && !mobileSidebarOpen && !selectedArticleId);
  const [textSize] = useTextSize();
  useEffect(() => { document.documentElement.style.setProperty('--feedex-text-scale', String(textSize)); }, [textSize]);
  useMobileNavigation(isMobile && !authChecking ? user?.id ?? null : null, {
    scope: activeScope, folderId: activeFolderId, feedId: activeFeedId,
    search: searchQuery, unread: unreadOnly, saved: savedOnly, articleId: selectedArticleId, library: mobileSidebarOpen,
  }, (location, scroll) => {
    pendingScroll.current = scroll;
    setTranslateArticleId(null);
    setActiveScope(location.scope);
    setActiveFolderId(location.folderId);
    setActiveFeedId(location.feedId);
    setSearchQuery(location.search);
    setUnreadOnly(location.unread);
    setSavedOnly(location.saved === true);
    setSelectedArticleId(location.articleId);
    setMobileSidebarOpen(location.library);
    setDiscoverOpen(false);
  }, () => articleListRef.current?.scrollTop ?? 0, startListAtTop());
  const closeReader = useCallback(() => {
    setXPostTarget(null); setXProfileTarget(null);
    setSelectedArticleId(null);
    setTranslateArticleId(null);
  }, []);
  const [markReadTarget, setMarkReadTarget] = useState<MarkAllReadTarget | null>(null);
  const [markingAllRead, setMarkingAllRead] = useState(false);
  const markingAllReadRef = useRef(false);
  const [markReadError, setMarkReadError] = useState<string | null>(null);
  const [appUpdate, setAppUpdate] = useState<(() => void) | null>(null);

  // 맥 앱·탭·홈 화면 앱에서 새 배포를 정기적으로 확인하고 자동 반영한다(appVersion.ts).
  // 바꾸기 직전에 지금 보던 목록과 글, 스크롤 위치를 남긴다.
  const resumeSource = useRef({ account: '', scope: activeScope, folderId: activeFolderId, feedId: activeFeedId, search: searchQuery, saved: savedOnly, unread: unreadOnly, sort: articleSort, articleId: selectedArticleId });
  const leavingListForOriginal = useRef(false);
  resumeSource.current = { account: user?.id ?? '', scope: activeScope, folderId: activeFolderId, feedId: activeFeedId, search: searchQuery, saved: savedOnly, unread: unreadOnly, sort: articleSort, articleId: selectedArticleId };
  // 지금 보던 목록과 글, 스크롤 위치를 이 탭에 남긴다. 새 배포로 바꿀 때, 새로고침할 때와 원문을 읽으러 이 창을 떠날 때 쓴다.
  const saveResumePoint = useCallback((original = false) => {
    const source = resumeSource.current; if (!source.account) return;
    if (original) leavingListForOriginal.current = true;
    keepResumePoint({ ...source, at: Date.now(), listScroll: articleListRef.current?.scrollTop ?? 0, readerScroll: document.querySelector('.feedex-reader-content')?.scrollTop ?? 0, ...(original ? { original: true } : {}) });
  }, []);
  // 새로고침이나 탭 이동 시 현재 보고 있는 글과 스크롤 위치를 남겨 즉시 복원한다.
  useEffect(() => {
    const onLeave = () => { if (!leavingListForOriginal.current) saveResumePoint(); };
    window.addEventListener('beforeunload', onLeave);
    window.addEventListener('pagehide', onLeave);
    return () => {
      window.removeEventListener('beforeunload', onLeave);
      window.removeEventListener('pagehide', onLeave);
    };
  }, [saveResumePoint]);
  useEffect(() => watchAppVersion({
    canSwap: () => {
      const focused = document.activeElement;
      const typing = focused instanceof HTMLTextAreaElement || focused instanceof HTMLSelectElement || (focused instanceof HTMLElement && focused.isContentEditable)
        || (focused instanceof HTMLInputElement && /^(?:text|search|url|email|password|number|tel)$/.test(focused.type));
      return !typing && !document.querySelector('dialog[open], [aria-modal="true"], .feedex-desktop-settings[open], .feedex-mobile-settings[open], .feedex-context-menu') && !stateWrites.current.size && !markingAllReadRef.current;
    },
    beforeSwap: () => saveResumePoint(),
    // 읽는 중이라 새 버전 적용을 미루면 화면 아래에 '새 버전 적용' 버튼을 띄운다.
    onAvailable: (apply) => setAppUpdate(() => apply),
  }), [saveResumePoint]);
  // 원문에서 뒤로 왔을 때 브라우저가 떠나기 전 화면을 그대로 되살렸으면 남겨 둔 자리는 쓰지 않는다.
  // 남겨 두면 나중에 새로 고칠 때 엉뚱하게 그 자리로 돌아간다.
  useEffect(() => {
    const shown = (event: PageTransitionEvent) => {
      leavingListForOriginal.current = false;
      if (event.persisted && user?.id) takeResumePoint(user.id);
    };
    window.addEventListener('pageshow', shown);
    return () => window.removeEventListener('pageshow', shown);
  }, [user?.id]);

  // 검색어를 바꾸면 결과는 150ms 뒤에야 받기 시작한다. 그 사이 옛 목록이 맨 위로 올라가 있어도, 결과가 그려질 때
  // 기억해 둔 행이나 스크롤 이벤트가 옛 자리로 되돌릴 수 있어 결과가 아래에서 시작했다(사용자 신고 2026-12-11).
  // 그래서 사용자가 검색어를 바꾸면 그 결과가 처음 그려질 때 한 번 더 맨 위로 보낸다.
  const topOnSearchResults = useRef(false);
  const shownSearchQuery = useRef(searchQuery);
  useLayoutEffect(() => {
    const searchChanged = shownSearchQuery.current !== searchQuery;
    shownSearchQuery.current = searchQuery;
    if (pendingScroll.current === null) {
      suppressScrollRead(articleListRef.current);
      articleListRef.current?.scrollTo({ top: 0 });
      if (searchChanged) topOnSearchResults.current = true;
    }
  }, [activeScope, activeFolderId, activeFeedId, unreadOnly, savedOnly, searchQuery, articleSort]);

  const forgetListAnchor = useListAnchor(articleListRef, visibleArticles, `${activeScope}:${activeFolderId}:${activeFeedId}:${unreadOnly}:${savedOnly}:${committedSearch}:${articleSort}`);
  useEffect(() => { setShowBlockedArticles(false); }, [user?.id, activeScope, activeFolderId, activeFeedId]);
  useEffect(() => { setBlockDialog(null); setBuilderEditor(null); setHistoryFeed(null); setRenameFeed(null); setShareFromList(null); }, [user?.id]);

  useLayoutEffect(() => {
    for (const article of articles) articleCache.current.set(article.id, article);
  }, [articles]);

  useEffect(() => {
    articleCache.current.clear();
    displayedArticleQuery.current = '';
    articlePageCursor.current = null;
    stateWrites.current.clear();
    confirmedStates.current.clear();
    confirmedFeedViews.current.clear();
    setRestoredArticle(null);
    return () => { articleRequestRef.current++; articleQueryRef.current = ''; };
  }, [user?.id]);

  // HTML 루트 클래스를 테마와 맞춘다
  useEffect(() => {
    applyTheme(theme, themePreference);
  }, [theme, themePreference]);

  const openNotificationLink = (account: string) => {
    const params = new URLSearchParams(window.location.search), id = params.get('article_id');
    if (id && params.get('account') === account) { notificationArticle.current = id; setSelectedArticleId(id); setMobileSidebarOpen(false); }
  };
  const applyUser = (profile: UserProfile) => {
    const prefs = readDevicePreferences(profile.id, isMobile ? 'mobile' : 'desktop', profile.preferences);
    saveDevicePreferences(profile.id, prefs, isMobile ? 'mobile' : 'desktop');
    // 공유 메뉴의 기본값은 운영자 계정만 예전대로 둔다(client/shareMenu.ts).
    setShareMenuOwner(Boolean(profile.owner));
    setUser(profile); setLayout(prefs.layout); setThemePreference(prefs.theme); setUnreadOnly(prefs.unreadOnly);
    setDesktopLibraryTab(prefs.unreadOnly ? 'unread' : 'all'); setMarkReadOnScroll(prefs.markReadOnScroll); setAutoRefreshMinutes(prefs.autoRefreshMinutes);
  };
  useEffect(() => {
    if (!user) return;
    applyUser(user);
  }, [user?.id, isMobile]);
  // 새 버전으로 바꾸느라 새로 고쳤거나 원문을 읽고 돌아왔으면 읽던 목록과 글을 되살린다. 휴대폰은 브라우저 기록(MobileNavigation)이
  // 목록과 글을 되살리므로 글 안 위치만 맞춘다.
  const [resumePlace, setResumePlace] = useState<{ articleId: string | null; list: number; reader: number } | null>(null);
  const resumeChecked = useRef(false);
  useEffect(() => {
    if (!user || authChecking || resumeChecked.current) return;
    resumeChecked.current = true;
    const point = takeResumePoint(user.id); if (!point) return;
    if (point.sort) setArticleSort(point.sort);
    if (!isMobile) {
      setActiveScope(point.scope); setActiveFolderId(point.folderId); setActiveFeedId(point.feedId);
      setSearchQuery(point.search); setSavedOnly(point.saved);
      if (typeof point.unread === 'boolean') {
        setUnreadOnly(point.unread);
        setDesktopLibraryTab(point.saved ? 'saved' : point.unread ? 'unread' : 'all');
      }
      setSelectedArticleId(point.articleId);
    } else if (point.articleId) {
      setSelectedArticleId(point.articleId);
      setMobileSidebarOpen(false);
    }
    // 새 버전으로 바꾸느라 새로 고쳤으면 글 목록은 맨 위에서 시작한다.
    setResumePlace({ articleId: point.articleId, list: startedAfterUpdate() || (isMobile && !point.original) ? 0 : point.listScroll, reader: point.articleId ? point.readerScroll : 0 });
  }, [user?.id, authChecking]);
  // 목록과 본문은 따로 받아 차례로 그려진다. 그 위치까지 내려갈 수 있을 만큼 길어지면 맞추고,
  // 5초가 지나면 그만둔다.
  useEffect(() => {
    if (!resumePlace || (resumePlace.articleId && resumePlace.articleId !== selectedArticleId)) return;
    const want: { list: number | null; reader: number | null } = { list: resumePlace.list, reader: resumePlace.reader }; let tries = 0;
    const reach = (element: HTMLElement | null | undefined, top: number) => {
      if (!top) { suppressScrollRead(element); element?.scrollTo({ top: 0 }); return true; }
      if (!element || element.scrollHeight - element.clientHeight < top) return false;
      suppressScrollRead(element);
      element.scrollTo({ top }); return true;
    };
    const timer = setInterval(() => {
      if (want.list !== null && reach(articleListRef.current, want.list)) want.list = null;
      if (want.reader !== null && reach(document.querySelector<HTMLElement>('.feedex-reader-content'), want.reader)) want.reader = null;
      if ((want.list === null && want.reader === null) || ++tries >= 50) { clearInterval(timer); setResumePlace(null); }
    }, 100);
    return () => clearInterval(timer);
  }, [resumePlace, selectedArticleId]);
  useEffect(() => {
    if (!readerCache) return;
    const account = readerCache.account;
    const cleanup = () => void maintainDeviceCache(account);
    cleanup(); const timer = setInterval(cleanup, 3600_000);
    const clear = (event: Event) => { if ((event as CustomEvent).detail === account) readerCache.invalidate(); };
    window.addEventListener('sfeed-cache-cleared', clear);
    return () => { clearInterval(timer); window.removeEventListener('sfeed-cache-cleared', clear); };
  }, [readerCache]);
  // 처음 띄울 때 OAuth 콜백 토큰이나 저장된 토큰을 확인한다
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const callbackToken = params.get('session_token');
    if (callbackToken) {
      setStoredToken(callbackToken);
      window.history.replaceState({}, document.title, window.location.pathname);
    }

    const token = getStoredToken();
    if (!token) {
      setAuthChecking(false);
      return;
    }

    const remembered = rememberedProfile(token);
    if (remembered) { authenticatedToken.current = token; applyUser(remembered); setAuthChecking(false); }
    apiRequest<{ user: UserProfile }>('/api/user/me', { signal: AbortSignal.timeout(8000) })
      .then((res) => {
        if (getStoredToken() !== token) return;
        authenticatedToken.current = token;
        openNotificationLink(res.user.id);
        rememberProfile(res.user); applyUser(res.user);
      })
      .catch((error) => {
        if (getStoredToken() !== token) return;
        if (error instanceof ApiError && error.status === 401) { setStoredToken(null); activeCache.current?.close(); setUser(null); }
        else { const profile = rememberedProfile(token); if (profile) { authenticatedToken.current = token; applyUser(profile); } }
      })
      .finally(() => {
        setAuthChecking(false);
      });
  }, []);

  const fetchBootstrap = useCallback((options: { fresh?: boolean; publish?: boolean } = {}): Promise<void> => {
    const cache = readerCache;
    if (!cache?.active || !readerSync || activeCache.current !== cache) return Promise.resolve();
    const { fresh = false, publish = true } = options;
    const existing = bootstrapFlight.current?.cache === cache ? bootstrapFlight.current.promise : null;
    if (existing && !fresh) return existing;
    const token = getStoredToken();
    const current = () => activeCache.current === cache && cache.active && getStoredToken() === token && token === authenticatedToken.current;
    const apply = (data: BootstrapResponse) => {
      setFolders(data.folders); setSubscriptions(data.subscriptions); setCounts(data.counts); setCuratedFeeds(data.curatedFeeds); setLoadingBootstrap(false);
      const subscribed = new Set(data.subscriptions.map((sub) => sub.feed_id));
      setSelectedArticleId((id) => id && articleCache.current.has(id) && !subscribed.has(articleCache.current.get(id)!.feed_id) ? null : id);
      const metadata = new Map(data.subscriptions.map(sub => [sub.feed_id, sub]));
      for (const [id, article] of articleCache.current) {
        const sub = metadata.get(article.feed_id);
        if (!sub) articleCache.current.delete(id);
        else if (article.feed_title !== sub.title) articleCache.current.set(id, { ...article, feed_title: sub.title });
      }
      const version = feedCacheVersion(data);
      setPreloadVersion((prev) => prev?.cache === cache && prev.version === version ? prev : { cache, version });
    };
    const run = async () => {
      if (fresh && existing) await existing;
      if (!current()) return;
      const cached = await cache.get<BootstrapResponse>('bootstrap');
      if (cached && current()) apply(cached);
      const result = await readerSync.check(current, () => Promise.allSettled([...stateWrites.current.values()]));
      if (!current()) return;
      if (result.reset) articleReset.current++;
      if (result.bootstrap) apply(result.bootstrap);
      if (result.delta && result.changed) applySyncedChanges.current(result.delta);
      if (publish && result.changed && document.visibilityState === 'visible') void publishSyncedPage.current(true);
    };
    const promise = run().then(() => { syncRetries.current = 0; }, () => {
      // 앱이 다시 화면에 나온 직후처럼 네트워크가 아직 붙지 않아 실패한 동기화는 곧 다시 보낸다.
      // 다시 보내지 않으면 '새로고침 실패'가 다음 정기 동기화(최대 수십 분 뒤)까지 남는다.
      if (!current() || document.visibilityState !== 'visible' || syncRetryTimer.current || syncRetries.current >= SYNC_RETRY_DELAYS.length) return;
      const delay = SYNC_RETRY_DELAYS[syncRetries.current++];
      syncRetryTimer.current = setTimeout(() => { syncRetryTimer.current = null; if (current()) void fetchBootstrap(); }, delay);
    }).finally(() => {
      if (current()) setLoadingBootstrap(false);
      if (bootstrapFlight.current?.promise === promise) bootstrapFlight.current = null;
    });
    bootstrapFlight.current = { cache, revision: cache.revision, promise };
    return promise;
  }, [readerCache, readerSync]);

  useEffect(() => {
    if (!readerCache || !articleBlockRevision) return;
    const needsCounts = () => readerCache.active
      && readerCache.peek<BootstrapResponse>('bootstrap')?.syncCursor?.blockRevision !== articleBlockRevision;
    if (!needsCounts()) return;
    // 다른 기기에서 규칙을 바꾸거나 이 기기에서 저장했으면 개수도 바로 다시 받는다.
    void Promise.resolve(bootstrapFlight.current?.promise).then(() => {
      if (needsCounts()) void fetchBootstrap();
    });
  }, [articleBlockRevision, readerCache, fetchBootstrap]);

  const scheduleBootstrap = useCallback(() => {
    if (bootstrapTimer.current) return;
    bootstrapTimer.current = setTimeout(() => { bootstrapTimer.current = null; void fetchBootstrap(); }, 10_000);
  }, [fetchBootstrap]);

  // 백그라운드 동기화는 보이는 목록과 다음에 누를 목록이 준비되면 끝난다.
  // 그래서 새로고침 버튼이 멈추면 불러오기가 끝났다는 뜻이다.
  const syncInBackground = useCallback(() => showSync(syncArticleBlocks(readerCache?.account || '').catch(() => {}).then(() => fetchBootstrap()).then(() => publishSyncedPage.current(true)).then(() => warmListsRef.current())), [showSync, fetchBootstrap, readerCache]);

  // 앱으로 돌아올 때 다른 기기의 변경을 반영한다. 다만 글을 누를 때마다 비싼
  // 전체 보관함 개수 조회를 돌리지는 않는다.
  const hiddenAt = useRef<number | null>(null);
  const afterAway = useRef<(away: number) => void>(() => {});
  useEffect(() => {
    if (!readerCache) return;
    const visible = () => {
      if (document.visibilityState !== 'visible') { hiddenAt.current ??= Date.now(); return; }
      if (hiddenAt.current !== null) afterAway.current(Date.now() - hiddenAt.current);
      hiddenAt.current = null;
      void syncInBackground();
    };
    const sessionChanged = (event: StorageEvent) => {
      if (event.key === 'sfeed_session_token' && event.newValue !== event.oldValue) {
        void readerCache.close().finally(() => window.location.reload());
      }
    };
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('online', visible);
    window.addEventListener('storage', sessionChanged);
    return () => { document.removeEventListener('visibilitychange', visible); window.removeEventListener('online', visible); window.removeEventListener('storage', sessionChanged); };
  }, [readerCache, syncInBackground]);

  const buildArticleQuery = useCallback(() => {
    const qs = new URLSearchParams({
      scope: activeScope,
      unreadOnly: String(unreadOnly),
    });
    if (filterAllFeeds && excludedFeedIds.length) qs.set('excludedFeedIds', JSON.stringify(excludedFeedIds));
    if (articleSort === 'oldest') qs.set('sort', 'oldest');
    if (activeScope === 'folder' && activeFolderId) {
      qs.set('folderId', activeFolderId);
    }
    if (activeScope === 'feed' && activeFeedId) {
      qs.set('feedId', activeFeedId);
    }
    if (savedOnly && activeScope !== 'saved') {
      qs.set('savedOnly', 'true');
    }
    if (committedSearch.trim()) {
      qs.set('search', committedSearch.trim());
    }
    return qs;
  }, [activeScope, activeFolderId, activeFeedId, unreadOnly, savedOnly, committedSearch, articleSort, filterAllFeeds, excludedFeedIds]);

  const retainReadRows = unreadOnly && !savedOnly && activeScope !== 'saved';
  const unreadSessions = useMemo(() => new Map<string, UnreadSession>(), [readerCache, isMobile]);
  const unreadSession = useMemo(() => {
    if (!retainReadRows) return new UnreadSession();
    const key = articlePageKey(buildArticleQuery());
    let session = unreadSessions.get(key);
    if (!session) { session = new UnreadSession(); unreadSessions.set(key, session); }
    if (unreadSessions.size > 12) unreadSessions.delete(unreadSessions.keys().next().value!);
    return session;
  }, [unreadSessions, buildArticleQuery, retainReadRows]);
  applySyncedChanges.current = (delta) => {
    const bodies = new Set(delta.articleChangedIds), query = buildArticleQuery();
    for (const incoming of delta.articles) {
      const previous = articleCache.current.get(incoming.id);
      const article = previous && !bodies.has(incoming.id) && !(previous.body_deferred && !incoming.body_deferred) ? { ...incoming, content_html: previous.content_html, full_content_html: previous.full_content_html, ai_summary: previous.ai_summary, body_deferred: previous.body_deferred } : incoming;
      if (previous || matchesPage(query, article)) articleCache.current.set(article.id, article);
      if (previous) { setRestoredArticle((item) => item?.id === article.id ? article : item); }
      unreadSessions.forEach((session) => session.synced(article));
    }
    for (const id of delta.removedIds) { articleCache.current.delete(id); unreadSessions.forEach((session) => session.remove(id)); setSelectedArticleId((selected) => selected === id ? null : selected); }
  };
  useLayoutEffect(() => {
    if (isMobile && mobileSidebarOpen) {
      unreadSessions.forEach((session) => session.clear());
      if (retainReadRows) setArticles((prev) => prev.filter((article) => !article.is_read || article.id === selectedArticleId));
    }
  }, [isMobile, mobileSidebarOpen, unreadSessions, unreadSession, retainReadRows, selectedArticleId]);
  // 최신순에서 화면을 잠갔다가 돌아오면 읽은 행을 빼고 맨 위부터 보여 준다. 글을 보던 중이면 돌아갈 목록 위치가
  // 달라지므로 그대로 두고, 읽은 행이 없으면 훑어보던 자리일 수 있으니 옮기지 않는다.
  // 원문을 따로 열어 읽으러 간 동안. 돌아왔을 때 오래 떠난 것으로 보고 방금 읽은 행을 빼지 않는다.
  const readingOriginal = useRef(false);
  afterAway.current = (away) => {
    // 원문이나 Grok 같은 다른 앱에 다녀온 길이면 읽은 행을 그대로 둔다.
    const trip = tookExternalTrip();
    if (readingOriginal.current || trip) { readingOriginal.current = false; return; }
    const list = articleListRef.current;
    if (inNativeApp() || articleSort === 'oldest' || !retainReadRows || selectedArticleId || !readRowsExpired(away, list?.scrollTop ?? 0)) return;
    unreadSessions.forEach((session) => session.dropRead());
    if (!articles.some((article) => article.is_read)) return;
    forgetListAnchor();
    list?.scrollTo({ top: 0 });
    suppressScrollRead(list);
    setArticles((rows) => rows.filter((article) => !article.is_read || article.id === selectedArticleId));
  };

  const fetchArticles = useCallback(async (preserveRange = false, beforeReplace?: () => void): Promise<void> => {
    const cache = readerCache;
    if (!cache?.active || !readerSync || activeCache.current !== cache) return;
    if (!cache.epoch) {
      const stored = await cache.get<BootstrapResponse>('bootstrap');
      if (!stored?.cacheEpoch) await fetchBootstrap();
    }
    if (!cache.active || activeCache.current !== cache) return;
    // 새로고침처럼 오래 걸리는 작업이 끝난 뒤에 부르면, 그사이 옮긴 목록을 옛 목록이 덮어쓴다.
    if (publishSyncedPage.current !== fetchArticles) return publishSyncedPage.current(preserveRange, beforeReplace);
    const request = ++articleRequestRef.current;
    const token = getStoredToken();
    const current = () => request === articleRequestRef.current && activeCache.current === cache && getStoredToken() === token && token === authenticatedToken.current;
    const qs = buildArticleQuery();
    articleQueryRef.current = qs.toString();
    const ready = readerSync.ready(qs);
    const isSearching = Boolean(qs.get('search')?.trim());
    // 같은 목록에서 탭만 바꿨으면 이미 받은 글로 새 탭을 먼저 그린다. 검색 중에는 이전 캐시 초안을 그리지 않는다.
    const draft = !isSearching && !ready && sameListOtherTab(displayedArticleQuery.current, qs) ? filteredPage(qs, articleCache.current.values()) : [];
    if (draft.length) {
      displayedArticleQuery.current = qs.toString();
      setArticles(retainReadRows ? unreadSession.merge(draft, articleSort) : draft);
      setHasMoreArticles(false);
    }
    setLoadingArticles(!ready && displayedArticleQuery.current !== qs.toString());
    try {
      const res = ready ?? await readerSync.page(qs, current, () => Promise.allSettled([...stateWrites.current.values()]));
      if (res && current()) {
        const query = qs.toString();
        const sameDisplayed = preserveRange && displayedArticleQuery.current === query && displayedArticleReset.current === articleReset.current;
        const keepRange = sameDisplayed && articleSort === 'oldest' && activeScope === 'all';
        const cursor = articlePageCursor.current, tail = res.pageTail ?? res.articles.at(-1);
        beforeReplace?.();
        // 목록에서 읽은 행을 남기거나 날짜를 고쳐도, 다음 페이지는 실제로 받은 페이지 끝에서 이어 받는다.
        if (!sameDisplayed || cursor?.query !== query) {
          articlePageCursor.current = tail ? { query, tail } : null;
        }
        displayedArticleQuery.current = query;
        displayedArticleReset.current = articleReset.current;
        const complete = !hasMoreArticlesRef.current;
        let keptTail = false;
        setArticles(previous => {
          const seen = new Set(res.articles.map(article => article.id));
          keptTail = sameDisplayed && !keepRange && previous.length > res.articles.length;
          const base = keepRange ? mergeOldestWindow(qs, previous, res.articles, articleCache.current, complete, cursor?.tail)
            : keptTail
              ? [...res.articles, ...previous.filter(article => !seen.has(article.id)).map(article => articleCache.current.get(article.id) ?? article).filter(article => matchesPage(qs, article))]
              : res.articles;
          return retainReadRows && !isSearching ? unreadSession.merge(base, articleSort) : base;
        });
        setHasMoreArticles(previous => Boolean(res.hasMore) && (!(keepRange || keptTail) || previous));
      }
    } catch { /* 오프라인이어도 캐시된 화면은 그대로 쓸 수 있다 */ }
    finally { if (current()) setLoadingArticles(false); }
  }, [readerCache, readerSync, buildArticleQuery, retainReadRows, unreadSession, fetchBootstrap, articleSort, activeScope]);
  publishSyncedPage.current = fetchArticles;

  // 보관함 탭과 모든 폴더의 첫 화면을 하나씩 차례로 받는다.
  const warmLists = useCallback((alive: () => boolean = () => true) => {
    const cache = readerCache;
    if (!cache || !readerPreloader || preloadVersion?.cache !== cache) return Promise.resolve();
    const queries = preloadArticleQueries(buildArticleQuery(), folders.map((folder) => folder.id), excludedFeedIds);
    const token = authenticatedToken.current;
    const current = () => alive() && document.visibilityState === 'visible' && activeCache.current === cache && getStoredToken() === token && token === authenticatedToken.current;
    if (!queries.length || !current()) return Promise.resolve();
    return readerPreloader.run(queries, preloadVersion.version, async (query) => {
      await Promise.allSettled([...stateWrites.current.values()]);
      if (!current() || !cache.active) throw new Error('Session changed');
      return apiRequest<ArticlePage>(`/api/articles?${query}`);
    }, current);
  }, [readerCache, readerPreloader, preloadVersion, buildArticleQuery, folders, excludedFeedIds]);
  warmListsRef.current = warmLists;

  useEffect(() => {
    if (loadingBootstrap || loadingArticles || refreshingFeeds) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const start = () => {
      clearTimeout(timer);
      if (document.visibilityState === 'visible') timer = setTimeout(() => void warmLists(() => !cancelled), 350);
    };
    start();
    document.addEventListener('visibilitychange', start);
    return () => { cancelled = true; clearTimeout(timer); document.removeEventListener('visibilitychange', start); };
  }, [warmLists, loadingBootstrap, loadingArticles, refreshingFeeds]);

  // 되돌릴 위치를 아직 못 맞춘 사이에(목록을 받는 중 등) 사용자가 목록을 만지면 그 손길을 따른다.
  // 늦게 옛 자리로 돌려보내면 넘기던 관성이 끊기고 화면이 튄다.
  const listMounted = Boolean(user) && !authChecking;
  useEffect(() => {
    const list = articleListRef.current;
    if (!listMounted || !list) return;
    const drop = () => { pendingScroll.current = null; topOnSearchResults.current = false; };
    list.addEventListener('touchstart', drop, { passive: true });
    list.addEventListener('wheel', drop, { passive: true });
    return () => { list.removeEventListener('touchstart', drop); list.removeEventListener('wheel', drop); };
  }, [listMounted]);

  useLayoutEffect(() => {
    if (pendingScroll.current === null || loadingArticles || mobileSidebarOpen || (selectedArticleId && pendingScroll.current !== 0) || articleQueryRef.current !== buildArticleQuery().toString()) return;
    const list = articleListRef.current;
    // 이미 그 자리면 쓰지 않는다. iOS는 관성 스크롤 중에 위치를 쓰면 그 자리에서 멈춘다.
    if (list && Math.abs(list.scrollTop - pendingScroll.current) >= 1) suppressScrollRead(list);
    if (list && Math.abs(list.scrollTop - pendingScroll.current) >= 1) list.scrollTo({ top: pendingScroll.current });
    pendingScroll.current = null;
  }, [articles, loadingArticles, mobileSidebarOpen, selectedArticleId, buildArticleQuery]);

  // 검색 결과가 처음 그려지는 순간(위 topOnSearchResults 참고). 검색어가 아직 확정되지 않았거나 결과를 받는 중이면 기다린다.
  useLayoutEffect(() => {
    if (!topOnSearchResults.current || loadingArticles || pendingScroll.current !== null) return;
    if (committedSearch.trim() !== searchQuery.trim() || displayedArticleQuery.current !== buildArticleQuery().toString()) return;
    topOnSearchResults.current = false;
    const list = articleListRef.current;
    forgetListAnchor();
    if (list && list.scrollTop >= 1) { suppressScrollRead(list); list.scrollTo({ top: 0 }); }
  }, [visibleArticles, loadingArticles, committedSearch, searchQuery, buildArticleQuery, forgetListAnchor]);

  useLayoutEffect(() => {
    if (!refreshScroll || loadingArticles) return;
    setRefreshScroll(null);
    if (!isMobile || mobileSidebarOpen || selectedArticleId || readerCache !== refreshScroll.cache || !readerCache.active
      || refreshScroll.query !== displayedArticleQuery.current || refreshScroll.query !== buildArticleQuery().toString()) return;
    suppressScrollRead(articleListRef.current);
    pendingScroll.current = null;
    forgetListAnchor();
    articleListRef.current?.scrollTo({ top: 0 });
  }, [refreshScroll, loadingArticles, isMobile, mobileSidebarOpen, selectedArticleId, readerCache, buildArticleQuery, forgetListAnchor]);

  const selectedBody = selectedArticleId ? articleCache.current.get(selectedArticleId) : undefined;
  useEffect(() => {
    const known = selectedArticleId ? articleCache.current.get(selectedArticleId) : undefined;
    if (!user || !readerCache || !articleResources || !selectedArticleId || known?.body_load_error) return;
    let active = true;
    const cache = readerCache;
    const load = async () => {
      if (known) {
        const local = await articleResources.hydrate(known);
        if (!local.body_deferred) return local;
      }
      const result = await cache.request(`body:${selectedArticleId}`, () => apiRequest<ArticlePage>(`/api/articles?articleId=${encodeURIComponent(selectedArticleId)}`));
      return result.articles[0];
    };
    void load().then((body) => {
      if (!active || !cache.active || activeCache.current !== cache) return;
      if (!body) { setSelectedArticleId(null); return; }
      const latest = articleCache.current.get(selectedArticleId);
      const article = { ...body, full_content_html: body.full_content_html || latest?.full_content_html || null, is_read: latest?.is_read ?? body.is_read, is_saved: latest?.is_saved ?? body.is_saved, body_deferred: false, body_load_error: false };
      cache.updateFields(article.id, article);
      unreadSessions.forEach((session) => session.patch(article.id, article));
      articleCache.current.set(article.id, article); setRestoredArticle(article);
      setArticles((rows) => rows.map((row) => row.id === article.id ? article : row));
    }).catch(() => {
      if (!active || !cache.active || !known) return;
      const article = { ...known, body_load_error: true };
      articleCache.current.set(article.id, article); setRestoredArticle(article);
      setArticles((rows) => rows.map((row) => row.id === article.id ? article : row));
    });
    return () => { active = false; };
  }, [user?.id, selectedArticleId, selectedBody?.body_deferred, selectedBody?.body_load_error, readerCache, articleResources, unreadSessions]);

  const preloadModes = useMemo(() => new Map(subscriptions.map((sub) => [sub.feed_id, user ? feedViewPreference(user.id, sub.feed_id, sub.view_mode) : 'feed'])), [subscriptions, user?.id, isMobile]);
  const preloadModesRef = useRef(preloadModes); preloadModesRef.current = preloadModes;
  const handlePrepareArticle = useCallback((article: ArticleItem, nearby: () => boolean) => {
    if (!articleResources || selectedArticleId || mobileSidebarOpen || (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) return;
    void articleResources.preload([article], () => document.visibilityState === 'visible' && nearby(), (row) => preloadModesRef.current.get(row.feed_id) || 'feed');
  }, [articleResources, selectedArticleId, mobileSidebarOpen]);
  const preloadStart = selectedArticleId ? visibleArticles.findIndex((article) => article.id === selectedArticleId) + 1 : 0;
  const preloadRows = selectedArticleId ? visibleArticles.slice(preloadStart, preloadStart + 2) : visibleArticles.slice(0, 5);
  const preloadArticleIds = preloadRows.map((article) => `${article.id}:${preloadModes.get(article.feed_id)}`).join(':');
  useEffect(() => {
    if (!articleResources || loadingArticles || loadingBootstrap || refreshingFeeds || mobileSidebarOpen) return;
    if ((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) return;
    let active = true;
    const current = () => active && document.visibilityState === 'visible';
    // 썸네일·상태 쓰기는 준비된 본문을 무효로 만들지 않는다. 취소 범위는 계정,
    // 목록·보기 선택, 캐시 세대가 정한다.
    const start = () => { if (current()) void articleResources.preload(preloadRows, current, (article) => preloadModes.get(article.feed_id) || 'feed'); };
    const timer = setTimeout(start, selectedArticleId ? 200 : 500);
    document.addEventListener('visibilitychange', start);
    return () => { active = false; clearTimeout(timer); document.removeEventListener('visibilitychange', start); };
  }, [articleResources, preloadArticleIds, loadingArticles, loadingBootstrap, refreshingFeeds, mobileSidebarOpen, selectedArticleId]);

  const loadMoreArticles = useCallback(async () => {
    const cursor = articlePageCursor.current;
    if (!user || !readerCache?.active || cursor?.query !== articleQueryRef.current || !hasMoreArticles || loadingMoreArticles) return;
    setLoadingMoreArticles(true);
    const { query, tail } = cursor;
    try {
      const qs = new URLSearchParams(query);
      qs.set('before', tail.published_at);
      qs.set('beforeId', tail.id);
      const res = await apiRequest<{ articles: ArticleItem[]; hasMore?: boolean }>(
        `/api/articles?${qs.toString()}`
      );
      if (articleQueryRef.current !== query || articlePageCursor.current !== cursor || !readerCache.active || activeCache.current !== readerCache) return;
      const nextTail = res.articles.at(-1);
      if (nextTail) articlePageCursor.current = { query, tail: nextTail };
      setArticles((prev) => {
        const seen = new Set(prev.map((a) => a.id));
        const next = [...prev, ...res.articles.filter((a) => !seen.has(a.id))];
        return retainReadRows ? unreadSession.merge(next, articleSort) : next;
      });
      setHasMoreArticles(Boolean(res.hasMore));
    } catch {
      // 무시한다. 버튼은 다시 시도할 수 있게 남아 있다
    } finally {
      setLoadingMoreArticles(false);
    }
  }, [user, readerCache, hasMoreArticles, loadingMoreArticles, retainReadRows, unreadSession, articleSort]);

  // 첫 페이지의 글이 모두 차단·제외 규칙에 걸려 보이는 글이 없을 때는 뒤의 글을 자동으로 이어 받는다.
  // 모든 글이 차단된 피드에서 끝없이 요청하지 않도록 연속 자동 호출은 3번까지만 한다.
  const autoMoreCount = useRef(0);
  useEffect(() => {
    autoMoreCount.current = 0;
  }, [user?.id, activeScope, activeFolderId, activeFeedId, unreadOnly, savedOnly, committedSearch, articleSort]);
  useEffect(() => {
    if (visibleArticles.length > 0) {
      autoMoreCount.current = 0;
      return;
    }
    if (!user || showBlockedArticles || !articles.length || !hasMoreArticles || loadingArticles || loadingBootstrap || loadingMoreArticles || autoMoreCount.current >= 3) return;
    autoMoreCount.current += 1;
    void loadMoreArticles();
  }, [user, showBlockedArticles, visibleArticles.length, articles.length, hasMoreArticles, loadingArticles, loadingBootstrap, loadingMoreArticles, loadMoreArticles]);

  useEffect(() => {
    if (user) {
      void syncInBackground();
    }
  }, [user, syncInBackground]);

  // 받아 둔 목록은 그리기 전에 바꾼다. 앞 목록이 새 제목 아래에 한 프레임 비치지 않게 한다.
  useLayoutEffect(() => {
    if (user) {
      fetchArticles();
    }
  }, [user, fetchArticles]);

  const savePreferences = async (next: Partial<{
    layout: LayoutMode;
    theme: ThemePreference;
    unreadOnly: boolean;
    markReadOnScroll: boolean;
    autoRefreshMinutes: number;
  }>) => {
    if (user) saveDevicePreferences(user.id, next, isMobile ? 'mobile' : 'desktop');
  };

  const handleChangeLayout = (nextLayout: LayoutMode) => {
    setLayout(nextLayout);
    savePreferences({ layout: nextLayout });
  };

  const handleChangeTheme = (nextTheme: ThemePreference) => {
    setThemePreference(nextTheme);
    savePreferences({ theme: nextTheme });
  };

  const handleChangeMarkReadOnScroll = (enabled: boolean) => {
    setMarkReadOnScroll(enabled);
    void savePreferences({ markReadOnScroll: enabled });
  };
  const handleChangeAutoRefreshMinutes = (minutes: number) => {
    setAutoRefreshMinutes(minutes);
    void savePreferences({ autoRefreshMinutes: minutes });
  };
  useAutoRefresh(Boolean(user), autoRefreshMinutes, async () => {
    if (refreshingFeedsRef.current || !readerCache?.active) return;
    // 다른 기기에서 글을 읽는 동안에도 이 화면의 목록은 읽던 자리에 둔다.
    await syncInBackground();
  }, localNotifications);

  const handleSelectScope = (
    scope: ScopeType,
    folderId: string | null = null,
    feedId: string | null = null,
    keepSelection = false
  ) => {
    // 목록을 고르면 같은 목록이라도 맨 위부터 보여 준다. 그사이 읽은 글이 빠져 예전 위치는 다른 글을 가리킨다.
    suppressScrollRead(articleListRef.current);
    pendingScroll.current = null;
    forgetListAnchor();
    articleListRef.current?.scrollTo({ top: 0 });
    setActiveScope(scope);
    setActiveFolderId(folderId);
    setActiveFeedId(feedId);
    if (!keepSelection) setSelectedArticleId(null);
  };

  const handleSelectLibraryTab = (tab: 'all' | 'unread' | 'saved', keepSelection = false) => {
    const unread = tab === 'unread';
    setUnreadOnly(unread);
    savePreferences({ unreadOnly: unread });
    handleSelectScope(tab === 'saved' ? 'saved' : 'all', null, null, keepSelection);
  };
  const handleSelectDesktopScope = (scope: ScopeType, folderId: string | null = null, feedId: string | null = null, tab: LibraryTab = desktopLibraryTab, keepSelection = false) => {
    unreadSessions.forEach((session) => session.clear());
    if (retainReadRows) setArticles((rows) => rows.filter((article) => !article.is_read || article.id === selectedArticleId));
    const unread = tab === 'unread';
    setUnreadOnly(unread); setSavedOnly(tab === 'saved' && (scope === 'folder' || scope === 'feed'));
    if (unread !== unreadOnly) void savePreferences({ unreadOnly: unread });
    // 검색어는 지우기 전까지 남아서, 다음에 고른 목록도 좁혀 보여 준다.
    handleSelectScope(scope === 'all' && tab === 'saved' ? 'saved' : scope, folderId, feedId, keepSelection);
  };
  // 사이드바 위 탭(전체·안 읽음·저장)은 고른 폴더·피드를 그대로 두고, 그 목록을 새 탭으로 거른다.
  // 아티클을 선택해서 읽는 중일 때 탭을 바꿔도 선택이 풀리지 않는다.
  const handleSelectDesktopTab = (tab: LibraryTab) => {
    if (tab === desktopLibraryTab) return;
    setDesktopLibraryTab(tab);
    handleSelectDesktopScope(activeScope === 'saved' ? 'all' : activeScope, activeFolderId, activeFeedId, tab, true);
  };

  const selectMobileTab = (tab: LibraryTab) => { setSavedOnly(false); handleSelectLibraryTab(tab, true); setMobileSidebarOpen(false); };
  // 하단 탭은 다른 목록을 여는 대신 화면에 보이는 것을 거른다. 보관함에서는 피드마다
  // 보여 줄 개수를 바꾸고, 폴더나 피드 안에서는 그 목록을 거른다.
  const applyMobileFilter = (tab: LibraryTab) => {
    if (activeScope === 'saved') setActiveScope('all');
    const unread = tab === 'unread';
    setSavedOnly(tab === 'saved');
    if (tab !== 'saved' && unread !== unreadOnly) {
      setUnreadOnly(unread);
      savePreferences({ unreadOnly: unread });
    }
  };
  const filterMobileList = (tab: LibraryTab) => {
    if (activeScope === 'folder' || activeScope === 'feed') applyMobileFilter(tab);
    else selectMobileTab(tab);
  };

  const updateOneArticleState = useCallback(
    async (
      article: ArticleItem,
      changes: { isRead?: boolean; isSaved?: boolean },
      persist?: () => Promise<unknown>
    ) => {
      const cache = readerCache;
      if (!cache || loggingOut.current) return;
      const token = authenticatedToken.current;
      article = articleCache.current.get(article.id) ?? article;
      const nextRead =
        typeof changes.isRead === 'boolean' ? changes.isRead : article.is_read;
      const nextSaved =
        typeof changes.isSaved === 'boolean' ? changes.isSaved : article.is_saved;
      const nextArticle = { ...article, is_read: nextRead, is_saved: nextSaved };
      unreadSessions.forEach((session) => session.patch(article.id, { is_read: nextRead, is_saved: nextSaved }));
      if (retainReadRows) unreadSession.update(nextArticle);
      if (cache.updateArticle(article, nextArticle, isBlockedArticle(article))) {
        setCounts((prev) => updateCounts(prev, article, nextArticle));
        setSubscriptions((prev) => prev.map((sub) => updateSubscription(sub, article, nextArticle)));
      }
      articleCache.current.set(article.id, nextArticle);
      setRestoredArticle((prev) => prev?.id === article.id ? nextArticle : prev);

      // 화면을 먼저 바꾼다
      setArticles((prev) => {
        const next = prev.map((a) =>
          a.id === article.id
            ? { ...a, is_read: nextRead, is_saved: nextSaved }
            : a
        );
        if (retainReadRows) return next;
        const savedView = savedOnly || activeScope === 'saved';
        return next.filter((a) => (!savedView || a.is_saved) && (savedView || !unreadOnly || !a.is_read || a.id === selectedArticleId));
      });

      // 여러 번 빠르게 바꿔도 사용자가 누른 순서를 지킨다.
      const previous = stateWrites.current.get(article.id);
      if (!previous) confirmedStates.current.set(article.id, article);
      let precedingFailed = false;
      const operation = (previous ?? Promise.resolve()).catch(() => { precedingFailed = true; }).then(() => {
        if (activeCache.current !== cache || getStoredToken() !== token) return;
        if (persist && !precedingFailed) return persist();
        return apiRequest(`/api/articles/${article.id}/state`, {
          method: 'POST',
          body: JSON.stringify(precedingFailed ? { isRead: nextRead, isSaved: nextSaved } : changes),
        });
      });
      stateWrites.current.set(article.id, operation);
      try {
        await operation;
        if (activeCache.current === cache) confirmedStates.current.set(article.id, nextArticle);
      } catch {
        if (activeCache.current !== cache || stateWrites.current.get(article.id) !== operation) return;
        // 실패하면 되돌린다
        const confirmed = confirmedStates.current.get(article.id) ?? article;
        const latest = articleCache.current.get(article.id) ?? nextArticle;
        const rollback = { ...latest, is_read: confirmed.is_read, is_saved: confirmed.is_saved };
        unreadSessions.forEach((session) => session.patch(article.id, rollback));
        if (cache.updateArticle(latest, rollback, isBlockedArticle(latest))) {
          setCounts((prev) => updateCounts(prev, latest, rollback));
          setSubscriptions((prev) => prev.map((sub) => updateSubscription(sub, latest, rollback)));
        }
        articleCache.current.set(article.id, rollback);
        setRestoredArticle((prev) => prev?.id === article.id ? rollback : prev);
        void fetchArticles();
        scheduleBootstrap();
      } finally {
        if (stateWrites.current.get(article.id) === operation) { stateWrites.current.delete(article.id); confirmedStates.current.delete(article.id); }
      }
    },
    [readerCache, scheduleBootstrap, fetchArticles, retainReadRows, unreadSession, unreadSessions, savedOnly, activeScope, unreadOnly, isBlockedArticle]
  );
  /** 글 하나의 읽음·저장을 바꾼다. 재게시로 묶인 글이면 같은 묶음의 글도 함께 바꿔 다시 안 읽음으로 나오지 않게 한다. */
  const handleUpdateArticleState = useCallback(
    async (article: ArticleItem, changes: { isRead?: boolean; isSaved?: boolean }, persist?: () => Promise<unknown>) => {
      const plain = articleCache.current.get(article.id) ?? withoutReposters(article);
      const ids = repostSiblings.current.get(article.id);
      if (!ids) return updateOneArticleState(plain, changes, persist);
      await Promise.all(ids.map((id) => {
        const member = id === article.id ? plain : articleCache.current.get(id);
        return member ? updateOneArticleState(member, changes, id === article.id ? persist : undefined) : undefined;
      }));
    },
    [updateOneArticleState]
  );

  const handleScrollRead = (ids: string[]) => {
    const cache = readerCache, token = authenticatedToken.current;
    if (!cache?.active || !markReadOnScroll) return;
    const passed = ids.map((id) => articleCache.current.get(id)).filter((article): article is ArticleItem => Boolean(article && !article.is_read && (showBlockedArticles || !isBlockedArticle(article))));
    if (!passed.length) return;
    const preceding = passed.map((article) => stateWrites.current.get(article.id)).filter(Boolean);
    let batch: Promise<unknown> | undefined;
    const persist = () => batch ??= Promise.allSettled(preceding).then(() => {
      if (activeCache.current !== cache || getStoredToken() !== token) return;
      return apiRequest('/api/articles/mark-read', { method: 'POST', body: JSON.stringify({ articleIds: passed.map((article) => article.id) }) });
    });
    for (const article of passed) void handleUpdateArticleState(article, { isRead: true }, persist);
  };
  useScrollRead(articleListRef, markReadOnScroll && Boolean(user) && !loadingArticles && !loadingBootstrap && !refreshingFeeds && !(isMobile && (mobileSidebarOpen || selectedArticleId)) && !discoverOpen && !markReadTarget && !blockDialog && !builderEditor && !historyFeed && !renameFeed,
    `${user?.id}:${activeScope}:${activeFolderId}:${activeFeedId}:${unreadOnly}:${savedOnly}:${committedSearch}:${layout}:${articleSort}:${showBlockedArticles}:${excludedFeedIds.join(',')}:${articleBlockRevision}`, handleScrollRead);

  /**
   * 앱 안에서 보지 않고 원문 페이지를 바로 연다. 맥·윈도우 앱은 기본 브라우저로, 컴퓨터 브라우저는 새 탭으로 열고,
   * 휴대폰은 이 창에서 넘어간다(iOS 홈 화면 앱은 따로 열어 닫으면 그대로 돌아온다).
   */
  const openOriginalDirectly = useCallback((article: ArticleItem, url = originalArticleUrl(article.url)) => {
    if (!url) return false;
    if (!article.is_read) {
      void handleUpdateArticleState(article, { isRead: true }, () => apiRequest(`/api/articles/${article.id}/state`, {
        method: 'POST', body: JSON.stringify({ isRead: true }), keepalive: true,
      }));
    }
    readingOriginal.current = true;
    if (inNativeApp()) { nativeBridge()?.postMessage({ type: 'openExternal', url: url.href }); return true; }
    const separate = desktopArticleLinks || opensOriginalSeparately();
    if (!separate) saveResumePoint(true);
    if (separate) window.open(url.href, '_blank', 'noopener,noreferrer');
    else window.location.assign(url.href);
    return true;
  }, [desktopArticleLinks, handleUpdateArticleState, saveResumePoint]);

  // 바로 열기는 이 기기에만 저장하므로, 바꿨을 때 다시 그리도록 버전을 둔다.
  const [, setDirectFeedsVersion] = useState(0);
  // 길게 누르기 메뉴의 '요약'으로 연 글. 그 글 화면이 열리면 AI 요약을 바로 펼친다.
  const [summarizeArticleId, setSummarizeArticleId] = useState<string | null>(null);
  // 원문 바로 열기는 기기마다 피드별로 둔다. X 계정은 보기 방식처럼 모든 X 계정이 하나의 설정을 함께 쓴다.
  const directKind = desktopArticleLinks ? 'desktop' : undefined;
  const directField = desktopArticleLinks ? 'desktopDirect' : 'direct';
  const directKey = useCallback((feedId: string) => isXProfileFeed(subscriptions.find((sub) => sub.feed_id === feedId)?.xml_url) ? 'x-accounts' : feedId, [subscriptions]);
  const readDirect = useCallback((feedId: string) => {
    if (!user) return undefined;
    const key = directKey(feedId);
    // 하나로 묶기 전에 X 계정 하나에 따로 켠 설정도 계속 따른다.
    return readFeedPreference(user.id, key, directKind)[directField]
      ?? (key === feedId ? undefined : readFeedPreference(user.id, feedId, directKind)[directField]);
  }, [directField, directKey, directKind, user]);
  const saveDirect = (feedId: string, direct: boolean) => {
    if (!user) return;
    const key = directKey(feedId);
    saveFeedPreference(user.id, key, { [directField]: direct }, directKind);
    if (key !== feedId && readFeedPreference(user.id, feedId, directKind)[directField] !== undefined) {
      saveFeedPreference(user.id, feedId, { [directField]: direct }, directKind);
    }
    setDirectFeedsVersion((value) => value + 1);
  };
  /** 피드 설정과 모바일 4Pillars의 기본값에 따라 목록에서 바로 원문을 열지 판단한다. */
  const opensOriginalFromList = useCallback((article: ArticleItem) => {
    if (!user) return false;
    const direct = readDirect(article.feed_id);
    // '앱에서 열기'로 끈 피드(false)는 4Pillars라도 앱 안에서 연다.
    if (direct !== undefined) return direct;
    return !desktopArticleLinks && isMobile && Boolean(mobileOriginalArticle(article.url))
      && feedViewPreference(user.id, article.feed_id, subscriptions.find(sub => sub.feed_id === article.feed_id)?.view_mode) === 'web';
  }, [desktopArticleLinks, isMobile, readDirect, subscriptions, user]);

  const handleSelectArticle = useCallback(
    (article: ArticleItem, openWith: 'default' | 'in-app' | 'translation' = 'default') => {
      // 목록의 묶인 행은 화면용 복사본이다. 캐시에는 원래 글을 둔다.
      article = articleCache.current.get(article.id) ?? withoutReposters(article);
      articleCache.current.set(article.id, article);
      const original = isMobile && !inNativeApp() ? mobileOriginalArticle(article.url) : null;
      // 바로 열기 글은 목록에서 누르면 원문 페이지를 연다. 글을 보던 중 이전·다음 글로 옮길 때는 앱 안에서 이어 본다.
      if (openWith === 'default' && (desktopArticleLinks || !selectedArticleId) && opensOriginalFromList(article) && openOriginalDirectly(article, original ?? undefined)) return;
      setTranslateArticleId(openWith === 'translation' ? article.id : null);
      setXPostTarget(null); setXProfileTarget(null);
      setSelectedArticleId(article.id);
      if (!article.is_read) {
        handleUpdateArticleState(article, { isRead: true });
      }
    },
    [desktopArticleLinks, isMobile, openOriginalDirectly, opensOriginalFromList, selectedArticleId]
  );

  const handleOpenXPost = (article: ArticleItem, rawUrl: string, hint?: XQuoteHint) => {
    const match = /^https?:\/\/(?:(?:www\.|mobile\.)?(?:twitter\.com|x\.com)|[^/]+)\/([a-z\d_]{1,15})\/status\/(\d{1,20})(?:[/?#]|$)/i.exec(rawUrl);
    if (!match) return;
    const url = `https://x.com/${match[1]}/status/${match[2]}`;
    handleSelectArticle(article, 'in-app');
    const parsedQuote = parseXPost(article).quote;
    const samePost = (a?: string | null, b?: string | null) => Boolean(a && b && a.replace(/#.*$/, '').replace(/^https?:\/\/[^/]+/, 'https://x.com') === b.replace(/#.*$/, '').replace(/^https?:\/\/[^/]+/, 'https://x.com'));
    const matched = samePost(parsedQuote?.href, url) ? parsedQuote : null;
    const text = (hint?.text && hint.text.length > (matched?.text?.length || 0)) ? hint.text : (matched?.text || hint?.text || '');
    const quote = text
      ? {
          name: hint?.name || matched?.name || '',
          handle: hint?.handle || matched?.handle || '',
          text,
          href: url,
          media: matched?.media || [],
        }
      : matched;
    setXPostTarget({ articleId: article.id, url, quote: quote || null });
  };
  useEffect(() => { setXPostTarget(null); setXProfileTarget(null); }, [user?.id, activeScope, activeFeedId, activeFolderId]);

  const handleToggleRead = useCallback(
    (article: ArticleItem, e?: React.MouseEvent) => {
      if (e) e.stopPropagation();
      handleUpdateArticleState(article, { isRead: !article.is_read });
    },
    [handleUpdateArticleState]
  );

  const handleToggleSaved = useCallback(
    (article: ArticleItem, e?: React.MouseEvent) => {
      if (e) e.stopPropagation();
      handleUpdateArticleState(article, { isSaved: !article.is_saved });
    },
    [handleUpdateArticleState]
  );

  const handleUpdateArticleFields = (
    articleId: string,
    fields: Partial<ArticleItem>
  ) => {
    readerCache?.updateFields(articleId, fields);
    unreadSessions.forEach((session) => session.patch(articleId, fields));
    if (fields.published_at) scheduleBootstrap();
    const cached = articleCache.current.get(articleId);
    if (cached) articleCache.current.set(articleId, { ...cached, ...fields });
    setRestoredArticle((prev) => prev?.id === articleId ? { ...prev, ...fields } : prev);
    setArticles((prev) =>
      prev.map((a) => (a.id === articleId ? { ...a, ...fields } : a))
    );
  };

  // 본문 보기는 계정 설정이다. 기존의 변경분 동기화가 따로 조회하거나 글을 받지 않고
  // 다른 기기로 옮겨 준다.
  const saveFeedViewMode = (feedId: string, viewMode: ArticleViewMode, onlyIfUnset = false) => {
    const cache = readerCache, token = getStoredToken();
    if (!user || !cache?.active) return;
    // X 계정은 하나에서 고른 보기를 모든 X 계정이 함께 쓴다. 서버도 같은 규칙으로 저장한다.
    const together = !onlyIfUnset && isXProfileFeed(subscriptions.find((sub) => sub.feed_id === feedId)?.xml_url);
    const feedIds = together ? subscriptions.filter((sub) => isXProfileFeed(sub.xml_url)).map((sub) => sub.feed_id) : [feedId];
    const key = together ? 'view:x' : `view:${feedId}`, previous = stateWrites.current.get(key);
    const current = () => activeCache.current === cache && cache.active && getStoredToken() === token;
    const before = new Map(feedIds.map((id) => [id, subscriptions.find((sub) => sub.feed_id === id)?.view_mode ?? null]));
    if (!previous && !onlyIfUnset && [...before.values()].every((view) => view === viewMode)) return;
    if (!previous) before.forEach((view, id) => confirmedFeedViews.current.set(id, view));
    const apply = (ids: readonly string[], view: (id: string) => ArticleViewMode | null) => {
      const targets = new Set(ids);
      const update = (sub: SubscriptionItem) => targets.has(sub.feed_id) ? { ...sub, view_mode: view(sub.feed_id) } : sub;
      setSubscriptions((items) => items.map(update));
      cache.updateBootstrap((data) => ({ ...data, subscriptions: data.subscriptions.map(update) }));
    };
    if (!onlyIfUnset) apply(feedIds, () => viewMode);
    const work: Promise<void> = (previous ?? Promise.resolve()).catch(() => {}).then(async () => {
      if (!current()) return;
      const result = await apiRequest<{ viewMode: ArticleViewMode; feedIds?: string[] }>(`/api/feeds/${feedId}/view-mode`, {
        method: 'PUT', body: JSON.stringify({ viewMode, ...(onlyIfUnset ? { onlyIfUnset: true } : {}) }),
      });
      if (!current()) return;
      // 서버가 실제로 저장한 X 계정 목록을 따른다. 다른 기기에서 막 구독한 계정도 함께 맞춘다.
      const saved = result.feedIds ?? feedIds;
      feedIds.forEach((id) => confirmedFeedViews.current.set(id, result.viewMode));
      if (stateWrites.current.get(key) === work) {
        apply(saved, () => result.viewMode);
        if (together && saved.length > 1) setNotice(t(`X 계정 ${saved.length.toLocaleString()}개에 같은 보기를 적용했어요.`, `Applied the same view to ${saved.length.toLocaleString('en-US')} X accounts.`));
      }
    });
    stateWrites.current.set(key, work);
    void work.catch(() => {
      if (current() && stateWrites.current.get(key) === work) {
        apply(feedIds, (id) => confirmedFeedViews.current.get(id) ?? null);
        setNotice(t('보기 방식을 동기화하지 못했습니다. 다시 선택해 주세요.', "Could not sync your reading view. Choose it again to retry."));
      }
    }).finally(() => {
      if (stateWrites.current.get(key) === work) { stateWrites.current.delete(key); feedIds.forEach((id) => confirmedFeedViews.current.delete(id)); }
    });
  };
  const handleChangeViewMode = (feedId: string, viewMode: ArticleViewMode) => {
    if (readDirect(feedId)) saveDirect(feedId, false);
    saveFeedViewMode(feedId, viewMode);
  };
  // 글 화면에서는 지금 한 번 열거나, 이 피드의 원문 열기를 켤 수 있다.
  const [directConfirm, setDirectConfirm] = useState<ArticleItem | null>(null);
  /**
   * 원문을 열고 글 화면은 닫는다. 원문에서 돌아오면 웹뷰가 아니라 목록이 보이게 한다.
   * 따로 여는 경우(홈 화면 앱·컴퓨터·맥/윈도우 앱)는 누름이 살아 있을 때 먼저 열고, 이 창에서 넘어가는 경우는
   * 글을 닫고 기록이 목록으로 돌아간 뒤 넘어가서 돌아왔을 때 글이 다시 열리지 않게 한다.
   */
  const openDirectlyFromReader = (article: ArticleItem) => {
    // 컴퓨터 화면은 목록이 옆에 그대로 보이므로 글 칸을 닫지 않는다.
    if (desktopArticleLinks || !isMobile) { openOriginalDirectly(article); return; }
    if (inNativeApp() || opensOriginalSeparately()) { openOriginalDirectly(article); closeReader(); return; }
    closeReader();
    window.setTimeout(() => openOriginalDirectly(article), 400);
  };
  const handleOpenDirectly = (article: ArticleItem) => {
    if (!user) return;
    setDirectConfirm(article);
  };
  const confirmOpenDirectly = (always: boolean) => {
    const article = directConfirm;
    setDirectConfirm(null);
    if (!user || !article) return;
    if (!always) { openOriginalDirectly(article); return; }
    saveDirect(article.feed_id, true);
    openDirectlyFromReader(article);
  };

  // 안 읽음 목록이 붙잡아 두던 읽은 행을 놓는다. 열어 둔 글은 이어서 위아래로 옮겨 갈 수 있게 남긴다.
  const releaseReadRows = useCallback(() => {
    const open = selectedArticleId ? articleCache.current.get(selectedArticleId) : undefined;
    unreadSessions.forEach((session) => { session.clear(); if (open) session.update(open); });
  }, [selectedArticleId, unreadSessions]);

  const refreshFollowUp = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(refreshFollowUp.current), []);
  // quiet면 안내 없이 아이콘만 돌리고 읽던 스크롤 자리를 유지한다. 사용자가 누르지 않은 새로고침에 쓴다.
  const refreshFeeds = useCallback(async (quiet = false) => {
    if (refreshingFeedsRef.current || !readerCache?.active) return;
    refreshingFeedsRef.current = true;
    const scroll = isMobile && !quiet && !mobileSidebarOpen && !selectedArticleId
      ? { cache: readerCache, query: buildArticleQuery().toString() }
      : null;
    clearTimeout(refreshFollowUp.current);
    if (!quiet) {
      pendingScroll.current = 0; forgetListAnchor();
      setRefreshingFeeds(true);
      // 위쪽의 읽은 행은 새로고침하면 목록에서 빠지므로 맨 위부터 다시 시작한다.
      suppressScrollRead(articleListRef.current);
      articleListRef.current?.scrollTo({ top: 0 });
    }
    let counts: Promise<unknown> = Promise.resolve();
    try {
      const [{ pendingFeeds }] = await Promise.all([
        apiRequest<{ pendingFeeds?: number }>('/api/feeds/refresh', {
          method: 'POST',
          body: JSON.stringify({
            feedId: activeScope === 'feed' ? activeFeedId : undefined,
            folderId: activeScope === 'folder' ? activeFolderId : undefined,
          }),
        }),
        syncArticleBlocks(readerCache.account, true).catch(() => {}),
      ]);
      readerCache?.touch();
      // 목록은 금방 오지만 피드별 개수는 더 걸린다. 목록이 바뀌면 안내를 내리고 개수는 뒤에서 받는다.
      counts = fetchBootstrap({ fresh: true, publish: false }).catch(() => {});
      await fetchArticles(quiet, quiet ? undefined : releaseReadRows);
      if (scroll) setRefreshScroll(scroll);
      // 남은 피드는 서버가 뒤에서 받는다. 그 시간이 지나면 받은 글을 한 번 더 맞춘다.
      if (pendingFeeds) refreshFollowUp.current = setTimeout(() => { if (readerCache.active && document.visibilityState === 'visible') void syncInBackground(); }, REFRESH_FOLLOW_UP_MS);
    } catch {
      // 무시한다
    } finally {
      refreshingFeedsRef.current = false;
      setRefreshingFeeds(false);
    }
    // 다른 폴더의 첫 화면을 받는 동안에는 아이콘만 돈다. 아이콘이 멈추면 다 받은 것이다.
    void showSync(counts.then(() => warmListsRef.current())).catch(() => {});
  }, [readerCache, isMobile, mobileSidebarOpen, selectedArticleId, buildArticleQuery, activeScope, activeFeedId, activeFolderId, fetchBootstrap, fetchArticles, releaseReadRows, forgetListAnchor, showSync, syncInBackground]);
  const handleRefreshFeeds = useCallback(() => refreshFeeds(), [refreshFeeds]);

  const pullDistance = usePullRefresh(isMobile && Boolean(user) && !selectedArticleId && !discoverOpen && !markReadTarget && !historyFeed && !renameFeed, refreshingFeeds, handleRefreshFeeds);

  /** 모두 읽음을 묻는다. side가 있으면 anchor 글(기본은 열린 글)보다 위나 아래만 읽음 처리한다. */
  const askMarkRead = (side?: 'above' | 'below', keyboard = false, anchor: ArticleItem | null | undefined = selectedArticle) => {
    setMarkReadError(null);
    // X 재게시 묶음은 화면에 나온 대표 행 기준으로 위/아래를 잡아야 목록 순서와 일치한다.
    const anchorRow = side && anchor
      ? (listedArticles.find((row) => row.id === anchor.id || repostSiblings.current.get(row.id)?.includes(anchor.id)) ?? anchor)
      : anchor;
    setMarkReadTarget({
      scope: activeScope, folderId: activeFolderId, feedId: activeFeedId,
      name: headerInfo.title, search: committedSearch.trim(), savedOnly: savedOnly && activeScope !== 'saved',
      excludedFeedIds: filterAllFeeds ? excludedFeedIds : undefined,
      edge: side && anchorRow ? {
        articleId: anchorRow.id, side, older: (side === 'below') === (articleSort === 'newest'),
        sort: articleSort, unreadOnly: retainReadRows,
        visibleArticleIds: listedArticles.map((row) => row.id),
      } : undefined,
      keyboard,
    });
  };
  const handleMarkAllRead = () => askMarkRead();
  // 키보드 처리기는 한 번만 연결하고, 지금 목록과 글로 묻는다.
  const markReadShortcut = useRef<(side?: 'above' | 'below') => void>(() => {});
  markReadShortcut.current = (side) => askMarkRead(side, true);

  const confirmMarkAllRead = async () => {
    const target = markReadTarget;
    if (!target || markingAllReadRef.current) return;
    markingAllReadRef.current = true;
    setMarkingAllRead(true);
    setMarkReadError(null);
    const cache = readerCache;
    const token = authenticatedToken.current;
    const current = () => Boolean(cache?.active && activeCache.current === cache && getStoredToken() === token);
    cache?.touch();
    try {
      // 진행 중인 개별 읽음/저장 쓰기를 먼저 끝내 모두 읽음과 상태가 엇갈리지 않게 한다.
      await Promise.allSettled([...stateWrites.current.values()]);
      if (!current()) return;
      await apiRequest('/api/articles/mark-all-read', {
        method: 'POST',
        body: JSON.stringify({
          scope: target.scope,
          folderId: target.folderId,
          feedId: target.feedId,
          search: target.search || undefined,
          excludedFeedIds: target.excludedFeedIds,
          savedOnly: target.savedOnly || undefined,
          ...(target.edge ? {
            [target.edge.older ? 'olderThan' : 'newerThan']: target.edge.articleId,
            sort: target.edge.sort, unreadOnly: target.edge.unreadOnly, visibleArticleIds: target.edge.visibleArticleIds,
          } : {}),
        }),
      });
      if (!current()) return;

      suppressScrollRead(articleListRef.current);

      const anchor = target.edge ? (articleCache.current.get(target.edge.articleId) ?? articles.find((row) => row.id === target.edge?.articleId) ?? null) : null;
      const folderFeedIds = new Set(target.folderId ? subscriptions.filter((sub) => sub.folder_id === target.folderId).map((sub) => sub.feed_id) : []);
      const pool = new Map<string, ArticleItem>();
      for (const row of articleCache.current.values()) if (row?.id) pool.set(row.id, row);
      for (const row of articles) if (row?.id) pool.set(row.id, row);
      const markedIds = collectMarkAllReadIds(pool.values(), target, anchor, folderFeedIds);

      const newlyRead: ArticleItem[] = [];
      for (const id of markedIds) {
        const prev = pool.get(id);
        if (!prev || prev.is_read) continue;
        newlyRead.push(prev);
        articleCache.current.set(id, { ...prev, is_read: true });
        unreadSessions.forEach((session) => session.patch(id, { is_read: true }));
      }
      if (!target.edge) {
        releaseReadRows();
      } else {
        for (const id of markedIds) unreadSessions.forEach((session) => session.remove(id));
      }
      setRestoredArticle((prev) => prev && markedIds.has(prev.id) ? { ...prev, is_read: true } : prev);
      setArticles((prev) => {
        const next = prev.map((row) => markedIds.has(row.id) ? { ...row, is_read: true } : row);
        if (unreadOnly && !savedOnly && activeScope !== 'saved') {
          return next.filter((row) => !markedIds.has(row.id) || (target.edge && row.id === selectedArticleId));
        }
        return next;
      });

      const canZeroUnread = !target.edge && !target.search.trim() && !target.savedOnly && target.scope !== 'saved' && target.scope !== 'today';
      const clearedFeedIds = canZeroUnread ? (() => {
        if (target.scope === 'feed' && target.feedId) return new Set([target.feedId]);
        if (target.scope === 'folder' && target.folderId) return folderFeedIds;
        const excluded = new Set(target.excludedFeedIds ?? []);
        return new Set(subscriptions.filter((sub) => !excluded.has(sub.feed_id)).map((sub) => sub.feed_id));
      })() : null;

      if (clearedFeedIds) {
        const now = Date.now();
        const newlyToday = newlyRead.filter((article) => now - Date.parse(article.published_at) <= 86_400_000).length;
        let nextTotalUnread = 0;
        setSubscriptions((prev) => prev.map((sub) => {
          const nextSub = clearedFeedIds.has(sub.feed_id) ? { ...sub, unread_count: 0 } : sub;
          nextTotalUnread += nextSub.unread_count;
          return nextSub;
        }));
        const allCleared = target.scope === 'all' && !(target.excludedFeedIds?.length);
        setCounts((prev) => ({
          ...prev,
          totalUnread: nextTotalUnread,
          todayCount: allCleared ? 0 : Math.min(nextTotalUnread, Math.max(0, prev.todayCount - newlyToday)),
        }));
        cache?.updateBootstrap((data) => {
          let totalUnread = 0;
          const nextSubs = data.subscriptions.map((sub) => {
            const nextSub = clearedFeedIds.has(sub.feed_id) ? { ...sub, unread_count: 0 } : sub;
            totalUnread += nextSub.unread_count;
            return nextSub;
          });
          return {
            ...data,
            subscriptions: nextSubs,
            counts: {
              ...data.counts,
              totalUnread,
              todayCount: allCleared ? 0 : Math.min(totalUnread, Math.max(0, data.counts.todayCount - newlyToday)),
            },
          };
        });
      } else if (newlyRead.length > 0) {
        const now = Date.now();
        setCounts((prev) => newlyRead.reduce((acc, article) => updateCounts(acc, article, { ...article, is_read: true }, now), prev));
        setSubscriptions((prev) => newlyRead.reduce((subs, article) => subs.map((sub) => updateSubscription(sub, article, { ...article, is_read: true }, now)), prev));
      }

      cache?.markListsStale(new Set(stateWrites.current.keys()));
      setMarkReadTarget(null);
      // 휴대폰에서 빈 목록만 남으면 보관함으로 돌아가 다음 폴더를 고르게 한다.
      if (isMobile && emptiesUnreadList(target, unreadOnly, savedOnly)) setMobileSidebarOpen(true);

      const refreshAfter = shouldRefreshAfterMarkAllRead(target, { scope: activeScope, folderId: activeFolderId, feedId: activeFeedId });
      void showSync((async () => {
        await fetchBootstrap({ fresh: true, publish: false });
        if (!current()) return;
        await fetchArticles(Boolean(target.edge));
        if (refreshAfter && current()) await refreshFeeds(true);
      })()).catch(() => {});
    } catch {
      setMarkReadError(t('읽음 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.', "Could not mark articles as read. Try again in a moment."));
    } finally {
      markingAllReadRef.current = false;
      setMarkingAllRead(false);
    }
  };

  const handleCreateFolder = async (name: string) => {
    readerCache?.touch();
    await apiRequest('/api/folders', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
    readerCache?.touch();
    await fetchBootstrap();
  };

  // 폴더나 구독을 지울 때는 확인 창을 기다린다.
  const [deleteTarget, setDeleteTarget] = useState<{ kind: 'folder' | 'feed'; id: string; name: string } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const handleDeleteFolder = async (folderId: string) => {
    setDeleteError(null);
    setDeleteTarget({ kind: 'folder', id: folderId, name: folders.find((folder) => folder.id === folderId)?.name || t('이 폴더', "This folder") });
  };

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  // 피드의 새 글을 멈추거나 다시 받는다. 구독과 그 글, 읽음·저장 상태는 그대로 둔다.
  const handleToggleFeedUpdates = async (feed: SubscriptionItem) => {
    const paused = !feed.paused_at;
    try {
      const { pausedAt } = await apiRequest<{ pausedAt: string | null }>(`/api/subscriptions/${feed.id}/updates`, { method: 'POST', body: JSON.stringify({ paused }) });
      const mark = <T extends SubscriptionItem>(sub: T): T => sub.id === feed.id ? { ...sub, paused_at: pausedAt } : sub;
      setSubscriptions((prev) => prev.map(mark));
      readerCache?.updateBootstrap((data) => ({ ...data, subscriptions: data.subscriptions.map(mark) }));
      setNotice(paused ? t(`${feed.title}: 새 글을 그만 받아요. 받은 글은 그대로 남아요.`, `${feed.title}: Updates paused. Existing articles are still here.`) : t(`${feed.title}: 새 글을 다시 받아요.`, `${feed.title}: Updates resumed.`));
      await fetchBootstrap();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : t('바꾸지 못했습니다. 다시 시도해 주세요.', "Could not save the change. Try again."));
    }
  };

  // 피드의 우클릭 메뉴로 다른 폴더나 새 폴더로 옮긴다.
  const [moveTarget, setMoveTarget] = useState<SubscriptionItem | null>(null);
  const [movingFeed, setMovingFeed] = useState(false);
  const [moveError, setMoveError] = useState<string | null>(null);
  const confirmMoveFeed = async (target: { folderId: string | null } | { newFolder: string }) => {
    if (!moveTarget || movingFeed) return;
    setMovingFeed(true);
    setMoveError(null);
    readerCache?.touch();
    try {
      const folder = 'newFolder' in target
        ? (await apiRequest<{ folder: FolderItem }>('/api/folders', { method: 'POST', body: JSON.stringify({ name: target.newFolder }) })).folder
        : folders.find((item) => item.id === target.folderId) ?? null;
      if ((folder?.id ?? null) !== (moveTarget.folder_id ?? null)) {
        await apiRequest(`/api/subscriptions/${moveTarget.id}`, { method: 'PUT', body: JSON.stringify({ folderId: folder?.id ?? null }) });
      }
      readerCache?.touch();
      await Promise.all([fetchBootstrap(), fetchArticles()]);
      setNotice(t(`${moveTarget.title}: ${folder ? `‘${folder.name}’ 폴더로` : '미분류로'} 옮겼어요.`, `${moveTarget.title}: ${folder ? `Moved to “${folder.name}”.` : 'Moved out of its folder.'}`));
      setMoveTarget(null);
    } catch (err) {
      setMoveError(err instanceof Error ? err.message : t('옮기지 못했습니다. 다시 시도해 주세요.', "Could not move the feed. Try again."));
    } finally {
      setMovingFeed(false);
    }
  };

  const handleUnsubscribe = async (subscriptionId: string, title: string) => {
    setDeleteError(null);
    setDeleteTarget({ kind: 'feed', id: subscriptionId, name: title });
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError(null);
    readerCache?.touch();
    try {
      if (deleteTarget.kind === 'folder') {
        await apiRequest(`/api/folders/${deleteTarget.id}`, { method: 'DELETE' });
        readerCache?.touch();
        if (activeFolderId === deleteTarget.id) handleSelectScope('all', null, null);
        await fetchBootstrap();
      } else {
        const feedId = subscriptions.find((sub) => sub.id === deleteTarget.id)?.feed_id;
        await apiRequest(`/api/subscriptions/${deleteTarget.id}`, { method: 'DELETE' });
        readerCache?.touch();
        if (activeScope === 'feed' && feedId && activeFeedId === feedId) handleSelectScope('all', null, null);
        await Promise.all([fetchBootstrap(), fetchArticles()]);
      }
      setDeleteTarget(null);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : t('삭제하지 못했습니다.', "Could not delete this item."));
    } finally {
      setDeleting(false);
    }
  };

  const handleLogout = async () => {
    if (loggingOut.current) return;
    loggingOut.current = true;
    await Promise.allSettled([...stateWrites.current.values()]);
    const flushed = readerCache?.close();
    activeCache.current = null;
    try {
      await apiRequest('/api/user/logout', { method: 'POST' });
    } catch {
      // 무시한다
    }
    setStoredToken(null);
    authenticatedToken.current = null;
    await flushed;
    setUser(null);
    loggingOut.current = false;
    setArticles([]);
    setFolders([]);
    setSubscriptions([]);
    setCounts({ totalUnread: 0, totalArticles: 0, savedCount: 0, todayCount: 0, todayTotal: 0 });
    setActiveScope('all'); setActiveFeedId(null); setActiveFolderId(null); setSearchQuery(''); setSavedOnly(false);
    setMobileSidebarOpen(isMobile);
    setLoadingBootstrap(true);
    setSelectedArticleId(null);
  };

  const selectedArticle = useMemo(
    () => articles.find((a) => a.id === selectedArticleId) || (selectedArticleId ? articleCache.current.get(selectedArticleId) : null) || (restoredArticle?.id === selectedArticleId ? restoredArticle : null) || null,
    [articles, selectedArticleId, restoredArticle]
  );
  const xPostOpen = Boolean(xPostTarget && selectedArticle?.id === xPostTarget.articleId);
  const xProfileOpen = Boolean(xProfileTarget && selectedArticle?.id === xProfileTarget.articleId);
  useEffect(() => {
    if (!user) return;
    let active = true;
    const show = (data: { account?: string; articleId?: string } | undefined) => {
      if (active && data?.account === user.id && typeof data.articleId === 'string' && data.articleId.length > 0 && data.articleId.length <= 200) {
        notificationArticle.current = data.articleId; setSelectedArticleId(data.articleId); setMobileSidebarOpen(false);
      }
    };
    const open = (event: MessageEvent) => { if (event.data?.type === 'sfeed-open-article') show(event.data); };
    const nativeOpen = () => { void nativeNotificationBridge()?.postMessage({ action: 'takeOpen', account: user.id }).then((result) => show(result.target)).catch(() => {}); };
    const worker = 'serviceWorker' in navigator ? navigator.serviceWorker : null;
    worker?.addEventListener('message', open);
    window.addEventListener('feedex-open-notification', nativeOpen);
    nativeOpen();
    return () => { active = false; worker?.removeEventListener('message', open); window.removeEventListener('feedex-open-notification', nativeOpen); };
  }, [user?.id]);
  useEffect(() => {
    if (selectedArticle && notificationArticle.current === selectedArticle.id) {
      notificationArticle.current = null;
      if (!selectedArticle.is_read) void handleUpdateArticleState(selectedArticle, { isRead: true });
    }
  }, [selectedArticle, handleUpdateArticleState]);
  const selectedSubscription = subscriptions.find((sub) => sub.feed_id === selectedArticle?.feed_id);
  // X 폴더나 X 계정을 볼 때는 목록을 X 타임라인처럼 그린다.
  const xFolders = useMemo(() => xFolderIds(folders, subscriptions), [folders, subscriptions]);
  // 구독한 X 계정의 피드 아이콘은 그 계정의 프로필 사진이다. 인용·재게시 글의 사진으로도 쓴다.
  useEffect(() => {
    rememberXAvatars(subscriptions.flatMap((sub): [string, string][] => {
      const handle = xProfile(sub.xml_url)?.username;
      return handle && sub.favicon_url && /^https:\/\/pbs\.twimg\.com\/profile_images\//.test(sub.favicon_url) ? [[handle, sub.favicon_url]] : [];
    }));
  }, [subscriptions]);
  const xTimeline = activeScope === 'folder' ? Boolean(activeFolderId && xFolders.has(activeFolderId))
    : activeScope === 'feed' && isXProfileFeed(subscriptions.find((sub) => sub.feed_id === activeFeedId)?.xml_url);
  // X 타임라인은 본문(사진·영상·인용 글)으로 줄을 그린다. 본문 없이 동기화돼 남은 글은 기기 저장본이나 서버에서 한 번에 받아 채운다.
  // 받지 못한 글은 1분 뒤에, 서버에도 없던 글은 다시 부르지 않는다.
  const xBodyRetry = useRef(new Map<string, number>());
  const deferredXIds = xTimeline ? visibleArticles.filter((article) => article.body_deferred && !article.content_html && (xBodyRetry.current.get(article.id) || 0) <= Date.now()).map((article) => article.id).join(',') : '';
  useEffect(() => {
    const cache = readerCache, resources = articleResources;
    if (!deferredXIds || !cache || !resources) return;
    // 목록이 바뀌어도 받은 본문은 그대로 쓴다. 계정이 바뀌었을 때만 버린다.
    const live = () => cache.active && activeCache.current === cache;
    const fill = (bodies: ArticleItem[]) => {
      const changes = new Map<string, Partial<ArticleItem>>();
      for (const body of bodies) {
        const latest = articleCache.current.get(body.id);
        if (!latest?.body_deferred) continue;
        changes.set(body.id, { content_html: body.content_html, full_content_html: body.full_content_html || latest.full_content_html || null, ai_summary: body.ai_summary || latest.ai_summary || null, body_deferred: false, body_load_error: false });
      }
      if (!changes.size) return;
      cache.updateMany(changes);
      for (const [id, fields] of changes) {
        unreadSessions.forEach((session) => session.patch(id, fields));
        const known = articleCache.current.get(id);
        if (known) articleCache.current.set(id, { ...known, ...fields });
      }
      setRestoredArticle((item) => item && changes.has(item.id) ? { ...item, ...changes.get(item.id) } : item);
      setArticles((rows) => rows.map((row) => changes.has(row.id) ? { ...row, ...changes.get(row.id) } : row));
    };
    void (async () => {
      const rows = deferredXIds.split(',').flatMap((id) => articleCache.current.get(id) ?? []);
      const local = (await Promise.all(rows.map((row) => resources.hydrate(row)))).filter((row) => !row.body_deferred);
      if (!live()) return;
      fill(local);
      const found = new Set(local.map((row) => row.id));
      const missing = rows.filter((row) => !found.has(row.id)).map((row) => row.id);
      for (let at = 0; at < missing.length && live(); at += 80) {
        const ids = missing.slice(at, at + 80);
        ids.forEach((id) => xBodyRetry.current.set(id, Infinity));
        try {
          const page = await apiRequest<ArticlePage>(`/api/articles?articleIds=${encodeURIComponent(ids.join(','))}`);
          if (live()) fill(page.articles);
        } catch { ids.forEach((id) => xBodyRetry.current.set(id, Date.now() + 60_000)); }
      }
    })();
  }, [deferredXIds, readerCache, articleResources, unreadSessions]);
  const selectedViewMode = user && selectedArticle
    ? feedViewPreference(user.id, selectedArticle.feed_id, selectedSubscription?.view_mode) : 'feed';
  useEffect(() => {
    if (!user || !selectedSubscription || selectedSubscription.view_mode || importedFeedViews.has(selectedSubscription.feed_id)) return;
    const legacy = readFeedPreference(user.id, selectedSubscription.feed_id).view;
    if (legacy !== 'feed' && legacy !== 'reader' && legacy !== 'web') return;
    importedFeedViews.add(selectedSubscription.feed_id);
    // 비어 있는 공유 선택만 채운다. 다른 기기가 직접 고른 값은 이 기기의 캐시 스냅숏보다
    // 나중에 골랐더라도 그쪽을 따른다.
    saveFeedViewMode(selectedSubscription.feed_id, legacy, true);
  }, [user?.id, selectedSubscription, importedFeedViews]);

  const articleNeighbors = useMemo(
    () => visibleArticleNeighbors(listedArticles, listedArticles, selectedArticleId),
    [listedArticles, selectedArticleId]
  );

  const handleNavigateRelative = useCallback(
    (direction: 'prev' | 'next') => {
      const next = articleNeighbors[direction];
      if (next) handleSelectArticle(next, 'in-app');
    },
    [articleNeighbors, handleSelectArticle]
  );

  const handleCopyLink = useCallback(async (url: string) => {
    setNotice(await copyText(url) ? t('링크를 복사했어요.', "Link copied.") : t('링크를 복사하지 못했어요. 원문을 열어 주소를 복사해 주세요.', "Could not copy the link. Open the original to copy its address."));
  }, []);

  // X 글 화면에서 프로필을 누르면(xPostFrame) 보던 글 자리에 앱이 그린 그 계정 화면을 띄운다.
  const selectedArticleIdRef = useRef(selectedArticleId); selectedArticleIdRef.current = selectedArticleId;
  useEffect(() => {
    const open = (event: Event) => {
      const url = (event as CustomEvent<string>).detail, articleId = selectedArticleIdRef.current;
      if (typeof url === 'string' && articleId) setXProfileTarget({ articleId, url });
    };
    window.addEventListener(X_PROFILE_EVENT, open);
    return () => window.removeEventListener(X_PROFILE_EVENT, open);
  }, []);

  // 글 사본(sandbox 프레임) 안에서 누른 단축키도 아래 처리로 받는다.
  useEffect(() => listenFrameKeys(), []);

  const selectTabByShortcut = !isMobile ? handleSelectDesktopTab : mobileSidebarOpen ? applyMobileFilter : filterMobileList;
  useEffect(() => {
    if (user && !inNativeSignInWindow()) return listenLibraryTabShortcut(selectTabByShortcut);
  }, [user, selectTabByShortcut]);

  // 전체 키보드 단축키 (↑/↓/M/S/H/R/A/Q/W/C/O/ESC)
  useEffect(() => {
    if (!user || markReadTarget) return;
    const onKeyDown = (e: KeyboardEvent) => {
      // 방향키를 쓰는 메뉴가 이미 처리한 키는 넘긴다.
      if (e.defaultPrevented || document.querySelector('dialog[open]')) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      // 한글 자판에서도 글자 단축키는 키 자리를 따른다.
      const key = shortcutKey(e);
      if (key === 'Escape') {
        if (selectedArticleId) setSelectedArticleId(null);
        else if (discoverOpen) setDiscoverOpen(false);
      } else if (e.metaKey || e.ctrlKey || e.altKey) {
        // Cmd/Ctrl+C, R, S, A, Q, W 등은 브라우저와 시스템 기능으로 남긴다.
      } else if (key === 'ArrowDown') {
        e.preventDefault();
        handleNavigateRelative('next');
      } else if (key === 'ArrowUp') {
        e.preventDefault();
        handleNavigateRelative('prev');
      } else if (key === 'm' && selectedArticle) {
        e.preventDefault();
        handleToggleRead(selectedArticle);
      } else if (key === 'h' && selectedArticle) {
        // H: 글 공유 창 열기
        e.preventDefault();
        window.dispatchEvent(new Event(SHARE_ARTICLE_EVENT));
      } else if (key === 's' && selectedArticle) {
        e.preventDefault();
        handleToggleSaved(selectedArticle);
      } else if (key === 'r') {
        e.preventDefault();
        handleRefreshFeeds();
      } else if (key === 'a') {
        e.preventDefault();
        markReadShortcut.current();
      } else if ((key === 'q' || key === 'w') && selectedArticle) {
        e.preventDefault();
        markReadShortcut.current(key === 'q' ? 'above' : 'below');
      } else if (key === 'c' && selectedArticle) {
        e.preventDefault();
        void handleCopyLink(selectedArticle.url);
      } else if (key === 'o' && selectedArticle) {
        e.preventDefault();
        window.open(selectedArticle.url, '_blank', 'noopener,noreferrer');
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    user,
    selectedArticleId,
    selectedArticle,
    discoverOpen,
    markReadTarget,
    handleNavigateRelative,
    handleToggleRead,
    handleToggleSaved,
    handleRefreshFeeds,
    handleCopyLink,
  ]);

  const headerInfo = useMemo(() => {
    if (activeScope === 'today') {
      return {
        title: t('오늘의 아티클 (Today)', "Today"),
        subtitle: t('최근 24시간 동안 발행된 새로운 소식', "Articles published in the last 24 hours"),
      };
    }
    if (activeScope === 'saved') {
      return {
        title: t('나중에 읽기 (Read Later)', "Read Later"),
        subtitle: t('북마크로 저장해 둔 아티클 모음', "Articles you bookmarked"),
      };
    }
    if (activeScope === 'folder' && activeFolderId) {
      const folder = folders.find((f) => f.id === activeFolderId);
      return {
        title: folder ? folder.name : t('폴더', "Folder"),
        subtitle: t('카테고리 폴더 내 전체 피드 아티클', "Articles from all feeds in this folder"),
      };
    }
    if (activeScope === 'feed' && activeFeedId) {
      const sub = subscriptions.find((s) => s.feed_id === activeFeedId);
      return {
        title: sub ? sub.title : t('피드', "Feed"),
        subtitle: sub?.description || sub?.xml_url || '',
      };
    }
    return {
      title: unreadOnly ? t('안 읽은 글', "Unread") : t('전체 피드 (All Feeds)', "All Feeds"),
      subtitle: t(`구독 중인 ${subscriptions.length}개 피드의 최신 아티클 스트림`, `Latest articles from your subscriptions (${subscriptions.length})`),
    };
  }, [activeScope, activeFolderId, activeFeedId, folders, subscriptions, unreadOnly]);

  if (authChecking) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center text-slate-400 text-sm">{t("feedex 워크스페이스를 불러오는 중...", "Loading your FeedEx workspace…")}
      </div>
    );
  }

  if (!user) {
    return (
      <LoginView
        theme={themePreference}
        onChangeTheme={handleChangeTheme}
        onLoginSuccess={(loggedInUser) => {
          authenticatedToken.current = getStoredToken();
          openNotificationLink(loggedInUser.id);
          rememberProfile(loggedInUser); applyUser(loggedInUser);
        }}
      />
    );
  }

  // 데스크톱 앱이 연 시스템 로그인 창이면 이 계정을 앱에 넘길지만 묻는다.
  if (inNativeSignInWindow()) {
    return <NativeHandoff email={user.email} isDark={theme === 'dark'} onUseAnother={() => { void handleLogout(); }} />;
  }

  const isDark = theme === 'dark';
  const mobileTab: LibraryTab = activeScope === 'saved' || savedOnly ? 'saved' : unreadOnly ? 'unread' : 'all';
  const openMobileDiscover = (tab: 'curated' | 'opml' | 'slap' = 'curated') => { setDiscoverTab(tab); setDiscoverOpen(true); };
  const onManageArticleBlocks = () => setBlockDialog({ accountId: user.id, article: null });
  const mobileSettings = { syncStatus, theme: themePreference, onChangeTheme: handleChangeTheme, layout, onChangeLayout: handleChangeLayout, onOpenOpml: () => openMobileDiscover('opml'), sort: articleSort, onChangeSort: setArticleSort, markReadOnScroll, onChangeMarkReadOnScroll: handleChangeMarkReadOnScroll, autoRefreshMinutes, onChangeAutoRefreshMinutes: handleChangeAutoRefreshMinutes, accountId: user.id, onManageArticleBlocks };

  const contextActions = (target: AppContextTarget): AppContextAction[] => {
    const items: AppContextAction[] = [];
    const openScope = (scope: ScopeType, folderId: string | null = null, feedId: string | null = null) => {
      if (isMobile) { handleSelectScope(scope === 'all' && mobileTab === 'saved' ? 'saved' : scope, folderId, feedId); setMobileSidebarOpen(false); }
      else handleSelectDesktopScope(scope, folderId, feedId);
    };
    if (target.selection) items.push({ id: 'copy-text', label: t('선택한 텍스트 복사', "Copy selected text"), run: () => navigator.clipboard.writeText(target.selection!) },
      // DeepL API 없이 사용자의 DeepL 웹 번역기로 넘긴다. X의 'DeepL로 번역'처럼 고른 글만 번역한다.
      { id: 'deepl-selection', label: t('선택한 글 DeepL로 번역', "Translate selection in DeepL"), run: () => openInDeepL(target.selection!) });
    const article = target.articleId ? articleCache.current.get(target.articleId) : null;
    const feed = target.feedId ? subscriptions.find((sub) => sub.feed_id === target.feedId) : null;
    const folder = target.folderId ? folders.find((item) => item.id === target.folderId) : null;
    if (article) {
      const latest = () => articleCache.current.get(article.id) ?? article;
      const phone = isMobile && window.matchMedia?.('(pointer: coarse)').matches === true;
      const articleFeed = subscriptions.find((sub) => sub.feed_id === article.feed_id);
      const ask = (service: AskService) => {
        if (inNativeApp()) nativeBridge()?.postMessage({ type: 'openExternal', url: askLink(service, article.url, false) }); else openAsk(service, article.url, phone, opensOriginalSeparately());
      };
      // 메뉴는 묶음으로 나눈다: 읽기 상태 → 공유 → 원문 → 위아래 읽음 → 피드.
      const group = (...actions: (AppContextAction | false | null | undefined)[]) => {
        const shown = actions.filter((action): action is AppContextAction => Boolean(action));
        if (shown.length && items.length) shown[0] = { ...shown[0], separator: true };
        items.push(...shown);
      };
      group(
        { id: 'read', label: article.is_read ? t('안 읽음으로 표시', "Mark as unread") : t('읽음으로 표시', "Mark as read"), run: () => handleUpdateArticleState(latest(), { isRead: !latest().is_read }) },
        { id: 'save', label: article.is_saved ? t('저장 취소', "Remove bookmark") : t('나중에 읽기', "Read later"), run: () => handleUpdateArticleState(latest(), { isSaved: !latest().is_saved }) },
      );
      group(
        isMobile && { id: 'share', label: t('공유', 'Share'), quick: t('공유', 'Share'), run: () => setShareFromList({ accountId: user.id, article: latest() }) },
        { id: 'copy-link', label: t('링크 복사', "Copy link"), quick: t('링크', 'Link'), run: () => handleCopyLink(article.url) },
        { id: 'grok', label: t('Grok에 묻기', "Ask Grok"), quick: 'Grok', run: () => ask('grok') },
        { id: 'chatgpt', label: t('ChatGPT에 묻기', "Ask ChatGPT"), quick: 'ChatGPT', run: () => ask('chatgpt') },
        { id: 'claude', label: t('Claude에 묻기', "Ask Claude"), quick: 'Claude', run: () => ask('claude') },
        { id: 'gemini', label: t('Gemini에 묻기', "Ask Gemini"), quick: 'Gemini', run: () => ask('gemini') },
        // 글을 앱 안에서 열고 피드엑스 AI 요약을 바로 펼친다.
        { id: 'summary', label: t('AI 요약 보기', "AI summary"), quick: t('요약', 'Summary'), run: () => { setSummarizeArticleId(article.id); handleSelectArticle(latest(), 'in-app'); } },
        { id: 'deepl-article', label: t('번역', 'Translate'), quick: t('번역', 'Translate'), run: () => handleSelectArticle(latest(), 'translation') },
      );
      group(
        { id: 'open-original', label: phone ? t('원문 열기', "Open original") : t('원문 새 탭에서 열기', "Open original in new tab"), run: () => { window.open(article.url, '_blank', 'noopener,noreferrer'); } },
        // 원문으로 바로 여는 피드를 다시 앱 안에서 열게 한다. 이 피드의 바로 열기를 끄므로 보이는 보기 탭대로 다음에도 앱에서 열린다.
        opensOriginalFromList(article) && { id: 'open-in-app', label: t('앱에서 열기', "Open in FeedEx"), run: () => { saveDirect(article.feed_id, false); handleSelectArticle(latest(), 'in-app'); } },
      );
      // 목록에서 이 글보다 위나 아래의 글을 한 번에 읽음 처리한다(확인을 받는다).
      const at = listedArticles.findIndex((row) => row.id === article.id || repostSiblings.current.get(row.id)?.includes(article.id));
      if (at >= 0) group(
        at > 0 && { id: 'read-above', label: t('위 글 모두 읽음', "Mark all above as read"), run: () => askMarkRead('above', false, latest()) },
        (at < listedArticles.length - 1 || hasMoreArticles) && { id: 'read-below', label: t('아래 글 모두 읽음', "Mark all below as read"), run: () => askMarkRead('below', false, latest()) },
      );
      group(
        articleFeed && activeFeedId !== article.feed_id && { id: 'open-feed', label: t('이 피드 글 보기', 'View this feed'), run: () => openScope('feed', null, article.feed_id) },
        { id: 'block-title', label: t('비슷한 글 숨기기…', "Hide similar articles…"), run: () => setBlockDialog({ accountId: user.id, article }) },
      );
    } else if (feed) {
      if (feed.builder_id) items.push({ id: 'edit-builder', label: t('RSS 빌더 피드 수정…', "Edit RSS Builder feed…"), run: () => setBuilderEditor({ accountId: user.id, id: feed.builder_id! }) });
      items.push({ id: 'rename-feed', label: t('피드 이름 수정…', "Rename feed…"), run: () => setRenameFeed({ accountId: user.id, feed }) });
      items.push({ id: 'feed-history', label: t('과거 글 불러오기…', "Fetch older articles…"), run: () => setHistoryFeed({ accountId: user.id, feed }) });
      items.push({ id: 'open-feed', label: t('피드 글 보기', "View feed articles"), run: () => openScope('feed', null, feed.feed_id) },
        { id: 'mark-feed', label: t('피드 모두 읽음', "Mark feed as read"), run: () => { setMarkReadError(null); setMarkReadTarget({ scope: 'feed', feedId: feed.feed_id, folderId: null, name: feed.title, search: '', savedOnly: false }); } },
        { id: 'move-feed', label: t('폴더 옮기기…', "Move to folder…"), run: () => { setMoveError(null); setMoveTarget(feed); } },
        { id: 'updates', label: feed.paused_at ? t('업데이트 다시 받기', "Resume updates") : t('업데이트 중지', "Pause updates"), separator: true, run: () => handleToggleFeedUpdates(feed) },
        { id: 'unsubscribe', label: t('구독 취소…', "Unsubscribe…"), danger: true, run: () => handleUnsubscribe(feed.id, feed.title) });
    } else if (folder) {
      items.push({ id: 'open-folder', label: t('폴더 글 보기', "View folder articles"), run: () => openScope('folder', folder.id) },
        { id: 'mark-folder', label: t('폴더 모두 읽음', "Mark folder as read"), run: () => { setMarkReadError(null); setMarkReadTarget({ scope: 'folder', folderId: folder.id, feedId: null, name: folder.name, search: '', savedOnly: false }); } },
        { id: 'delete-folder', label: t('폴더 삭제…', "Delete folder…"), danger: true, separator: true, run: () => handleDeleteFolder(folder.id) });
    }
    // 글 메뉴는 원문 열기와 링크 복사를 위에서 이미 넣었다.
    const url = target.link || (article ? null : feed?.html_url);
    if (url) items.push({ id: 'open-original', label: t('원문 새 탭에서 열기', "Open original in new tab"), separator: true, run: () => { window.open(url, '_blank', 'noopener,noreferrer'); } },
      { id: 'copy-link', label: t('링크 복사', "Copy link"), run: () => handleCopyLink(url) });
    if (!article && !feed && !folder) items.push({ id: 'all', label: t('전체 글 보기', "View all articles"), run: () => openScope('all') },
      { id: 'refresh', label: t('피드 새로고침', "Refresh feeds"), run: handleRefreshFeeds }, { id: 'add', label: t('피드 추가', "Add feed"), run: () => openMobileDiscover() });
    return items;
  };

  return (
    <>
      <DesktopContextMenu enabled touch={isMobile} actions={contextActions} heading={(target) => {
        const article = target.articleId ? articleCache.current.get(target.articleId) : null;
        if (article) return { title: article.title.replace(/^(?:RT by|R to) @[a-z\d_]{1,15}:\s*/i, ''), detail: article.feed_title };
        const feed = target.feedId ? subscriptions.find((sub) => sub.feed_id === target.feedId) : null;
        if (feed) return { title: feed.title };
        const folder = target.folderId ? folders.find((item) => item.id === target.folderId) : null;
        return folder ? { title: folder.name } : null;
      }} />
      {shareFromList?.accountId === user.id && <ArticleShareMenu article={shareFromList.article} isDark={isDark} isMobile={isMobile}
        onClose={() => setShareFromList(null)} onCopyLink={() => handleCopyLink(shareFromList.article.url)} onNotice={setNotice} />}
      <ResizableWorkspace
        key={user.id}
        userId={user.id}
        isDark={isDark}
        inactive={isMobile && mobileSidebarOpen}
        mobileReaderOpen={isMobile && Boolean(selectedArticle)}
        listRef={articleListRef}
        onClearSelection={selectedArticleId ? closeReader : undefined}
        sidebar={
          <Sidebar
            user={user}
            folders={folders}
            subscriptions={subscriptions}
            counts={counts}
            unreadOnly={unreadOnly}
            libraryTab={desktopLibraryTab}
            activeScope={activeScope}
            activeFolderId={activeFolderId}
            activeFeedId={activeFeedId}
            onSelectScope={handleSelectDesktopScope}
            onSelectLibraryTab={handleSelectDesktopTab}
            onOpenDiscover={(tab = 'curated') => {
              setDiscoverTab(tab);
              setDiscoverOpen(true);
            }}
            onCreateFolder={handleCreateFolder}
            onDeleteFolder={handleDeleteFolder}
            onUnsubscribe={handleUnsubscribe}
            onToggleUpdates={handleToggleFeedUpdates}
            onLogout={handleLogout}
            isDark={isDark}
            mobileOpen={false}
            onCloseMobile={() => setMobileSidebarOpen(false)}
          />
        }
        header={
          <>
          <div className="lg:hidden"><MobileHeader hidden={chromeHidden} title={headerInfo.title.replace(/\s*\([^)]*\)/g, '')} search={searchQuery} onSearch={setSearchQuery} onCommitSearch={commitSearch} onBack={() => setMobileSidebarOpen(true)} onAdd={() => openMobileDiscover()} {...mobileSettings} /></div>
          <div className="hidden lg:block"><HeaderBar
            sort={articleSort}
            onToggleSort={() => setArticleSort((sort) => sort === 'newest' ? 'oldest' : 'newest')}
            accountId={user.id}
            onManageArticleBlocks={onManageArticleBlocks}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            onCommitSearch={commitSearch}
            layout={layout}
            onChangeLayout={handleChangeLayout}
            theme={themePreference}
            onChangeTheme={handleChangeTheme}
            onRefresh={handleRefreshFeeds}
            refreshing={refreshingFeeds}
            syncing={backgroundSyncs > 0}
            onMarkAllRead={handleMarkAllRead}
            onOpenMobileSidebar={() => setMobileSidebarOpen(true)}
            markReadOnScroll={markReadOnScroll}
            onChangeMarkReadOnScroll={handleChangeMarkReadOnScroll}
            autoRefreshMinutes={autoRefreshMinutes}
            onChangeAutoRefreshMinutes={handleChangeAutoRefreshMinutes}
          /></div>
          </>
        }
        reader={
          <ErrorBoundary fallbackTitle={t("본문을 표시하는 중 오류가 발생했습니다", "Could not display the article")} onReset={() => { setXPostTarget(null); setXProfileTarget(null); setSelectedArticleId(null); }}>
            {/* 컴퓨터에서는 X 글·프로필이 글 자리를 차지한다. 휴대폰에서는 앞 화면을 그대로 둔 채(inert) 위에 쌓아,
                뒤로 밀 때 목록이 아니라 바로 앞 화면이 드러나게 한다(swipeBack의 readerScene). 칸 순서는 늘 같아 앞 화면이 다시 그려지지 않는다. */}
            {(isMobile || !(xProfileOpen || xPostOpen)) && <div className="contents" inert={xProfileOpen || xPostOpen || undefined}><ArticleDrawer
              key={selectedArticle?.id || 'empty-reader'}
              article={selectedArticle}
              resources={articleResources}
              accountId={user.id}
              onClose={closeReader}
              onOpenXPost={(url, hint) => selectedArticle && handleOpenXPost(selectedArticle, url, hint)}
              onToggleRead={handleToggleRead}
              onToggleSaved={handleToggleSaved}
              onUpdateArticleFields={handleUpdateArticleFields}
              viewMode={selectedViewMode}
              onChangeViewMode={(mode) => selectedArticle && handleChangeViewMode(selectedArticle.feed_id, mode)}
              opensDirectly={Boolean(selectedArticle && readDirect(selectedArticle.feed_id))}
              summarizeOnOpen={Boolean(selectedArticle && summarizeArticleId === selectedArticle.id)}
              onTranslateOnOpen={selectedArticle && translateArticleId === selectedArticle.id ? consumeTranslationRequest : undefined}
              onOpenDirectly={() => selectedArticle && handleOpenDirectly(selectedArticle)}
              onNavigateRelative={handleNavigateRelative}
              onCopyLink={(article) => handleCopyLink(article.url)}
              onNotice={setNotice}
              onLeaveForOriginal={() => saveResumePoint(true)}
              shareShortcutActive={!(xProfileOpen || xPostOpen)}
              hasPrev={Boolean(articleNeighbors.prev)}
              hasNext={Boolean(articleNeighbors.next)}
              isDark={isDark}
            /></div>}
            {xPostTarget && xPostOpen && (isMobile || !xProfileOpen) && <div className="contents" inert={xProfileOpen || undefined}><XPostPanel key={`${xPostTarget.articleId}:${xPostTarget.url}`} accountId={user.id} source={selectedArticle!} target={xPostTarget} onBack={() => setXPostTarget(null)} onNotice={setNotice} isDark={isDark} active={!xProfileOpen} /></div>}
            {xProfileTarget && xProfileOpen && <XProfilePanel key={xProfileTarget.url} accountId={user.id} source={selectedArticle!} target={xProfileTarget} onBack={() => setXProfileTarget(null)} onNotice={setNotice} isDark={isDark} />}
          </ErrorBoundary>
        }
        footer={
          <footer
            className={`hidden lg:flex shrink-0 flex-wrap gap-2 items-center justify-between px-8 py-2 border-t text-[11px] ${
              isDark
                ? 'bg-slate-950 border-slate-900 text-slate-500'
                : 'bg-white border-slate-200 text-slate-400'
            }`}
          >
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span>
                <strong className="text-slate-400">↑ / ↓</strong>{t("이전·다음 아티클", "Previous / next article")}
              </span>
              <span>
                <strong className="text-slate-400">M</strong>{t("읽음/안읽음 토글", "Toggle read status")}
              </span>
              <span>
                <strong className="text-slate-400">S</strong>{t("나중에 읽기 북마크", "Toggle bookmark")}
              </span>
              <span>
                <strong className="text-slate-400">R</strong>{t("피드 새로고침", "Refresh feeds")}
              </span>
              <span>
                <strong className="text-slate-400">A</strong>{t("모두 읽음", "Mark all as read")}
              </span>
              <span>
                <strong className="text-slate-400">Q / W</strong>{t("선택 글 위·아래 모두 읽음", "Mark articles above / below as read")}
              </span>
              <span>
                <strong className="text-slate-400">C</strong>{t("링크 복사", "Copy link")}
              </span>
              <span>
                <strong className="text-slate-400">H</strong>{t("글 공유", "Share article")}
              </span>
              <span>
                <strong className="text-slate-400">O</strong>{t("원문 열기", "Open original")}
              </span>
              <span>
                <strong className="text-slate-400">ESC</strong>{t("리더 뷰 닫기", "Close reader")}
              </span>
            </div>
          </footer>
        }
      >
        {(filterAllFeeds || articleBlocks.some((rule) => rule.enabled)) && <div className="feedex-block-bar" role="group" aria-label={t("글 필터", "Article filters")}>
          {filterAllFeeds && <button type="button" className="feedex-filter-chip" data-active={excludedSubscriptionCount > 0 || undefined} onClick={() => setFeedExclusionsOpen(true)}>
            <Filter size={15} aria-hidden="true" /><span>{t("필터", "Filter")}</span>{excludedSubscriptionCount > 0 && <span className="feedex-filter-count" aria-label={t(`${excludedSubscriptionCount}개`, `${excludedSubscriptionCount} excluded`)}>{excludedSubscriptionCount}</span>}
          </button>}
          {articleBlocks.some(rule => rule.enabled) && (
            <BlockedArticlesChip blockedCount={blockedArticles.length} onManage={onManageArticleBlocks} />
          )}
        </div>}
        {filterAllFeeds && excludedFeedIds.length > 0 && !articles.length && !loadingArticles && !loadingBootstrap ? <div className="feedex-block-empty"><p>{t("표시할 글이 없습니다.", "No articles to show.")}</p><button type="button" onClick={() => setFeedExclusionsOpen(true)}>{t("제외한 피드 변경", "Change excluded feeds")}</button></div> : !showBlockedArticles && blockedArticles.length > 0 && !visibleArticles.length && !loadingArticles && !loadingBootstrap && !(hasMoreArticles && (loadingMoreArticles || autoMoreCount.current < 3)) ? <div className="feedex-block-empty"><p>{t("이 페이지의 글이 모두 차단 규칙에 해당합니다.", "Block rules matched every article on this page.")}</p><p>{t("차단 규칙을 바꾸거나 이전 글을 더 불러올 수 있습니다.", "Change the block rules or load older articles.")}</p><button type="button" onClick={onManageArticleBlocks}>{t(`차단 규칙 보기 (${blockedArticles.length}개 숨김)`, `View block rules (${blockedArticles.length} hidden)`)}</button></div> : (
          <ErrorBoundary fallbackTitle={t("글 목록을 표시하는 중 오류가 발생했습니다", "Could not display the article list")} onReset={() => void fetchArticles()}>
            <ArticleList
              accountId={user.id}
              onUpdateArticleFields={handleUpdateArticleFields}
              onPrepareArticle={handlePrepareArticle}
              articles={listedArticles}
              layout={layout}
              selectedArticleId={selectedArticleId}
              onSelectArticle={handleSelectArticle}
              onOpenXPost={desktopArticleLinks ? handleOpenXPost : undefined}
              blockedArticleIds={blockedArticleIds}
              onToggleRead={handleToggleRead}
              onToggleSaved={handleToggleSaved}
              onOpenDiscover={() => {
                setDiscoverTab('curated');
                setDiscoverOpen(true);
              }}
              isDark={isDark}
              loading={loadingArticles || loadingBootstrap || (!showBlockedArticles && !visibleArticles.length && hasMoreArticles && (loadingMoreArticles || autoMoreCount.current < 3))}
              hasSubscriptions={subscriptions.length > 0}
              retainReadRows={retainReadRows}
              publicationFor={retainReadRows && !committedSearch ? (article) => unreadSession.publicationFor(article) : undefined}
              timeline={xTimeline}
            />
          </ErrorBoundary>
        )}
        {hasMoreArticles && articles.length > 0 && !loadingArticles && !loadingBootstrap && (
          <LoadMoreArticles
            auto={visibleArticles.length > 0}
            loading={loadingMoreArticles}
            isDark={isDark}
            onLoadMore={loadMoreArticles}
          />
        )}
      </ResizableWorkspace>
      {feedExclusionsOpen && <FeedExclusionsDialog key={user.id} subscriptions={subscriptions} folders={folders} excluded={excludedFeedIds} onClose={() => setFeedExclusionsOpen(false)} onSave={async ids => {
        await saveFeedExclusions(ids);
        if (filterAllFeeds) {
          suppressScrollRead(articleListRef.current);
          forgetListAnchor(); pendingScroll.current = 0; articleListRef.current?.scrollTo({ top: 0 });
          if (selectedArticle && ids.includes(selectedArticle.feed_id)) setSelectedArticleId(null);
        }
      }} />}
      {renameFeed?.accountId === user.id && <RenameFeedDialog key={`${user.id}:${renameFeed.feed.id}`} feed={renameFeed.feed} isDark={isDark} onClose={() => setRenameFeed(null)} onRenamed={async value => {
        const feedId = renameFeed.feed.feed_id;
        const renamed = (sub: SubscriptionItem) => sub.feed_id === feedId ? { ...sub, title: value.title, custom_title: value.customTitle } : sub;
        setSubscriptions(previous => previous.map(renamed));
        setArticles(previous => previous.map(article => article.feed_id === feedId ? { ...article, feed_title: value.title } : article));
        for (const [id, article] of articleCache.current) if (article.feed_id === feedId) articleCache.current.set(id, { ...article, feed_title: value.title });
        readerCache?.updateBootstrap(data => ({ ...data, subscriptions: data.subscriptions.map(renamed) }));
        readerCache?.touch(); await fetchBootstrap(); await fetchArticles(); setNotice(t('피드 이름을 저장했어요.', "Feed name saved."));
      }} />}
      {historyFeed?.accountId === user.id && <FeedHistoryDialog key={`${user.id}:${historyFeed.feed.feed_id}`} feed={historyFeed.feed} isDark={isDark} onClose={() => setHistoryFeed(null)} onChanged={async () => { readerCache?.touch(); await Promise.all([fetchBootstrap(), fetchArticles()]); }} />}
      {builderEditor?.accountId === user.id && <RssBuilderEditor key={`${user.id}:${builderEditor.id}`} builderId={builderEditor.id} folders={folders} isDark={isDark} onClose={() => setBuilderEditor(null)} onSaved={async () => { readerCache?.touch(); await Promise.all([fetchBootstrap(), fetchArticles()]); }} />}
      {blockDialog?.accountId === user.id && <ArticleBlockDialog key={`${user.id}:${blockDialog.article?.id || 'manage'}`} accountId={user.id} article={blockDialog.article} articles={blockPreviewArticles} subscriptions={subscriptions} onClose={() => setBlockDialog(null)} onApplied={() => setNotice(t('차단 규칙을 저장했어요.', "Block rule saved."))} />}

      {isMobile && <div className="feedex-mobile-library-host" data-open={mobileSidebarOpen || undefined}><MobileLibrary visible={mobileSidebarOpen} user={user} folders={folders} subscriptions={subscriptions} counts={counts} countTab={mobileTab} onChangeCountTab={applyMobileFilter} onSelectTab={selectMobileTab} onSelectFolder={(id) => { handleSelectScope('folder', id); setMobileSidebarOpen(false); }} onSelectFeed={(id) => { handleSelectScope('feed', null, id); setMobileSidebarOpen(false); }} onSearchArticles={(query) => { selectMobileTab(mobileTab); setSearchQuery(query); commitSearch(query); }} onAdd={() => openMobileDiscover()} onAddSlap={() => openMobileDiscover('slap')} onRefresh={handleRefreshFeeds} refreshing={refreshingFeeds} syncing={backgroundSyncs > 0} onCreateFolder={handleCreateFolder} onDeleteFolder={handleDeleteFolder} onUnsubscribe={handleUnsubscribe} onToggleUpdates={handleToggleFeedUpdates} onLogout={handleLogout} {...mobileSettings} /></div>}
      {isMobile && !selectedArticle && <PullRefreshIndicator distance={pullDistance} refreshing={refreshingFeeds} />}
      {!mobileSidebarOpen && !selectedArticle && <MobileDock hidden={chromeHidden} active={mobileTab} onSelect={filterMobileList} onRefresh={handleRefreshFeeds} refreshing={refreshingFeeds} syncing={backgroundSyncs > 0} onMarkAllRead={handleMarkAllRead} onAdd={() => openMobileDiscover()} />}

      {markReadTarget && (
        <MarkAllReadDialog
          scopeName={markReadTarget.name}
          search={markReadTarget.search}
          savedOnly={markReadTarget.savedOnly}
          side={markReadTarget.edge?.side}
          focusConfirm={markReadTarget.keyboard}
          isDark={isDark}
          busy={markingAllRead}
          error={markReadError}
          onCancel={() => { if (!markingAllRead) setMarkReadTarget(null); }}
          onConfirm={confirmMarkAllRead}
        />
      )}

      {moveTarget && (
        <MoveFeedDialog
          feedTitle={moveTarget.title}
          folders={folders}
          currentFolderId={moveTarget.folder_id ?? null}
          isDark={isDark}
          busy={movingFeed}
          error={moveError}
          onCancel={() => { if (!movingFeed) setMoveTarget(null); }}
          onMove={confirmMoveFeed}
        />
      )}

      {directConfirm && (
        <ConfirmDialog
          title={t('원문을 어떻게 열까요?', 'How should the original open?')}
          confirmLabel={t('항상 원문으로 열기', 'Always open the original')}
          alternative={{ label: t('이번만 열기', 'Open just once'), onClick: () => confirmOpenDirectly(false) }}
          isDark={isDark}
          busy={false}
          error={null}
          onCancel={() => setDirectConfirm(null)}
          onConfirm={() => confirmOpenDirectly(true)}
        >
          <p>{directKey(directConfirm.feed_id) === 'x-accounts'
            ? t('‘항상’을 선택하면 앞으로 X 계정 피드의 글은 원문에서 바로 열려요.', 'Choose “Always” to open future posts from X account feeds on X.')
            : t('‘항상’을 선택하면 앞으로 이 피드의 글은 원문에서 바로 열려요.', 'Choose “Always” to open future articles from this feed on the original site.')}</p>
          {/* 되돌릴 때 고를 메뉴 이름은 눈에 띄게 굵게 쓴다. */}
          <p className="mt-2">{desktopArticleLinks
            ? <>{t('되돌리려면 목록에서 글을 우클릭해 ', 'To undo, right-click an article in the list and choose ')}<strong className="font-semibold">{t('‘앱에서 열기’', '“Open in FeedEx”')}</strong>{t('를 고르세요.', '.')}</>
            : <>{t('되돌리려면 글을 길게 눌러 ', 'To undo, long-press an article and choose ')}<strong className="font-semibold">{t('‘앱에서 열기’', '“Open in FeedEx”')}</strong>{t('를 고르세요.', '.')}</>}</p>
        </ConfirmDialog>
      )}
      {deleteTarget && (
        <ConfirmDialog
          title={deleteTarget.kind === 'folder' ? t('폴더를 삭제할까요?', "Delete this folder?") : t('구독을 취소할까요?', "Unsubscribe from this feed?")}
          confirmLabel={deleteTarget.kind === 'folder' ? t('폴더 삭제', "Delete folder") : t('구독 취소', "Unsubscribe")}
          busyLabel={t("삭제 중…", "Deleting…")}
          tone="danger"
          isDark={isDark}
          busy={deleting}
          error={deleteError}
          onCancel={() => { if (!deleting) setDeleteTarget(null); }}
          onConfirm={confirmDelete}
        >
          {deleteTarget.kind === 'folder' ? (
            isEnglish() ? <p>Delete the folder <strong>{deleteTarget.name}</strong>? Its feeds will stay subscribed and move out of the folder.</p> :
            <p><strong>{deleteTarget.name}</strong> 폴더를 삭제합니다. 안에 있던 피드 {subscriptions.filter((sub) => sub.folder_id === deleteTarget.id).length}개는 구독을 유지한 채 미분류로 옮겨집니다.</p>
          ) : (
            isEnglish() ? <p>Remove <strong>{deleteTarget.name}</strong> from your feeds? If you subscribe again, your articles, read status and bookmarks will be restored.</p> :
            <p><strong>{deleteTarget.name}</strong> 피드를 목록에서 뺍니다. 나중에 다시 구독하면 지금까지의 글과 읽음·저장 기록이 그대로 돌아옵니다.</p>
          )}
        </ConfirmDialog>
      )}

      {notice && <div className="feedex-notice" data-native={inNativeApp() || undefined} role="status" aria-live="polite">{notice}</div>}

      {/* 새 버전을 찾았지만 읽는 중이라 미뤘을 때. 누르면 보던 자리를 남기고 바로 새 버전으로 바꾼다. */}
      {appUpdate && (
        <button
          type="button"
          onClick={() => appUpdate()}
          className="feedex-app-update fixed left-1/2 z-[60] -translate-x-1/2 bottom-[calc(env(safe-area-inset-bottom)+5.5rem)] lg:bottom-12 inline-flex items-center gap-2 rounded-full bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-emerald-900/20 hover:bg-emerald-700 cursor-pointer"
        >
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
          {t('새 버전 적용', 'Update now')}
        </button>
      )}

      {/* 피드 찾기 / 피드 추가 / OPML 창 */}
      <DiscoverModal
        isOpen={discoverOpen}
        initialTab={discoverTab}
        onClose={() => setDiscoverOpen(false)}
        curatedFeeds={curatedFeeds}
        folders={folders}
        subscriptions={subscriptions}
        onSubscribed={async () => {
          readerCache?.touch();
          await Promise.all([fetchBootstrap(), fetchArticles()]);
        }}
        onOpenScope={(scope, id) => {
          if (scope === 'folder') handleSelectScope('folder', id);
          else handleSelectScope('feed', null, id);
        }}
        onUnsubscribe={async (subscriptionId) => {
          // Slap 창 안에서 바로 확인을 받으므로 삭제 확인 창을 거치지 않는다.
          const feedId = subscriptions.find((sub) => sub.id === subscriptionId)?.feed_id;
          readerCache?.touch();
          await apiRequest(`/api/subscriptions/${subscriptionId}`, { method: 'DELETE' });
          readerCache?.touch();
          if (activeScope === 'feed' && feedId && activeFeedId === feedId) handleSelectScope('all', null, null);
          await Promise.all([fetchBootstrap(), fetchArticles()]);
        }}
        isDark={isDark}
      />
    </>
  );
};
