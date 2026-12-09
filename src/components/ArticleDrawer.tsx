import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { rememberClosingReader } from '../client/swipeBack';
import {
  ArrowLeft,
  Bookmark,
  CheckCircle2,
  Circle,
  Sparkles,
  BookOpen,
  ExternalLink,
  ZoomIn,
  ZoomOut,
  ChevronLeft,
  ChevronRight,
  Globe,
  Loader2,
  RefreshCw,
  Rss,
  ChevronDown,
  MoreHorizontal,
  Share2,
  Link2,
  RotateCw,
  X,
  Languages,
} from 'lucide-react';
import {
  apiRequest,
  formatRelativeTime,
  type ArticleItem,
  type ArticleViewMode as ViewMode,
} from '../client/api';
import { useCopyTheme } from '../client/copyTheme';
import { useTextSize } from '../client/textSize';
import { useMobileViewport, useScrollChrome, framedCopy } from '../client/mobile';
import { useStatusBarTap } from '../client/statusBarTap';
import { sanitizeReaderMarkup } from '../client/articleMarkup';
import { isCurrentSummary } from '../shared/aiSummary';
import { ArticleShareMenu } from './ArticleShareMenu';
import { SHARE_ARTICLE_EVENT } from '../client/frameKeys';
import { dropArticleChrome, titleKey } from '../shared/articleChrome';
import { bindWebPager } from '../client/webPager';
import { leavesForOriginal, mobileOriginalArticle, opensOriginalSeparately } from '../client/originalWindow';
import { articleTableLabel, prefersMobileTableCopy, wrapArticleTables } from '../client/articleTables';
import type { ArticleResources, WebResult } from '../client/articleResources';
import { readFeedPreference, saveFeedPreference } from '../client/devicePreferences';
import { WebLabel, WebStatusBar } from './WebStatusBar';
import { htmlToText, openInDeepL } from '../client/deeplWeb';
import { TextSizeControl } from './ReadingSettings';
import { useOutsideDismiss } from '../client/outsideDismiss';
import { publicCoinDeskArticle, publicDeviceArticle } from '../shared/publicWebPage';
import { isSlapMessageUrl, slapSharedUrl, slapWebsiteTitle } from '../shared/slapFeed';
import { readerPageKind } from '../shared/readerPageKind';
import { extractSlapThreadLabel, upgradeSlapMarkup } from '../client/slapMarkup';
import { SlapLogo } from './SlapLogo';
import { SlapAvatar } from './SlapAvatar';
import { isXStatusUrl } from '../shared/xFeed';
import { xThreadPreview } from '../client/xThreadPreview';
import { retryChallenged } from '../client/publicWebCopy';
import { useXPostFrame, useXReadingCarry, useYouTubeCopyFrame, type XQuoteHint } from '../client/xPostFrame';
import { youtubeEmbedSrc } from '../shared/youtubeEmbed';
import { bindArticleImages, bodyShowsImage } from '../client/articleImages';
import { shownThumbnail } from '../client/thumbnails';
import { inNativeApp, nativeArticleText, nativeBridge, nativeFeatures, useNativeArticle } from '../client/nativeApp';
import { t, locale } from '../shared/i18n';

const VIEW_MODES = [
  { id: 'feed', label: t('피드', 'Feed'), title: t('피드 본문 — RSS에 담긴 내용', 'Feed text — what the RSS feed contains'), Icon: Rss },
  { id: 'reader', label: t('리더', 'Reader'), title: t('전체 본문 — 원문에서 본문만 깔끔하게', 'Full text — just the article from the original'), Icon: BookOpen },
  { id: 'web', label: t('웹', 'Web'), title: t('웹 페이지 — 원본 사이트 그대로', 'Web page — the original site as is'), Icon: Globe },
] as const;
/** 보기 방식 오른쪽의 바로 열기. 앱 안에서 보지 않고 원문 페이지를 바로 연다(4Pillars처럼). */
const DIRECT_OPTION = { label: t('원문', 'Site'), title: t('원문 열기 옵션', 'Original page options'),
  onTitle: t('원문 바로 열기 켜짐 — 다른 보기를 고르면 꺼져요', 'Open directly is on — choose another view to turn it off'), Icon: ExternalLink };

// 웹 보기 확대 단계는 브라우저와 같다. 프레임 안 페이지는 다른 출처라서 바깥에서
// 크기를 바꾼다: (영역 크기 ÷ 배율)로 배치한 뒤 scale(배율)을 건다.
// 알맞은 배율은 화면에 따라 다르므로 기기마다 기억한다.
const WEB_ZOOM_STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5];
const frameScaleStyle = (scale: number): React.CSSProperties => ({ width: `${100 / scale}%`, height: `${100 / scale}%`, transform: `scale(${scale})`, transformOrigin: '0 0' });
// 세로 스크롤 막대가 자리를 차지하는 브라우저에서도 옆으로 넘치지 않게 그만큼 넓게 배치한다.
const FRAME_SCROLLBAR = 20;
/**
 * 폭을 고정한 사이트(viewport width=1080 등)는 칸보다 좁게 배치되면 옆으로 넘친다. 프레임 안 페이지는 앱이 고칠 수
 * 없으므로, 사이트가 밝힌 폭으로 배치한 뒤 칸에 맞게 줄인다. 휴대폰 브라우저가 이 값을 따르는 것과 같다.
 * 휴대폰에서는 같은 사이트가 스스로 맞추는 화면을 보내기도 해서 서버가 받은 폭을 쓰지 않는다.
 */
export function fixedLayoutFit(layoutWidth: number | undefined, paneWidth: number, userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent): number {
  if (!layoutWidth || !paneWidth || /iPhone|iPod|Android.*Mobile/i.test(userAgent)) return 1;
  return Math.min(1, paneWidth / (layoutWidth + FRAME_SCROLLBAR));
}
/** 휴대폰 웹 보기 위쪽의 상태 줄 높이. index.css의 --feedex-web-status-height와 같아야 한다. */
const WEB_STATUS_HEIGHT = 28;
/** 휴대폰 하단 막대가 사이트 아래쪽을 가리는 높이. 사본은 이만큼 끝에 여백을 둔다. */
const WEB_DOCK_SPACE = 110;
/** 원문에서 넓은 표의 끝 열까지 배치할 수 있도록 확보하는 최소 폭. */
const ORIGINAL_TABLE_WIDTH = 600;
/** 프레임 안 사이트 위로 꺼낸 막대가 다시 접히기 전까지 머무는 시간. */
const PEEK_MS = 4000;
// 사이트 프레임이 다 불러왔다고 알리지 않아도 이만큼 기다린 뒤에는 보여 준다. 광고나 끝나지 않는 요청이 있는 사이트가 있다.
// 한경·AI타임스 기사는 1~2초 안에 다 불러온다.
const FRAME_WAIT_MS = 4000;
/** X 글 완성본이 다 그려지기를 기다리며 미리보기를 덮어 두는 최대 시간. 이미지가 멈춰도 이 뒤에는 완성본을 보여 준다. */
const PREVIEW_HOLD_MS = 3000;
// X 대화를 처음에 받지 못하면 이 간격으로 다시 받는다. 공개 미러는 요청 한도로 30초쯤 쉬거나 몇 초 느릴 때가 많아서,
// 한 번만 다시 보고 포기하면 '다시 시도'를 눌러야 열렸다. 그동안 미리보기에는 불러오는 중이라고 둔다.
const X_RETRY_DELAYS = [1500, 4000, 8000];

type WebCopyState = Partial<Omit<WebResult, 'html'>> & { articleId: string; html: string | null; error?: string; fitting?: boolean; retrying?: boolean };


function loadWebZoom(account: string, feed: string): number {
  try {
    const saved = Number(readFeedPreference(account, feed).zoom);
    return WEB_ZOOM_STEPS.includes(saved) ? saved : 1;
  } catch {
    return 1;
  }
}

// 본문을 HTML로 넣으므로, 바뀔 때마다 그 자리에서 이미지를 보정한다.
function ArticleBody({ html, base, title, className, style, onOpenXPost, onOpenSharedUrl, xThread = false, slapFeed = false, slapInlineUrl, slapInlineText, slapWebsiteUrl }: { html: string; base: string; title?: string; className: string; style: React.CSSProperties; onOpenXPost?: (url: string, hint?: XQuoteHint) => void; onOpenSharedUrl?: (url: string) => boolean; xThread?: boolean; slapFeed?: boolean; slapInlineUrl?: string | null; slapInlineText?: string; slapWebsiteUrl?: string | null }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!ref.current) return;
    // 저장된 예전 본문도 검사한 노드만 붙인다. 외부 HTML 문자열을 화면에서 다시 해석하지 않는다.
    const content = sanitizeReaderMarkup(html, base, xThread, slapFeed);
    ref.current.replaceChildren(...(content ? [content] : []));
    if (slapFeed) upgradeSlapMarkup(ref.current, slapInlineUrl, slapInlineText, slapWebsiteUrl);
    if (title) dropArticleChrome(ref.current, [titleKey(title)]);
    wrapArticleTables(ref.current, articleTableLabel());
    return bindArticleImages(ref.current, base);
  }, [html, base, title, xThread, slapFeed, slapInlineUrl, slapInlineText, slapWebsiteUrl]);
  return <div ref={ref} style={style} className={className} onClick={(event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const target = event.target as Element;
    const link = target.closest('a[href]') as HTMLAnchorElement | null;
    const slapCard = slapFeed ? (target.closest('[data-slap-card-url]') as HTMLElement | null) : null;
    if (onOpenXPost && link) {
      const match = /^https?:\/\/(?:(?:www\.|mobile\.)?(?:twitter\.com|x\.com)|[^/]+)\/([a-z\d_]{1,15})\/status\/(\d{1,20})(?:[/?#]|$)/i.exec(link.href);
      if (match) {
        event.preventDefault();
        const normalized = `https://x.com/${match[1]}/status/${match[2]}`;
        if (onOpenSharedUrl) {
          onOpenSharedUrl(normalized);
          return;
        }
        const q = link.closest('.quote, blockquote');
        let text = '';
        if (q) {
          const c = q.cloneNode(true) as Element;
          c.querySelector('b')?.remove();
          c.querySelector('cite')?.remove();
          c.querySelector('footer')?.remove();
          c.querySelectorAll('img').forEach((i) => i.remove());
          c.querySelectorAll('br').forEach((b) => b.replaceWith('\u2028'));
          text = (c.textContent || '').replace(/[ \t]*[\r\n]+[ \t]*/g, '\n').replace(/[ \t]*\u2028[ \t]*/g, '\n').trim();
        }
        onOpenXPost(normalized, text ? { text } : undefined);
        return;
      }
    }
    if (slapFeed && onOpenSharedUrl) {
      const candidate = link?.href || slapCard?.dataset.slapCardUrl || '';
      if (candidate && (/^https?:/i.test(candidate)) && (slapCard || link)) {
        // Slap 카드나 공유 링크를 누르면 가능한 경우 앱 안에서 바로 원문 보기로 연다.
        if (onOpenSharedUrl(candidate)) {
          event.preventDefault();
          return;
        }
      }
    }
    if (slapCard && !link && slapCard.dataset.slapCardUrl) {
      window.open(slapCard.dataset.slapCardUrl, '_blank', 'noopener,noreferrer');
    }
  }} />;
}

/**
 * 웹 페이지를 다 불러올 때까지 보이는 자리. 피드 요약을 먼저 보여 주면 요약만 있는 사이트는
 * 짧은 글이 떴다가 다른 화면으로 바뀐다. 앱 테마와 같은 바탕을 써서 다크 모드에서 흰 화면이 번쩍이지 않게 한다.
 * 무엇을 하는 중인지는 위 막대가 알린다.
 */
export function WebLoading({ overlay = false }: { overlay?: boolean }) {
  return <div data-web-loading className={`${overlay ? 'absolute inset-0 z-10' : 'flex-1 min-h-0'} flex items-center justify-center feedex-web-frame`}>
    <Loader2 className="h-6 w-6 animate-spin text-slate-400" aria-hidden="true" />
  </div>;
}

/**
 * 프레임 안 사이트는 자기 터치를 그대로 쓰지만, iOS에서는 사이트가 쓰지 않는 옆으로 끌기가
 * 이 페이저로 넘어온다. 사이트가 밀리면 투명한 왼쪽 페이지를 통해 아래 목록이 바로 보인다.
 * 평소에는 밀기가 끝난 뒤 닫고, 웹뷰가 종료 알림을 놓쳐도 뒤로 가기 위치에 오래 머무르지 않는다.
 */
export function WebPager({ enabled, onBack, closes = true, children }: { enabled: boolean; onBack: () => void; closes?: boolean; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null), back = useRef(onBack), closing = useRef(closes);
  back.current = onBack; closing.current = closes;
  useLayoutEffect(() => {
    const pager = ref.current;
    if (!enabled || !pager) return;
    return bindWebPager(pager, () => back.current(), () => closing.current);
  }, [enabled]);
  if (!enabled) return <>{children}</>;
  return <div ref={ref} className="feedex-web-pager">
    <div className="feedex-web-pager-back" aria-hidden="true" />
    {children}
  </div>;
}

interface ArticleDrawerProps {
  accountId?: string;
  resources?: ArticleResources | null;
  article: ArticleItem | null;
  onClose: () => void;
  onOpenXPost?: (url: string, hint?: XQuoteHint) => void;
  onToggleRead: (article: ArticleItem) => void;
  onToggleSaved: (article: ArticleItem) => void;
  onUpdateArticleFields: (
    articleId: string,
    fields: Partial<ArticleItem>
  ) => void;
  // 이 글의 피드에 기억된 본문 보기.
  viewMode: ViewMode;
  onChangeViewMode: (mode: ViewMode) => void;
  /** 이 피드의 글을 목록에서 누르면 원문 페이지를 바로 여는지. */
  opensDirectly?: boolean;
  /** 원문을 이번만 열지 다음에도 바로 열지 묻는다. */
  onOpenDirectly?: () => void;
  /** 열자마자 AI 요약을 펼친다(길게 누르기 메뉴의 '요약'). */
  summarizeOnOpen?: boolean;
  /** 목록에서 번역으로 열면 본문 번역을 시작하고 요청을 비운다. */
  onTranslateOnOpen?: () => void;
  onNavigateRelative: (direction: 'prev' | 'next') => void;
  onCopyLink: (article: ArticleItem) => void;
  // 화면 아래에 잠깐 띄우는 안내.
  onNotice: (message: string) => void;
  // 이 창에서 원문으로 넘어가기 직전. 돌아왔을 때 보던 자리를 되살리도록 남긴다.
  onLeaveForOriginal?: () => void;
  /** X 글·프로필처럼 위에 다른 화면이 겹치지 않아 H 공유 단축키를 받을지. */
  shareShortcutActive?: boolean;
  hasPrev: boolean;
  hasNext: boolean;
  isDark: boolean;
}

// 웹 보기 상단 안내: [전체 문구, 좁은 칸용 짧은 문구]
function webCopyNotice(xWaiting: boolean, xFailed: boolean, copy: WebCopyState | null): [string, string] {
  if (copy?.retrying && (xWaiting || copy.thread)) return [t('X 원글과 댓글을 다시 불러오는 중이에요.', 'Reloading the X post and replies.'), t('X 대화를 다시 불러오는 중', 'Reloading X conversation')];
  if (copy?.partial) return [t('공개 미러에서 원글을 받지 못했어요.', 'The public mirror did not return the parent post.'), t('원글을 받지 못했어요', 'Parent post missing')];
  if (xWaiting && xFailed) return [t('공개 미러에서 댓글을 받지 못했어요. 먼저 받은 글만 보여드려요.', 'The public mirror did not return replies. Showing the post that arrived first.'), t('댓글을 받지 못했어요', 'Replies missing')];
  if (xWaiting || copy?.thread) return [t('공개 미러(Nitter)에서 받은 X 글과 댓글이에요. 로그인한 상태로 보려면 X에서 여세요.', 'This X post and its replies come from a public mirror (Nitter). Open it on X to see it signed in.'), t('공개 미러로 받은 글과 댓글', 'From a public mirror')];
  if (copy?.textOnly) return [t('사이트가 잠시 요청을 막아 원래 모양 대신 본문만 보여드려요.', 'The site is blocking requests for now, so only the text is shown instead of the original layout.'), t('본문만 보여드려요', 'Text only')];
  if (copy?.fitting) return [t('휴대폰 화면에 맞춘 사본을 준비하고 있어요.', 'Preparing a copy that fits a phone screen.'), t('화면에 맞추는 중', 'Fitting to screen')];
  return [t('웹 사본으로 표시 중', 'Showing a web copy'), t('사본', 'Copy')];
}

/**
 * Cloudflare Workers AI 핵심 요약 카드. 피드·리더 보기에서는 본문 위에, 웹 보기에서는 사이트 위의 칸에 놓는다.
 * 웹 보기의 칸은 사이트를 가리므로 닫기 단추를 함께 둔다.
 */
/** 요약의 **굵은 글씨** 표시를 실제 굵은 글씨로 보여 준다. 다른 마크다운은 그대로 둔다. */
function SummaryText({ text }: { text: string }) {
  return <>{text.split(/\*\*(.+?)\*\*/g).map((part, index) => index % 2 ? <strong key={index}>{part}</strong> : part)}</>;
}

export function AiSummaryCard({ isDark, summarizing, summary, error, onRegenerate, onClose, compact = false, loadingLabel = t('기사 본문을 요약하는 중…', 'Summarizing the article…') }: { isDark: boolean; summarizing: boolean; summary?: string | null; error: string; onRegenerate: () => void; onClose?: () => void; compact?: boolean; loadingLabel?: string }) {
  // 웹 보기의 칸(compact)은 사이트를 덜 가리게 여백을 줄인다. 닫기 버튼은 어느 보기에서나 둔다.
  return <div className={`${compact ? 'p-3.5' : 'p-5'} rounded-2xl border relative overflow-hidden ${isDark ? 'bg-gradient-to-br from-emerald-950/40 via-slate-900 to-slate-900 border-emerald-500/30' : 'bg-emerald-50/70 border-emerald-200'}`}>
    <div className="flex items-center justify-between gap-2 mb-3">
      <div className="flex min-w-0 items-center gap-2">
        <div className="shrink-0 p-1.5 rounded-lg bg-emerald-500 text-slate-950"><Sparkles className="w-4 h-4" /></div>
        <div className="min-w-0">
          <h3 className={`text-sm font-bold ${isDark ? 'text-emerald-300' : 'text-emerald-900'}`}>{t('요약', 'Summary')}</h3>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-3">
        {!summarizing && <button type="button" onClick={onRegenerate} title={t('다시 요약하기', 'Summarize again')} className="whitespace-nowrap text-xs text-emerald-400 hover:text-emerald-300 inline-flex items-center gap-1 cursor-pointer"><RefreshCw className="w-3 h-3" /><span>{error ? t('다시 시도', 'Try again') : t('재생성', 'Regenerate')}</span></button>}
        {onClose && <button type="button" onClick={onClose} aria-label={t('요약 닫기', 'Close summary')} title={t('요약 닫기', 'Close summary')} className="text-slate-400 hover:text-emerald-400 cursor-pointer"><X className="w-4 h-4" /></button>}
      </div>
    </div>
    {summarizing ? (
      <div role="status" className="py-4 flex items-center gap-2.5 text-sm"><Loader2 className="w-4 h-4 animate-spin" /><span>{loadingLabel}</span></div>
    ) : <>
      {error && <p role="alert" className={isDark ? 'text-sm text-rose-300' : 'text-sm text-rose-700'}>{error}</p>}
      {summary && <div className={`text-sm whitespace-pre-line leading-relaxed ${isDark ? 'text-slate-200' : 'text-slate-800'}`}><SummaryText text={summary} /></div>}
    </>}
  </div>;
}

/** 웹 사본에서 원글과 대화를 꺼내 Slap 메시지 아래에 붙인다. */
function xThreadInlineHtml(html: string): string {
  if (typeof DOMParser === 'undefined') return '';
  const main = new DOMParser().parseFromString(html, 'text/html').querySelector('main');
  if (!main?.querySelector('article.post.main')) return '';
  main.querySelectorAll('.more, .empty').forEach((node) => node.remove());
  const replies = main.querySelector('.replies');
  if (replies && !replies.querySelector('article.post')) replies.remove();
  for (const profile of main.querySelectorAll('.avatar-link[aria-label]')) {
    profile.querySelector('img.avatar')?.setAttribute('alt', profile.getAttribute('aria-label') || '');
  }
  return main.innerHTML;
}

/** 글 부분 중 원글 본문만 평문으로 꺼낸다. Slap 메시지가 원글을 옮겨 적었는지 비교할 때 쓴다. */
function xMainPostText(html: string): string {
  if (typeof DOMParser === 'undefined') return '';
  return new DOMParser().parseFromString(html, 'text/html').querySelector('article.post.main .text')?.textContent?.replace(/\s+/g, ' ').trim() || '';
}

function siteHost(url: string) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
}

export const ArticleDrawer: React.FC<ArticleDrawerProps> = ({
  article,
  accountId = '',
  resources,
  onClose,
  onOpenXPost,
  onToggleRead,
  onToggleSaved,
  onUpdateArticleFields,
  viewMode,
  onChangeViewMode,
  opensDirectly = false,
  onOpenDirectly,
  summarizeOnOpen = false,
  onTranslateOnOpen,
  onNavigateRelative,
  onCopyLink,
  onNotice,
  onLeaveForOriginal,
  shareShortcutActive = true,
  hasPrev,
  hasNext,
  isDark,
}) => {
  const [readerFailedFor, setReaderFailedFor] = useState<string | null>(null);
  // 기사 새로고침 중인지, 원본 프레임을 몇 번 다시 불러왔는지.
  const [refreshing, setRefreshing] = useState(false);
  // 화면에 새 본문을 반영한 뒤에는 먼저 시작한 조회가 화면을 다시 바꾸지 않는다.
  const displayedRefresh = useRef({ web: 0, reader: 0 });
  const [frameReloads, setFrameReloads] = useState(0);
  const shownArticleId = useRef(article?.id); shownArticleId.current = article?.id;
  const [frame, setFrame] = useState<{ articleId: string; embeddable: boolean; url: string; reason?: string; layoutWidth?: number } | null>(null);
  const [readerRetry, setReaderRetry] = useState(0);
  const slapPost = Boolean(article && isSlapMessageUrl(article.url));
  const slapSourceUrl = slapPost ? slapSharedUrl(article?.content_html) : null;
  const effectiveUrl = slapSourceUrl || article?.url || '';
  const xPost = Boolean(effectiveUrl && isXStatusUrl(effectiveUrl));
  // Slap 메시지는 채널 보기 설정과 상관없이 늘 메시지(피드 보기)로 연다. 공유 링크를 리더·웹으로 보는 것은
  // 그 메시지에서만 잠깐 바꾸고 채널 설정으로 남기지 않는다. X 글 링크는 리더 대신 웹(X 사본)으로 본다.
  const [slapView, setSlapView] = useState<{ articleId: string; mode: ViewMode } | null>(null);
  const slapChosen: ViewMode = slapView && slapView.articleId === article?.id ? slapView.mode : 'feed';
  const mode: ViewMode = slapPost
    ? !slapSourceUrl
      ? 'feed'
      : xPost && slapChosen === 'reader'
        ? 'web'
        : slapChosen
    : viewMode;
  // 기사로 확인한 링크만 Slap 메시지 아래에 펼친다.
  const slapArticleTarget = mode === 'feed' && !xPost ? slapSourceUrl : null;
  const knownSlapWebsite = slapArticleTarget ? slapWebsiteTitle(slapArticleTarget) : null;
  const slapPageKind = knownSlapWebsite ? 'site' : slapArticleTarget ? readerPageKind(article?.full_content_html, slapArticleTarget) : null;
  const slapInlineOriginal = slapPageKind === 'article';
  // X 글을 공유한 Slap 메시지는 X 대화 사본을 메시지 아래에 붙인다.
  const slapInlineX = slapPost && mode === 'feed' && Boolean(slapSourceUrl) && xPost;
  const [slapXThread, setSlapXThread] = useState<{ articleId: string; html: string | null; mainText: string; failed: boolean } | null>(null);
  const [slapXRetry, setSlapXRetry] = useState(0);
  const [checkingDate, setCheckingDate] = useState(false);
  const [scrapingReader, setScrapingReader] = useState(false);
  const [summarizing, setSummarizing] = useState(false);
  // 저장된 요약은 본문 위에 펼쳐 둔다. 웹 보기에서는 사이트를 가리므로 누를 때만 연다.
  const currentAiSummary = isCurrentSummary(article?.ai_summary, xPost ? 'x' : undefined) ? article?.ai_summary : null;
  const [aiOpen, setAiOpen] = useState(Boolean(currentAiSummary) && mode !== 'web');
  const summaryRequest = useRef<AbortController | null>(null);
  const summaryScope = `${accountId}:${article?.id || ''}`;
  const currentSummaryScope = useRef(summaryScope); currentSummaryScope.current = summaryScope;
  const [summaryError, setSummaryError] = useState('');
  // '요약'으로 연 글은 요약을 바로 펼친다(저장된 요약이 없으면 새로 만든다). 요약 함수는 아래에서 정해 참조로 부른다.
  const openSummary = useRef<() => void>(() => {});
  const summarizeNow = useRef(summarizeOnOpen); summarizeNow.current = summarizeOnOpen;
  useEffect(() => {
    setAiOpen(Boolean(currentAiSummary) && mode !== 'web'); setSummarizing(false); setSummaryError('');
    if (summarizeNow.current && article) openSummary.current();
    return () => { summaryRequest.current?.abort(); summaryRequest.current = null; };
  }, [summaryScope]);
  // 번역. 피드 보기는 피드 본문을, 리더·웹 보기는 원문 본문을 번역해 같은 자리에 보여 준다.
  // 웹 보기에서 번역을 켜면 사이트 대신 번역한 글을 보여 준다.
  const [translation, setTranslation] = useState<{ articleId: string; source: 'full' | 'feed'; bodySource?: 'full' | 'feed'; title: string; html: string; provider: string; threadProof?: string } | null>(null);
  const [translating, setTranslating] = useState(false);
  const [translated, setTranslated] = useState(false);
  const [translationError, setTranslationError] = useState('');
  const translateRequest = useRef<AbortController | null>(null);
  const openTranslation = useRef<() => void>(() => {});
  const translationSource: 'full' | 'feed' = mode === 'feed' ? 'feed' : 'full';
  const showTranslation = translated && Boolean(article) && translation?.articleId === article?.id && translation?.source === translationSource;
  useEffect(() => {
    setTranslated(false); setTranslating(false); setTranslationError('');
    return () => { translateRequest.current?.abort(); translateRequest.current = null; };
  }, [summaryScope, translationSource]);
  useEffect(() => {
    if (!onTranslateOnOpen) return;
    let active = true;
    // 개발 모드에서 첫 효과를 다시 실행할 때도 요청은 한 번만 시작한다.
    queueMicrotask(() => {
      if (!active) return;
      openTranslation.current();
      onTranslateOnOpen();
    });
    return () => { active = false; };
  }, [onTranslateOnOpen, summaryScope, translationSource]);
  // 웹 보기에서 번역을 보여 주는 동안은 사이트 대신 글을 그린다.
  const siteShown = mode === 'web' && !showTranslation;
  const isMobile = useMobileViewport();
  const fitCoinDesk = Boolean(isMobile && effectiveUrl && publicCoinDeskArticle(effectiveUrl));
  const [fontScale] = useTextSize();
  const [webZoom, setWebZoom] = useState(() => loadWebZoom(accountId, article?.feed_id || ''));
  const [framePaneWidth, setFramePaneWidth] = useState(0);
  const [fitOriginalTable, setFitOriginalTable] = useState(false);
  const framePaneRef = React.useCallback((pane: HTMLDivElement | null) => {
    if (!pane) return;
    setFramePaneWidth(pane.clientWidth);
    const observer = new ResizeObserver(() => setFramePaneWidth(pane.clientWidth));
    observer.observe(pane);
    return () => observer.disconnect();
  }, []);
  // 프레임을 거부하는 사이트는 서버가 받아 온 스크립트 없는 사본으로 보여 준다.
  // textOnly: 원문 사이트가 원래 배치를 잠시 막아 받은 본문만 보여 주는 사본.
  // retrying: 보안 확인으로 막혀 잠시 뒤 자동으로 다시 받는 중.
  const [webCopy, setWebCopy] = useState<WebCopyState | null>(() => {
    if (!article || !resources) return null;
    const peeked = resources.peekCachedWeb?.(article);
    return peeked ? { articleId: article.id, ...peeked } : null;
  });
  const mobileCopyUrl = isMobile && !webCopy?.textOnly && effectiveUrl ? effectiveUrl : undefined;
  const copyHtml = useMemo(() => webCopy?.html ? framedCopy(webCopy.html, mobileCopyUrl) : undefined, [webCopy?.html, mobileCopyUrl]);
  // X 글은 미러에서 사본을 받는 몇 초 동안, 피드로 받은 글을 사본과 같은 모양으로 같은 프레임에 먼저 그린다.
  // 사본을 받지 못하면 그 자리에 남기고 댓글 칸에만 알린다. 미러 대신 받은 x.com 화면 사본은 글도 댓글도
  // 비어 있으므로 받지 못한 것으로 본다.
  // X 대화의 인용 링크는 본문의 일부다. 기사 카드로 오인해 원글을 지우지 않도록 한다.
  const showingXTranslation = xPost && showTranslation && translation?.bodySource === 'full';
  const copyFor = webCopy?.articleId === article?.id ? webCopy : null;
  const completeThread = copyFor?.thread && !copyFor.partial && copyFor.html ? copyFor : null;
  const copyReady = Boolean(copyFor?.html) && (!xPost || Boolean(copyFor?.thread));
  const xWaiting = mode === 'web' && xPost && !copyReady && !(frame?.articleId === article?.id && frame?.embeddable);
  const xFailed = Boolean(copyFor) && !copyReady && !copyFor?.retrying;
  const xPreview = useMemo(() => xWaiting && !slapPost && article ? framedCopy(xThreadPreview(article, xFailed)) : undefined, [xWaiting, slapPost, xFailed, article?.id, article?.title, article?.content_html, article?.feed_title, article?.feed_favicon]);
  // 완성된 사본이 도착해도 미리보기 프레임은 지우거나 새로 만들지 않고 그대로 위에 둔다. 그 아래에서 완성본을
  // 다 그리면 미리보기를 걷어 낸다. 미리보기를 다시 그리면 같은 글을 한 번 더 불러오며 화면이 비어 깜빡인다.
  const [holdingPreview, setHoldingPreview] = useState<{ articleId: string; html: string } | null>(null);
  useEffect(() => {
    if (xWaiting && !slapPost && xPreview && article) setHoldingPreview({ articleId: article.id, html: xPreview });
  }, [xWaiting, slapPost, xPreview, article?.id]);
  // 다른 글로 바뀌면 그릴 때 글 ID로 걸러진다. 여기서 지우면 처음 열 때 방금 잡아 둔 미리보기까지 지워진다.
  useEffect(() => {
    // 완성본이 끝내 다 불러와지지 않아도(멈춘 이미지 등) 미리보기에 오래 머물지 않는다.
    if (!xWaiting && holdingPreview) {
      const timer = setTimeout(() => setHoldingPreview(null), PREVIEW_HOLD_MS);
      return () => clearTimeout(timer);
    }
  }, [xWaiting, holdingPreview]);
  const [shareDialogOpen, setShareDialogOpen] = useState(false);
  const closeShareDialog = () => setShareDialogOpen(false);
  useEffect(() => { setShareDialogOpen(false); }, [article?.id]);
  const [mobileMenu, setMobileMenu] = useState<'tools' | 'assist' | 'share' | null>(null);
  const closeMobileMenu = () => setMobileMenu(null);
  const openShare = () => {
    if (isMobile && !inNativeApp() && window.matchMedia('(pointer: coarse)').matches) setMobileMenu('share');
    else setShareDialogOpen(true);
  };
  const openShareRef = useRef(openShare); openShareRef.current = openShare;
  useEffect(() => {
    if (!shareShortcutActive) return;
    const share = () => openShareRef.current();
    window.addEventListener(SHARE_ARTICLE_EVENT, share);
    return () => window.removeEventListener(SHARE_ARTICLE_EVENT, share);
  }, [shareShortcutActive]);
  const topRef = useRef<HTMLDivElement>(null), bodyRef = useRef<HTMLDivElement>(null), copyRef = useRef<HTMLIFrameElement>(null);
  // 데스크톱 위쪽 도구 막대는 폭에 맞춰 단계적으로 줄어든다. 0: 글자까지 모두, 1: 아이콘만, 2: 덜 쓰는 버튼은 더보기 메뉴로, 3: 간격까지 줄인다.
  // 정해진 폭 기준 대신 실제로 한 줄에 들어가는 첫 단계를 재서 고른다(글꼴·화면 배율마다 필요한 폭이 달라서).
  const toolbarRef = useRef<HTMLDivElement>(null), toolbarMoreRef = useRef<HTMLDetailsElement>(null);
  const [toolbarDensity, setToolbarDensity] = useState(0);
  const closeToolbarMore = () => { if (toolbarMoreRef.current) toolbarMoreRef.current.open = false; };
  useOutsideDismiss(toolbarMoreRef);
  useLayoutEffect(() => {
    const toolbar = toolbarRef.current;
    if (!toolbar || typeof ResizeObserver === 'undefined') return;
    // 줄바꿈을 막은 채로 묶음들이 안쪽 여백 안에 들어오는지 본다.
    // 넘친 폭이 오른쪽 여백에 묻히면 scrollWidth가 늘지 않으므로 자식의 끝 위치로 잰다.
    const fits = () => {
      const limit = toolbar.getBoundingClientRect().right - (parseFloat(getComputedStyle(toolbar).paddingRight) || 0) + 1;
      return Array.from(toolbar.children).every(child => {
        const rect = child.getBoundingClientRect();
        return !rect.width || (rect.right <= limit && child.scrollWidth <= child.clientWidth + 1);
      });
    };
    const fit = () => {
      toolbar.dataset.measuring = '';
      let chosen = 3;
      for (const level of [0, 1, 2, 3]) {
        toolbar.dataset.density = String(level);
        if (fits()) { chosen = level; break; }
      }
      delete toolbar.dataset.measuring;
      toolbar.dataset.density = String(chosen);
      setToolbarDensity(chosen);
      if (chosen < 2) closeToolbarMore();
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(toolbar);
    return () => observer.disconnect();
  }, [mode, article?.id, aiOpen]);
  useCopyTheme(copyRef, isDark);
  useXPostFrame(copyRef, onOpenXPost, `${article?.id || ''}:${mode}`);
  useXReadingCarry(copyRef, xWaiting, `${article?.id || ''}:${mode}`);
  const { activeYouTube, ytOverlayRef, closeYouTube } = useYouTubeCopyFrame(copyRef, webZoom, `${article?.id}:${mode}:${Boolean(copyHtml)}`);
  // 프레임 안 사이트의 스크롤은 손이 닿지 않으므로, 피드·리더·웹 사본만 막대를 숨긴다.
  const showingCopy = siteShown && frame?.articleId === article?.id && frame?.embeddable === false && webCopy?.articleId === article?.id && Boolean(webCopy?.html);
  const chromeHidden = useScrollChrome(bodyRef, isMobile && Boolean(article) && !mobileMenu, `${article?.id}:${mode}:${showingCopy}:${showTranslation}`, copyRef);
  useStatusBarTap(bodyRef, isMobile && Boolean(article));
  // 맥 앱에서는 웹 보기 자리에 앱이 원문 화면을 겹쳐 띄운다. 사이트를 직접 연 화면이라 로그인이 유지되고
  // 프레임을 막는 사이트도 그대로 보인다. X 글은 공개 미러 사본으로 보여 준다.
  const nativeWeb = siteShown && Boolean(effectiveUrl) && !xPost && inNativeApp();
  const mobileOriginal = isMobile && !inNativeApp() && effectiveUrl ? mobileOriginalArticle(effectiveUrl) : null;
  const separateOriginal = Boolean(mobileOriginal && opensOriginalSeparately());
  const mobileTableSite = Boolean(isMobile && effectiveUrl && prefersMobileTableCopy(effectiveUrl));
  const originalFrameFit = fitOriginalTable && mobileTableSite && framePaneWidth ? Math.min(1, framePaneWidth / ORIGINAL_TABLE_WIDTH) : fixedLayoutFit(frame?.layoutWidth, framePaneWidth);
  const originalFrameStyle = frameScaleStyle(webZoom * originalFrameFit);
  const nativeSlotRef = useRef<HTMLDivElement>(null);
  // 맥·윈도우 앱 원문 화면을 다시 불러오라는 표시. 누른 시각을 써서 예전 표시와 겹치지 않게 한다.
  const [nativeReload, setNativeReload] = useState(0);
  const nativeCanReload = nativeWeb && nativeFeatures().includes('reloadArticle');
  useNativeArticle(nativeSlotRef, nativeWeb && effectiveUrl ? effectiveUrl : null, webZoom, nativeReload);
  // 프레임 안 사이트 자체의 스크롤은 따라갈 수 없으므로, 불러온 뒤 몇 초만 막대를 보여 주고 접어 둔다.
  // 그 뒤에는 요청할 때만 꺼냈다가 몇 초 동안 움직임이 없으면 다시 접는다.
  const [loadedFrame, setLoadedFrame] = useState<string | null>(null);
  const framed = isMobile && siteShown && frame?.articleId === article?.id && frame?.embeddable === true && loadedFrame === article?.id;
  const [peek, setPeek] = useState(0);
  // 글을 열자마자 막대가 사라지지 않도록, 사이트를 다 불러온 순간부터 잠깐 더 보여 준다.
  // 화면에 그리기 전에 정해야 막대가 한 번 접혔다가 다시 나타나는 깜빡임이 없다.
  useLayoutEffect(() => { if (framed) setPeek((value) => value + 1); }, [framed]);
  useEffect(() => {
    if (!peek || mobileMenu) return;
    const timer = setTimeout(() => setPeek(0), PEEK_MS);
    return () => clearTimeout(timer);
  }, [peek, mobileMenu]);
  const keepPeeking = () => { if (peek) setPeek((value) => value + 1); };
  const peekOpenedAt = useRef(0);
  // 막대는 아래로 스크롤했거나(chromeHidden) 사이트를 띄웠을 때(framed) 접힌다. 접힌 알약을 누르면(peek)
  // 어느 쪽으로 접혔든 펼친다. 예전에는 사이트 쪽만 풀어서, 스크롤로 접힌 알약은 눌러도 펼쳐지지 않았다.
  const barsHidden = !mobileMenu && !peek && (chromeHidden || framed);
  // 펼친 뒤 다시 아래로 스크롤해 접히면 알약 상태로 돌아간다.
  const wasChromeHidden = useRef(chromeHidden);
  useEffect(() => {
    if (chromeHidden && !wasChromeHidden.current && !framed) setPeek(0);
    wasChromeHidden.current = chromeHidden;
  }, [chromeHidden, framed]);
  useEffect(() => {
    if (!mobileMenu || !isMobile) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.stopPropagation(); setMobileMenu(null); }
    };
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [mobileMenu, isMobile]);
  // 웹 보기에 지금 사본과 사이트 프레임 중 무엇이 보이는지. 상단 막대와 본문이 같은 값을 쓴다.
  const webCopyShown = (xWaiting && !slapPost) || (copyReady && frame?.articleId === article?.id && !frame?.embeddable);
  const webFrameShown = !webCopyShown && frame?.articleId === article?.id && frame?.embeddable === true;
  // 사본이나 프레임을 정하기 전이거나 사본을 받는 중.
  const webPreviewShown = !webCopyShown && (!frame || frame.articleId !== article?.id || (!frame.embeddable && webCopy?.articleId !== article?.id));
  // 사이트를 넣은 프레임은 다 불러올 때까지 가려 둔다. 끝나지 않는 사이트도 있어 오래 걸리면 그대로 보여 준다.
  const [slowFrame, setSlowFrame] = useState<string | null>(null);
  useEffect(() => {
    const id = article?.id;
    if (!webFrameShown || !id || loadedFrame === id) return;
    const timer = setTimeout(() => setSlowFrame(id), FRAME_WAIT_MS);
    return () => clearTimeout(timer);
  }, [webFrameShown, article?.id, loadedFrame, frameReloads]);
  const frameLoading = webFrameShown && loadedFrame !== article?.id && slowFrame !== article?.id;
  const webStatus = webCopyShown
    ? (() => { const [notice, short] = webCopyNotice(xWaiting, xFailed, copyFor); return { notice, short, xUrl: xWaiting ? effectiveUrl : webCopy?.thread ? frame?.url : undefined }; })()
    : webFrameShown
      ? { notice: frame.url, short: siteHost(frame.url), xUrl: undefined }
      : webPreviewShown
        ? { notice: xWaiting && slapPost ? t('X 원문과 댓글을 불러오는 중이에요.', 'Loading X post and replies.') : t('웹 페이지를 다 불러오면 보여 드려요.', 'It will show once the web page has loaded.'), short: t('불러오는 중', 'Loading'), xUrl: undefined }
        : null;
  const hasArticle = Boolean(article);
  // 막대는 본문 위에 떠 있어서 나타나고 사라져도 본문은 움직이지 않는다. 그 대신 본문은 막대 높이만큼 비워 두고 시작한다.
  // 막대 높이는 안전 영역과 글자 크기에 따라 다르므로 재서 읽기 영역의 변수로 넘긴다.
  const webViewRef = useRef<HTMLDivElement>(null);
  const insetCopy = useRef<() => void>(() => {});
  // 웹 사본은 문서 안에 위·아래 여백을 두어, 사이트 위에 뜬 막대 아래에서 시작하고 끝까지 읽을 수 있게 한다.
  // 사본은 배율로 키워 보이므로 보이는 크기를 배율로 나눠 넘긴다.
  insetCopy.current = () => {
    const target = copyRef.current?.contentWindow, top = topRef.current, view = webViewRef.current;
    if (!target) return;
    const safe = isMobile && view ? parseFloat(getComputedStyle(view).paddingTop) || 0 : 0;
    const inset = isMobile && top ? Math.max(0, top.offsetHeight + WEB_STATUS_HEIGHT - safe) : 0;
    target.postMessage({ sfeedInset: [inset / webZoom, (isMobile ? WEB_DOCK_SPACE : 0) / webZoom] }, '*');
  };
  useEffect(() => { insetCopy.current(); }, [isMobile, webZoom, article?.id, webCopyShown, xWaiting]);
  // 웹 사본 프레임은 배율만큼 키워 보인다. 미리보기와 완성본 프레임이 같은 모양을 쓴다.
  const copyFrameStyle: React.CSSProperties = {
    width: `${100 / webZoom}%`,
    height: `${100 / webZoom}%`,
    transform: `scale(${webZoom})`,
    transformOrigin: '0 0',
    colorScheme: isDark ? 'dark' : 'light',
  };
  useLayoutEffect(() => {
    const top = topRef.current;
    if (!top) return;
    // 막대가 잠시 그려지지 않을 때(높이 0)는 재지 않는다. 사이트 자리가 바뀌면 밀던 웹 보기가 제자리로 돌아간다.
    const measure = () => { if (!top.offsetHeight) return; top.parentElement?.style.setProperty('--feedex-reader-top-height', `${top.offsetHeight}px`); insetCopy.current(); };
    const observer = new ResizeObserver(measure);
    observer.observe(top); measure();
    return () => observer.disconnect();
  }, [hasArticle]);

  // -1은 축소, +1은 확대, 0은 100%로 되돌린다.
  const changeWebZoom = (step: -1 | 0 | 1) => {
    const index = WEB_ZOOM_STEPS.indexOf(webZoom);
    const next =
      step === 0
        ? 1
        : WEB_ZOOM_STEPS[Math.min(WEB_ZOOM_STEPS.length - 1, Math.max(0, index + step))];
    setWebZoom(next);
    try {
      if (article) saveFeedPreference(accountId, article.feed_id, { zoom: next });
    } catch {
      // 배율은 이 글에 계속 적용된다
    }
  };

  // Slap 메시지가 공유한 X 글: 웹 보기와 같은 사본을 받아 글 부분만 붙인다. 받은 사본은 웹 보기도 다시 쓴다.
  useEffect(() => {
    if (!article || !slapInlineX) return;
    let live = true;
    const target = article;
    setSlapXThread((previous) => previous?.articleId === target.id && previous.html ? previous : { articleId: target.id, html: null, mainText: '', failed: false });
    void (async () => {
      const cached = await resources?.cachedWeb(target).catch(() => undefined);
      const copy = cached?.thread ? cached : await (resources ? resources.web(target) : apiRequest<WebResult>(`/api/articles/${target.id}/web-copy`));
      if (!live) return;
      const html = copy?.thread && copy.html ? xThreadInlineHtml(copy.html) : '';
      setSlapXThread({ articleId: target.id, html: html || null, mainText: html ? xMainPostText(html) : '', failed: !html });
    })().catch(() => { if (live) setSlapXThread({ articleId: target.id, html: null, mainText: '', failed: true }); });
    return () => { live = false; };
  }, [article?.id, slapInlineX, resources, slapXRetry]);

  // Slap의 예전 본문은 기사인지 확인하기 전까지 카드만 보여 준다.
  useEffect(() => {
    if (!article || !slapArticleTarget || slapPageKind) return;
    let active = true;
    (resources
      ? resources.reader(article, false, true).then((body) => body.full_content_html)
      : apiRequest<{ fullContentHtml: string }>(`/api/articles/${article.id}/reader-view`, {
        method: 'POST', body: JSON.stringify({ slapInline: true }),
      }).then((body) => body.fullContentHtml))
      .then((html) => {
        if (active && readerPageKind(html, slapArticleTarget)) onUpdateArticleFields(article.id, { full_content_html: html });
      })
      .catch(() => {});
    return () => { active = false; };
  }, [article?.id, slapArticleTarget, slapPageKind, resources]);

  // 리더 보기: 전체 기사는 한 번만 뽑는다. 서버가 캐시한다.
  useEffect(() => {
    if (!article || mode !== 'reader' || article.full_content_html || readerFailedFor === article.id) return;
    let mounted = true;
    const revision = displayedRefresh.current.reader;
    const active = () => mounted && revision === displayedRefresh.current.reader;
    setScrapingReader(true);
    (resources ? resources.reader(article).then((body) => ({ fullContentHtml: body.full_content_html!, publishedAt: body.published_at })) : apiRequest<{ fullContentHtml: string; publishedAt?: string }>(`/api/articles/${article.id}/reader-view`, { method: 'POST', body: '{}' }))
      .then((res) => {
        if (!active()) return;
        onUpdateArticleFields(article.id, {
          full_content_html: res.fullContentHtml,
          ...(res.publishedAt ? { published_at: res.publishedAt } : {}),
        });
      })
      .catch(() => { if (active()) setReaderFailedFor(article.id); })
      .finally(() => { if (active()) setScrapingReader(false); });
    return () => { mounted = false; setScrapingReader(false); };
  }, [article?.id, article?.body_deferred, mode, readerRetry]);

  // 사이트를 바로 보여 준다. 캐시된 사본은 서버 확인 없이 그린다.
  // 원문을 프레임에 넣어도 되는지 알기 전에는 띄우지 않는다. 막는 사이트는 브라우저가 앱이 알아챌 수 없는
  // 오류 화면을 그리고, 판단이 늦거나 실패하면 그 화면에 머문다. 이미 판단한 사이트는 바로 정한다.
  useEffect(() => {
    if (!article || mode !== 'web' || nativeWeb || mobileOriginal) return;
    let mounted = true, retry: { stop: () => void } | undefined;
    const revision = displayedRefresh.current.web;
    const active = () => mounted && revision === displayedRefresh.current.web;
    let xRetry: ReturnType<typeof setTimeout> | undefined;
    const preferTableCopy = mobileTableSite;
    // X는 다른 사이트의 프레임을 늘 거부하므로 묻지 않고 바로 사본을 받는다.
    const known = publicDeviceArticle(effectiveUrl) ? undefined : isXStatusUrl(effectiveUrl) ? { embeddable: false, url: effectiveUrl, reason: 'framing' } : resources?.knownFrame(effectiveUrl);
    setFrame(known && !preferTableCopy ? { articleId: article.id, ...known } : null);
    const load = async () => {
      const cached = await resources?.cachedWeb(article);
      if (!active()) return;
      if (cached) { setFrame({ articleId: article.id, embeddable: false, url: cached.url }); setWebCopy({ articleId: article.id, ...cached }); return; }
      const loadCopy = () => resources ? resources.web(article) : apiRequest<WebResult>(`/api/articles/${article.id}/web-copy`);
      if (isXStatusUrl(effectiveUrl)) {
        const loadThread = async (attempt: number) => {
          if (!active()) return;
          const copy = await loadCopy().catch(() => null);
          if (!active()) return;
          if (copy?.thread && !copy.partial) { setWebCopy({ articleId: article.id, ...copy }); return; }
          // 불완전한 응답과 일시적인 실패는 미리보기를 남겨 두고 몇 번 더 확인한다.
          const delay = X_RETRY_DELAYS[attempt];
          setWebCopy(previous => ({ articleId: article.id, html: null, ...(previous?.articleId === article.id ? previous : {}), ...(copy?.thread ? copy : {}), retrying: delay !== undefined }));
          if (delay !== undefined) xRetry = setTimeout(() => void loadThread(attempt + 1), delay);
        };
        await loadThread(0);
        return;
      }
      // 원문 프레임 안의 표는 직접 수정할 수 없으므로, 표가 있는 기사에만 사본을 우선 사용한다.
      const tableCopy = preferTableCopy ? await loadCopy().catch(() => null) : null;
      if (!active()) return;
      if (tableCopy?.html && /<table[\s>]/i.test(tableCopy.html)) {
        setFrame({ articleId: article.id, embeddable: false, url: tableCopy.url });
        setWebCopy({ articleId: article.id, ...tableCopy });
        return;
      }
      if (resources && publicDeviceArticle(effectiveUrl)) {
        setFrame({ articleId: article.id, embeddable: false, url: effectiveUrl, reason: 'framing' });
        // 원문 사이트가 리더 서비스를 잠시 막았으면, 이 글을 보고 있는 동안 자동으로 다시 받는다.
        const attempt = retryChallenged(() => resources.web(article), (error) => { if (active()) setWebCopy({ articleId: article.id, html: null, error: error.message, retrying: true }); });
        retry = attempt;
        try { const copy = await attempt.result; if (active()) setWebCopy({ articleId: article.id, html: copy.html, textOnly: copy.textOnly, thread: copy.thread }); }
        catch (error) { if (active()) setWebCopy({ articleId: article.id, html: null, error: error instanceof Error ? error.message : undefined }); }
        return;
      }
      // 프레임을 거부한다고 이미 알게 된 사이트는 다시 묻지 않고 바로 사본을 받는다.
      let result = known && !known.embeddable ? known : undefined;
      if (!result) {
        try {
          result = await apiRequest<{ embeddable: boolean; url: string; reason?: string; layoutWidth?: number }>(`/api/articles/${article.id}/embeddable`);
          resources?.rememberFrame(effectiveUrl, result);
        } catch {
          // 판단하지 못했으면 사본부터 받아 본다. 사본도 안 되면 "원본 다시 표시"로 프레임을 띄울 수 있다.
          result = { embeddable: false, url: effectiveUrl.replace(/^http:/, 'https:') };
        }
      }
      if (!active()) return;
      setFrame({ articleId: article.id, ...result });
      if (result.embeddable) return;
      try {
        const copy = tableCopy ?? await loadCopy();
        if (active()) setWebCopy({ articleId: article.id, ...copy });
      } catch (error) { if (active()) setWebCopy({ articleId: article.id, html: null, error: error instanceof Error ? error.message : undefined }); }
    };
    void load().catch(() => {});
    return () => { mounted = false; retry?.stop(); clearTimeout(xRetry); };
  }, [article?.id, mode, resources, isMobile]);

  // 글이 데스크톱 열 옆의 좁은 틈에 놓이는 사본(framedCopy 참고)은 한 번만,
  // 서버가 휴대폰 폭으로 배치한 사본으로 바꾼다.
  useEffect(() => {
    // 본문만 보기는 앱이 휴대폰 폭에 맞춰 만든 문서라 바꿀 필요가 없다.
    if (!isMobile || fitCoinDesk || !resources || !article || webCopy?.articleId !== article.id || !webCopy.html || webCopy.phone || webCopy.textOnly || webCopy.thread) return;
    const target = article;
    const message = (event: MessageEvent) => {
      if (event.source !== copyRef.current?.contentWindow || !event.data?.sfeedSqueezed) return;
      setWebCopy((copy) => copy?.articleId === target.id ? { ...copy, phone: true, fitting: true } : copy);
      resources.phoneWeb(target)
        .then((copy) => setWebCopy((current) => current?.articleId === target.id && current.fitting && current.html === webCopy.html ? { articleId: target.id, html: copy.html, phone: true } : current))
        .catch(() => setWebCopy((current) => current?.articleId === target.id ? { ...current, fitting: false } : current));
    };
    window.addEventListener('message', message);
    return () => window.removeEventListener('message', message);
  }, [isMobile, fitCoinDesk, resources, article?.id, webCopy?.articleId, webCopy?.html, webCopy?.phone, webCopy?.textOnly]);

  useEffect(() => {
    if (!article || article.body_deferred || article.date_source === 'original') { setCheckingDate(false); return; }
    let active = true;
    setCheckingDate(true);
    apiRequest<{ publishedAt: string; dateSource: ArticleItem['date_source'] }>(`/api/articles/${article.id}/publication-date`, { method: 'POST' })
      .then((result) => { if (active) onUpdateArticleFields(article.id, { published_at: result.publishedAt, date_source: result.dateSource }); })
      .catch(() => {})
      .finally(() => { if (active) setCheckingDate(false); });
    return () => { active = false; };
  }, [article?.id, article?.body_deferred]);

  // 휴대폰에서 이 글 화면이 닫히기 직전에 사본을 떠 둔다. 앞으로 가기로 밀면 판에 이 글이 바로 보인다(swipeBack.ts).
  // React는 요소를 떼기 전에 ref 정리를 부르므로, 닫기 단추·밀기·기록 이동 어느 길로 닫혀도 화면이 붙어 있을 때 뜬다.
  const closingArticleId = article?.id ?? null;
  const keepClosingCopy = React.useCallback((node: HTMLDivElement | null) => {
    if (!node || !closingArticleId) return;
    return () => rememberClosingReader(node, closingArticleId);
  }, [closingArticleId]);

  if (!article) return <div className={`hidden lg:flex h-full flex-col items-center justify-center gap-3 px-8 text-center ${isDark ? 'bg-slate-950 text-slate-400' : 'bg-white text-slate-500'}`}>
    <BookOpen className="w-10 h-10 text-emerald-500/60" aria-hidden="true" />
    <h2 className="text-base font-semibold">{t('읽을 글을 선택해 주세요', 'Choose an article to read')}</h2>
    <p className="text-sm">{t('왼쪽 목록에서 글을 누르면 여기에 표시됩니다.', 'Pick an article in the list on the left to show it here.')}</p>
  </div>;

  // 기사 새로고침: 지금 보기에 맞게 다시 받는다. 웹 사본과 리더 본문은 기기·서버에 남은 것을 쓰지 않고,
  // 피드 보기는 서버에 있는 최신 제목·본문을 받는다. 못 받으면 보던 내용은 그대로 둔다.
  const refreshArticle = async () => {
    if (refreshing) return;
    const target = article, here = () => shownArticleId.current === target.id;
    if (mode === 'web' && frame?.articleId === target.id && frame.embeddable) { setFrameReloads((count) => count + 1); return; }
    // 앱이 원문 화면을 직접 띄운 경우에는 서버 사본이 아니라 그 화면을 다시 불러온다.
    if (nativeCanReload) { setNativeReload(Date.now()); return; }
    setRefreshing(true);
    let message = t('기사를 새로 받았어요.', 'Article refreshed.');
    try {
      if (mode === 'web') {
        const previous = webCopy?.articleId === target.id && webCopy.html ? webCopy : null;
        if (!xPost) setWebCopy(null);
        try {
          const copy = await (resources ? resources.refreshWeb(target) : apiRequest<WebResult>(`/api/articles/${target.id}/web-copy`));
          // 원래 모양을 보던 중이면 본문만 받은 것으로 바꾸지 않는다.
          if (copy.textOnly && previous && !previous.textOnly) { if (here()) setWebCopy(previous); message = t('사이트가 잠시 막아 원래 모양을 새로 받지 못했어요. 보던 사본을 그대로 둘게요.', 'The site blocked the request, so the original layout could not be refreshed. Keeping the copy you were reading.'); }
          else if (copy.partial && previous?.thread && !previous.partial) { message = t('X 원글을 새로 받지 못했어요. 보던 대화를 그대로 표시합니다.', 'Could not get the X parent post again. Keeping the conversation you were reading.'); }
          else if (here()) {
            if (!copy.partial && !copy.textOnly) displayedRefresh.current.web++;
            setFrame(current => current?.articleId === target.id && !current.embeddable
              ? current : { articleId: target.id, embeddable: false, url: copy.url });
            setWebCopy({ articleId: target.id, ...copy });
          }
        } catch (error) {
          if (here()) setWebCopy(previous ?? { articleId: target.id, html: null, error: error instanceof Error ? error.message : undefined });
          throw error;
        }
      } else if (mode === 'reader') {
        const body = resources
          ? await resources.reader(target, true).then((item) => ({ fullContentHtml: item.full_content_html, publishedAt: item.published_at }))
          : await apiRequest<{ fullContentHtml: string; publishedAt?: string }>(`/api/articles/${target.id}/reader-view`, { method: 'POST', body: JSON.stringify({ force: true }) });
        if (!body.fullContentHtml) throw new Error(t('리더 본문이 비어 있습니다.', 'The reader text is empty.'));
        onUpdateArticleFields(target.id, { full_content_html: body.fullContentHtml, ...(body.publishedAt ? { published_at: body.publishedAt } : {}) });
        if (here()) {
          displayedRefresh.current.reader++;
          setScrapingReader(false);
          setReaderFailedFor((failed) => failed === target.id ? null : failed);
        }
      } else {
        const latest = resources ? await resources.latest(target) : (await apiRequest<{ articles: ArticleItem[] }>(`/api/articles?articleId=${encodeURIComponent(target.id)}`)).articles[0];
        if (!latest) throw new Error(t('글을 찾을 수 없습니다.', 'Article not found.'));
        // 읽음·저장 상태는 이 기기에서 바꾼 것이 더 새로우므로 그대로 둔다.
        const { title, author, summary, content_html, full_content_html, thumbnail_url, published_at, date_source } = latest;
        onUpdateArticleFields(target.id, { title, author, summary, content_html, full_content_html: full_content_html || target.full_content_html, thumbnail_url, published_at, date_source, body_deferred: false, body_load_error: false });
      }
    } catch { message = t('기사를 새로 받지 못했어요. 보던 내용은 그대로 둘게요.', 'Could not refresh the article. Keeping what you were reading.'); }
    finally { setRefreshing(false); }
    if (here()) onNotice(message);
  };

  const showWebCopy = () => {
    if (xPost) { void refreshArticle(); return; }
    setFrame({ articleId: article.id, embeddable: false, url: effectiveUrl }); setWebCopy(null);
    void (resources ? resources.web(article) : apiRequest<WebResult>(`/api/articles/${article.id}/web-copy`))
      .then((copy) => setWebCopy({ articleId: article.id, ...copy }))
      .catch((error) => setWebCopy({ articleId: article.id, html: null, error: error instanceof Error ? error.message : undefined }));
  };

  const chooseViewMode = (mode: ViewMode) => {
    if (mode === 'reader') { setReaderFailedFor(null); setReaderRetry((value) => value + 1); }
    if (slapPost) setSlapView({ articleId: article.id, mode });
    else onChangeViewMode(mode);
  };

  const showingReader = mode === 'reader' && Boolean(article.full_content_html);
  const readerFailed = mode === 'reader' && readerFailedFor === article.id;
  // 사이트맵으로 만든 피드나 제목만 있는 피드에는 본문이 아예 없다.
  const bodyless = !showingReader && !article.content_html && !article.summary;

  const handleTranslate = async () => {
    translateRequest.current?.abort();
    const controller = new AbortController();
    translateRequest.current = controller;
    const current = () => !controller.signal.aborted && translateRequest.current === controller && currentSummaryScope.current === summaryScope;
    const source = translationSource;
    setTranslating(true); setTranslationError('');
    try {
      let thread = copyFor;
      if (xPost && source === 'full' && mode === 'web' && !thread?.thread && resources) {
        thread = await resources.web(article).then(copy => ({ articleId: article.id, ...copy })).catch(() => null);
      }
      if (!current()) return;
      // 원글 없이 받은 대화도 보이는 그대로 번역한다(서버가 증표로 구분한다).
      const xThread = xPost && source === 'full' && thread?.thread && thread.html && thread.translationProof
        ? { html: thread.html, proof: thread.translationProof } : undefined;
      const res = await apiRequest<{ title: string; html: string; provider: string; bodySource?: 'full' | 'feed'; notice?: string; alreadyTargetLanguage?: boolean; alreadyKorean?: boolean }>(`/api/articles/${article.id}/translate`, {
        method: 'POST', body: JSON.stringify({ source, phone: isMobile, xThread }), signal: controller.signal,
      });
      if (!current()) return;
      if (res.alreadyTargetLanguage ?? res.alreadyKorean) { setTranslated(false); onNotice(t('이미 한국어로 된 글이에요.', 'This article is already in English.')); return; }
      setTranslation({ articleId: article.id, source, bodySource: res.bodySource, title: res.title, html: res.html, provider: res.provider, threadProof: xThread?.proof });
      setTranslated(true);
      if (res.notice) onNotice(res.notice);
    } catch (error) {
      if (current()) { setTranslated(false); setTranslationError(error instanceof Error && error.message ? error.message : t('번역하지 못했어요. 다시 시도해 주세요.', 'Could not translate. Please try again.')); }
    } finally {
      if (translateRequest.current === controller) { translateRequest.current = null; setTranslating(false); }
    }
  };
  openTranslation.current = () => {
    if (translateRequest.current || showTranslation) return;
    // 이미 받아 둔 번역은 다시 요청하지 않는다.
    const sameThread = !xPost || translationSource === 'feed' || !completeThread?.translationProof || completeThread.translationProof === translation?.threadProof;
    if (translation?.articleId === article.id && translation.source === translationSource && sameThread) { setTranslated(true); return; }
    void handleTranslate();
  };
  const toggleTranslation = () => {
    if (translating) { translateRequest.current?.abort(); translateRequest.current = null; setTranslating(false); return; }
    if (showTranslation) { setTranslated(false); return; }
    openTranslation.current();
  };
  const translateAction = translating ? t('번역 취소', 'Cancel translation') : showTranslation ? t('원문 보기', 'Show original') : t('번역', 'Translate');
  const canOpenArticleInDeepL = !xPost || translationSource === 'feed' || Boolean(completeThread);
  /** 사용자의 DeepL 웹 번역기에 제목과 본문을 넘긴다. DeepL API 없이 로그인한 DeepL 계정으로 번역한다. */
  const openArticleInDeepL = () => {
    const body = xPost && translationSource === 'full' && completeThread?.html
      ? [...new DOMParser().parseFromString(completeThread.html, 'text/html').querySelectorAll('.post .text')].map(node => htmlToText(node.innerHTML)).join('\n\n')
      : htmlToText(article.full_content_html || article.content_html || `<p>${article.summary || ''}</p>`);
    openInDeepL(`${article.title}\n\n${body}`);
  };
  const translationFeedback = (translating || translationError) && <div className="feedex-translation-feedback" role={translating ? 'status' : 'alert'}>
    {translating && <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />}
    <span className="flex-1">{translating ? t('한국어로 번역하는 중…', 'Translating to English…') : translationError}</span>
    {translating ? <button type="button" onClick={toggleTranslation}>{t('취소', 'Cancel')}</button> : <>
      <button type="button" onClick={() => void handleTranslate()}>{t('다시 시도', 'Try again')}</button>
      {canOpenArticleInDeepL && <button type="button" onClick={openArticleInDeepL}>{t('DeepL에서 번역', 'Translate in DeepL')}</button>}
      <button type="button" aria-label={t('번역 오류 닫기', 'Dismiss translation error')} onClick={() => setTranslationError('')}><X size={16} /></button>
    </>}
  </div>;

  const handleSummarizeAI = async (force = false) => {
    summaryRequest.current?.abort();
    const controller = new AbortController();
    summaryRequest.current = controller;
    const current = () => !controller.signal.aborted && summaryRequest.current === controller && currentSummaryScope.current === summaryScope;
    setAiOpen(true); setSummarizing(true); setSummaryError('');
    try {
      const xThread = xPost && completeThread?.translationProof
        ? { html: completeThread.html, proof: completeThread.translationProof } : undefined;
      // 앱 원문 화면이 떠 있으면 그 화면의 본문도 보낸다. 로그인해야 보이는 유료 기사도 요약할 수 있다.
      const pageText = !xPost && nativeWeb && effectiveUrl ? await nativeArticleText(effectiveUrl) : null;
      if (!current()) return;
      const res = await apiRequest<{ aiSummary: string }>(`/api/articles/${article.id}/summarize`, {
        method: 'POST',
        body: JSON.stringify({ force, phone: isMobile, xThread, ...(pageText ? { pageText } : {}) }),
        signal: controller.signal,
      });
      // 닫거나 다른 글로 이동한 뒤 도착한 응답은 화면과 새 요청 상태를 바꾸지 않는다.
      if (!current()) return;
      onUpdateArticleFields(article.id, {
        ai_summary: res.aiSummary,
      });
    } catch (error) {
      if (current()) setSummaryError(error instanceof Error && error.message ? error.message : t('기사 요약을 만들지 못했어요. 다시 시도해 주세요.', 'Could not summarize the article. Please try again.'));
    } finally {
      if (summaryRequest.current === controller) { summaryRequest.current = null; setSummarizing(false); }
    }
  };
  openSummary.current = () => {
    setAiOpen(true);
    if (!currentAiSummary || (!xPost && mode !== 'feed' && !isCurrentSummary(currentAiSummary, 'full'))) void handleSummarizeAI();
  };
  const toggleAiSummary = () => {
    if (aiOpen || summaryRequest.current) {
      summaryRequest.current?.abort(); summaryRequest.current = null;
      setAiOpen(false); setSummarizing(false);
    } else {
      setAiOpen(true);
      if (!currentAiSummary || (!xPost && mode !== 'feed' && !isCurrentSummary(currentAiSummary, 'full'))) void handleSummarizeAI();
    }
  };
  const aiAction = summarizing ? t('요약 취소', 'Cancel summary') : aiOpen ? t('요약 닫기', 'Close summary') : t('요약', 'Summary');

  // 두 가지를 하나의 조절기로 다룬다: 피드·리더 보기에서는 글자 크기,
  // 웹 보기에서는 사이트 배율.
  const sizeControl = (className: string) => siteShown
    ? <div role="group" aria-label={t('사이트 확대·축소', 'Site zoom')} className={className}>
        <button type="button" aria-label={t('사이트 축소', 'Zoom out site')} disabled={webZoom === WEB_ZOOM_STEPS[0]} onClick={() => changeWebZoom(-1)}><ZoomOut size={18} /></button>
        <button type="button" aria-label={t(`현재 ${Math.round(webZoom * 100)}%, 100%로 되돌리기`, `${Math.round(webZoom * 100)}% now, reset to 100%`)} onClick={() => changeWebZoom(0)}>{Math.round(webZoom * 100)}%</button>
        <button type="button" aria-label={t('사이트 확대', 'Zoom in site')} disabled={webZoom === WEB_ZOOM_STEPS[WEB_ZOOM_STEPS.length - 1]} onClick={() => changeWebZoom(1)}><ZoomIn size={18} /></button>
      </div>
    : <TextSizeControl className={className} />;

  const activeHtml =
    showingReader && article.full_content_html
      ? article.full_content_html
      : article.content_html || `<p>${article.summary || article.title}</p>`;
  const slapReply = slapPost && article.title.startsWith('↳ ');
  const slapFeedActive = slapPost && mode === 'feed' && !showingXTranslation;
  // 리더 본문을 받는 중이거나 받지 못해 메시지 본문을 대신 보여 줄 때도 Slap 꾸밈을 그대로 쓴다.
  const slapBodyStyled = slapPost && !showingXTranslation && !showTranslation && (mode === 'feed' || (mode === 'reader' && !showingReader));
  // 공유 링크 없는 짧은 Slap 메시지는 요약할 거리가 없으므로 요약 단추를 숨긴다. 이미 만든 요약은 계속 열 수 있다.
  const slapPlainLength = slapPost && !slapSourceUrl
    ? (article.content_html || article.summary || '').replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim().length
    : Infinity;
  const canSummarize = slapPlainLength >= 280 || Boolean(currentAiSummary) || aiOpen || summarizing;
  const slapThreadLabel = slapPost ? extractSlapThreadLabel(article.content_html) : null;
  const hasSlapPreviewCard = Boolean(article.content_html && /feedex-slap-preview/i.test(article.content_html));
  const openSlapSharedInApp = (href: string): boolean => {
    if (!slapPost) return false;
    const clean = (value: string) => value.replace(/\/$/, '');
    if (slapSourceUrl && (clean(href) === clean(slapSourceUrl) || href === slapSourceUrl)) {
      const original = slapInlineOriginal || slapInlineX ? bodyRef.current?.querySelector('.feedex-slap-original') : null;
      if (original) original.scrollIntoView({ behavior: 'smooth', block: 'start' });
      else chooseViewMode('web');
      return true;
    }
    if (isXStatusUrl(href) && onOpenXPost) {
      onOpenXPost(href);
      return true;
    }
    return false;
  };
  const slapContextBar = slapPost && mode !== 'feed' ? (
    <div className={`feedex-slap-context-bar ${isDark ? 'border-slate-800 bg-slate-900/95 text-slate-200' : 'border-slate-200 bg-slate-50 text-slate-700'}`}>
      <div className="flex items-center gap-2 min-w-0 flex-1">
        <SlapLogo className="w-4 h-4 rounded-sm shrink-0" />
        <span className="font-semibold shrink-0">{article.feed_title}</span>
        {article.author && <span className="text-slate-400 shrink-0">· {article.author}</span>}
        {slapThreadLabel && <span className="truncate text-slate-400">· ↳ {slapThreadLabel}</span>}
      </div>
      <button
        type="button"
        onClick={() => chooseViewMode('feed')}
        className="feedex-slap-context-back"
      >
        {t('Slap 메시지 보기', 'Back to Slap message')}
      </button>
    </div>
  ) : null;
  // Slap 메시지는 피드(메시지와 링크 원문)와 웹(사이트 그대로)만 둔다. 리더는 메시지 아래 원문과 겹친다.
  const allowedViewModes = slapPost
    ? !slapSourceUrl
      ? VIEW_MODES.filter((item) => item.id === 'feed')
      : VIEW_MODES.filter((item) => item.id !== 'reader')
    : VIEW_MODES;


  const copySharedArticle = () => {
    if (shownArticleId.current === article.id) onCopyLink(article);
  };

  // 웹 보기에서 사이트 위에 접을 수 있는 요약 칸과 번역 안내 칸. 요약이 길면 그 칸 안에서 스크롤한다.
  // 휴대폰에서 사이트가 밀리는 판(WebPager) 안에 보이면 이 칸도 판 안에 넣는다. 판 밖에 두면 iOS가 옮기는 사이트를
  // 피드엑스가 한 박자 늦게 따라 옮겨서, 밀 때 위(요약)·아래(사이트) 칸이 서로 미세하게 흔들려 보인다.
  const webTop = <>
    {slapContextBar}
    {aiOpen && (currentAiSummary || summarizing || summaryError) && <div className="feedex-web-summary">
              <AiSummaryCard isDark={isDark} summarizing={summarizing} summary={currentAiSummary} error={summaryError} onRegenerate={() => handleSummarizeAI(true)} onClose={toggleAiSummary} compact loadingLabel={xPost ? t('X 대화를 요약하는 중…', 'Summarizing the X conversation…') : undefined} />
            </div>}
    {translationFeedback}
  </>;
  const webTopInPager = siteShown && !nativeWeb && !mobileOriginal && (webCopyShown || Boolean(frame && frame.articleId === article.id && frame.embeddable));
  return (
    <div ref={keepClosingCopy} className="feedex-article-reader fixed inset-0 z-50 lg:relative lg:inset-auto lg:z-auto h-full min-w-0 min-h-0 flex justify-end">
      {/* 배경 */}
      <div
        className="fixed inset-0 bg-black/60 backdrop-blur-xs transition-opacity lg:hidden"
        onClick={onClose}
      />

      {/* 데스크톱의 본문 안 리더와 모바일의 전체 화면 리더 */}
      <div
        data-article-id={article.id}
        className={`feedex-reader relative z-10 w-full max-w-3xl lg:max-w-none h-full min-w-0 min-h-0 flex flex-col border-l lg:border-l-0 shadow-2xl lg:shadow-none overflow-hidden ${
          isDark
            ? 'bg-slate-950 border-slate-800 text-slate-100'
            : 'bg-white border-slate-200 text-slate-900'
        }`}
      >
        <div ref={topRef} className="feedex-mobile-reader-top lg:hidden" data-scroll-hidden={barsHidden || undefined} inert={barsHidden || undefined} aria-hidden={barsHidden || undefined} onPointerDown={keepPeeking}>
          <button className="feedex-mobile-icon" onClick={onClose} aria-label={t('목록으로 돌아가기', 'Back to list')}><ChevronDown size={22} /></button>
          <div role="radiogroup" aria-label={t('본문 보기 방식', 'Article view')} className="feedex-mobile-body-modes">{allowedViewModes.map(({ id, label, Icon }) => <button key={id} role="radio" aria-label={label} aria-checked={mode === id} onClick={() => chooseViewMode(id)}>{id === 'reader' && scrapingReader ? <Loader2 size={16} className="animate-spin" /> : <Icon size={16} />}<span>{label}</span></button>)}{onOpenDirectly && (!slapPost || slapSourceUrl) && <button type="button" aria-haspopup="dialog" aria-label={DIRECT_OPTION.title} title={opensDirectly ? DIRECT_OPTION.onTitle : DIRECT_OPTION.title} data-direct-on={opensDirectly || undefined} onClick={onOpenDirectly}><DIRECT_OPTION.Icon size={16} /><span>{DIRECT_OPTION.label}</span></button>}</div>
          <button className="feedex-mobile-icon" aria-label={t('본문 도구', 'Article tools')} aria-expanded={mobileMenu === 'tools'} onClick={() => setMobileMenu('tools')}><MoreHorizontal size={20} /></button>
        </div>
        {/* 상단 동작 막대 */}
        <div
          ref={toolbarRef}
          data-density={toolbarDensity}
          className={`feedex-reader-toolbar px-4 sm:px-6 py-3 border-b flex flex-wrap items-center gap-2 shrink-0 ${
            isDark
              ? 'bg-slate-900/90 border-slate-800'
              : 'bg-slate-50 border-slate-200'
          }`}
        >
          <div className="feedex-reader-navigation flex shrink-0 items-center gap-1">
            <button type="button" onClick={onClose} aria-label={t('목록으로 돌아가기', 'Back to list')} title={t('목록으로 돌아가기', 'Back to list')} className={`feedex-reader-back feedex-reader-icon ${isDark ? 'border-slate-800 text-slate-300 hover:bg-slate-800' : 'border-slate-200 text-slate-700 hover:bg-slate-100'}`}><ArrowLeft className="w-4 h-4" /></button>

            {/* 읽음/안 읽음 전환 */}
            <button
              type="button"
              onClick={() => onToggleRead(article)}
              aria-label={article.is_read ? t('안 읽음으로 표시', 'Mark as unread') : t('읽음으로 표시', 'Mark as read')}
              aria-pressed={article.is_read}
              title={article.is_read ? t('안읽음으로 표시 (M)', 'Mark as unread (M)') : t('읽음으로 표시 (M)', 'Mark as read (M)')}
              className={`feedex-reader-icon ${
                isDark
                  ? 'bg-slate-900 border-slate-800 text-slate-300 hover:bg-slate-800'
                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
              }`}
            >
              {article.is_read ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400" />
              ) : (
                <Circle className="w-4 h-4" />
              )}
            </button>

            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={!hasPrev}
                onClick={() => onNavigateRelative('prev')}
                aria-label={t('이전 아티클', 'Previous article')}
                title={t('이전 아티클 (↑)', 'Previous article (↑)')}
                className={`feedex-reader-icon disabled:opacity-30 ${
                  isDark
                    ? 'border-slate-800 text-slate-300 hover:bg-slate-800'
                    : 'border-slate-200 text-slate-700 hover:bg-slate-200/70'
                }`}
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                disabled={!hasNext}
                onClick={() => onNavigateRelative('next')}
                aria-label={t('다음 아티클', 'Next article')}
                title={t('다음 아티클 (↓)', 'Next article (↓)')}
                className={`feedex-reader-icon disabled:opacity-30 ${
                  isDark
                    ? 'border-slate-800 text-slate-300 hover:bg-slate-800'
                    : 'border-slate-200 text-slate-700 hover:bg-slate-200/70'
                }`}
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
            {/* 기사 새로고침 */}
            <button
              type="button"
              onClick={() => void refreshArticle()}
              disabled={refreshing}
              aria-label={t('기사 새로고침', 'Refresh article')}
              title={t('기사 새로고침', 'Refresh article')}
              className={`feedex-reader-secondary feedex-reader-icon disabled:cursor-default ${
                isDark
                  ? 'bg-slate-900 border-slate-800 text-slate-300 hover:bg-slate-800 hover:text-emerald-400'
                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
              }`}
            >
              <RotateCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
            </button>

          </div>

          {/* 글 도구 */}
          <div className={`feedex-reader-tools flex flex-wrap items-center gap-1 border-l pl-2 ${isDark ? 'border-slate-800' : 'border-slate-200'}`}>
            {/* 저장 / 북마크 전환 */}
            <button
              type="button"
              onClick={() => onToggleSaved(article)}
              aria-label={article.is_saved ? t('저장 취소', 'Remove from saved') : t('나중에 읽기', 'Read later')}
              aria-pressed={article.is_saved}
              title={t('나중에 읽기 북마크 (S)', 'Read later bookmark (S)')}
              className={`feedex-reader-icon ${
                article.is_saved
                  ? 'bg-indigo-500/15 border-indigo-500/40 text-indigo-400'
                  : isDark
                  ? 'bg-slate-900 border-slate-800 text-slate-300 hover:bg-slate-800'
                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
              }`}
            >
              <Bookmark
                className={`w-4 h-4 ${article.is_saved ? 'fill-current' : ''}`}
              />
            </button>

            {/* 글자 크기 (피드·리더 보기) */}
            {mode !== 'web' && <TextSizeControl className="feedex-reader-text-size" />}

            {/* 웹 보기 배율 */}
            {mode === 'web' && (
              <div
                role="group"
                aria-label={t('사이트 확대·축소', 'Site zoom')}
                className={`feedex-reader-zoom flex items-center rounded-xl border ${
                  isDark
                    ? 'bg-slate-900 border-slate-800 text-slate-300'
                    : 'bg-white border-slate-200 text-slate-700'
                }`}
              >
                <button
                  type="button"
                  onClick={() => changeWebZoom(-1)}
                  disabled={webZoom === WEB_ZOOM_STEPS[0]}
                  title={t('사이트 축소', 'Zoom out site')}
                  aria-label={t('사이트 축소', 'Zoom out site')}
                  className={`p-2 rounded-l-xl transition cursor-pointer disabled:opacity-30 disabled:cursor-default ${
                    isDark ? 'hover:bg-slate-800' : 'hover:bg-slate-100'
                  }`}
                >
                  <ZoomOut className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => changeWebZoom(0)}
                  title={t('100%로 되돌리기', 'Reset to 100%')}
                  aria-label={t(`현재 ${Math.round(webZoom * 100)}%, 100%로 되돌리기`, `${Math.round(webZoom * 100)}% now, reset to 100%`)}
                  className={`feedex-reader-zoom-value min-w-[3rem] py-2 text-xs font-medium tabular-nums transition cursor-pointer ${
                    isDark ? 'hover:bg-slate-800' : 'hover:bg-slate-100'
                  }`}
                >
                  {Math.round(webZoom * 100)}%
                </button>
                <button
                  type="button"
                  onClick={() => changeWebZoom(1)}
                  disabled={webZoom === WEB_ZOOM_STEPS[WEB_ZOOM_STEPS.length - 1]}
                  title={t('사이트 확대', 'Zoom in site')}
                  aria-label={t('사이트 확대', 'Zoom in site')}
                  className={`p-2 rounded-r-xl transition cursor-pointer disabled:opacity-30 disabled:cursor-default ${
                    isDark ? 'hover:bg-slate-800' : 'hover:bg-slate-100'
                  }`}
                >
                  <ZoomIn className="w-4 h-4" />
                </button>
              </div>
            )}

            {/* 링크 복사 */}
            <button
              type="button"
              onClick={() => onCopyLink(article)}
              aria-label={t('링크 복사', 'Copy link')}
              title={t('링크 복사 (C)', 'Copy link (C)')}
              className={`feedex-reader-secondary feedex-reader-icon ${
                isDark
                  ? 'bg-slate-900 border-slate-800 text-slate-300 hover:bg-slate-800 hover:text-emerald-400'
                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
              }`}
            >
              <Link2 className="w-4 h-4" />
            </button>

            <button type="button" aria-label={t('글 공유', 'Share article')} title={t('글 공유 (단축키: H)', 'Share article (shortcut: H)')} aria-expanded={shareDialogOpen} aria-haspopup="dialog" onClick={openShare}
              className={`feedex-reader-icon ${isDark ? 'bg-slate-900 border-slate-800 text-slate-300 hover:bg-slate-800' : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'}`}>
              <Share2 className="w-4 h-4" />
            </button>

            {/* 번역 버튼 */}
            <button
              type="button"
              onClick={toggleTranslation}
              aria-label={translateAction}
              aria-pressed={showTranslation}
              title={translateAction}
              className={`feedex-reader-secondary feedex-reader-icon ${showTranslation
                ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-400'
                : isDark ? 'bg-slate-900 border-slate-800 text-slate-300 hover:bg-slate-800 hover:text-emerald-400' : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'}`}
            >
              {translating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Languages className="w-4 h-4" />}
            </button>

            {/* 좁을 때만 보이는 더보기. 숨긴 버튼(새로고침, 링크 복사, 번역)을 여기서 쓴다. */}
            <details ref={toolbarMoreRef} className="feedex-reader-more">
              <summary aria-label={t('더 보기', 'More')} title={t('더 보기', 'More')} className={`feedex-reader-icon list-none ${isDark ? 'bg-slate-900 border-slate-800 text-slate-300 hover:bg-slate-800' : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'}`}><MoreHorizontal className="w-4 h-4" /></summary>
              <div className="feedex-reader-more-menu" role="menu">
                <button type="button" role="menuitem" disabled={refreshing} onClick={() => { closeToolbarMore(); void refreshArticle(); }}><RotateCw className="w-4 h-4" aria-hidden="true" />{t('기사 새로고침', 'Refresh article')}</button>
                <button type="button" role="menuitem" onClick={() => { closeToolbarMore(); onCopyLink(article); }}><Link2 className="w-4 h-4" aria-hidden="true" />{t('링크 복사', 'Copy link')}</button>
                <button type="button" role="menuitem" aria-pressed={showTranslation} onClick={() => { closeToolbarMore(); toggleTranslation(); }}>{translating ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Languages className="w-4 h-4" aria-hidden="true" />}{translateAction}</button>
              </div>
            </details>
            {/* AI 요약 버튼 */}
            {canSummarize && <button
              type="button"
              onClick={toggleAiSummary}
              aria-label={aiAction}
              aria-pressed={aiOpen}
              title={aiAction}
              className={`shrink-0 h-8 px-2.5 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 border transition cursor-pointer ${
                aiOpen
                  ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-400'
                  : 'bg-emerald-500 hover:bg-emerald-400 border-emerald-500 text-slate-950 shadow-xs'
              }`}
            >
              {summarizing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" />
              )}
              <span className="feedex-reader-control-label">{t('요약', 'Summary')}</span>
            </button>}
          </div>

          {/* 본문 보기: 피드 본문 / 리더(전체 기사) / 웹 페이지 */}
          <div
            role="radiogroup"
            aria-label={t('본문 보기 방식', 'Article view')}
            className={`feedex-reader-view ml-auto flex shrink-0 items-center rounded-xl border p-0.5 ${
              isDark ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'
            }`}
          >
            {[...allowedViewModes, ...(onOpenDirectly && (!slapPost || slapSourceUrl) ? [{ id: 'direct', ...DIRECT_OPTION } as const] : [])].map(({ id, label, title, Icon }) => {
              // 선택 표시는 지금 보이는 보기를 따른다. 원문 바로 열기는 목록에서 누를 때의 동작이라 선택으로 보이지 않게 하고, 켜져 있는지는 설명으로만 알린다.
              const selected = id !== 'direct' && mode === id;
              const directOn = id === 'direct' && opensDirectly;
              return (
                <button
                  key={id}
                  type="button"
                  role={id === 'direct' ? undefined : 'radio'}
                  aria-haspopup={id === 'direct' ? 'dialog' : undefined}
                  aria-label={id === 'direct' ? DIRECT_OPTION.title : label}
                  aria-checked={id === 'direct' ? undefined : selected}
                  title={directOn ? DIRECT_OPTION.onTitle : title}
                  data-direct-on={directOn || undefined}
                  onClick={() => id === 'direct' ? onOpenDirectly?.() : chooseViewMode(id)}
                  className={`feedex-reader-view-option h-7 px-2 rounded-lg text-xs font-medium inline-flex items-center justify-center gap-1 transition cursor-pointer ${
                    selected
                      ? isDark
                        ? 'bg-slate-700 text-white'
                        : 'bg-slate-900 text-white'
                      : isDark
                      ? 'text-slate-400 hover:text-white'
                      : 'text-slate-500 hover:text-slate-900'
                  }`}
                >
                  {id === 'reader' && scrapingReader ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Icon className="w-3.5 h-3.5" />
                  )}
                  <span className="feedex-reader-control-label">{label}</span>
                </button>
              );
            })}
          </div>

        </div>

        {siteShown ? (
          <div ref={webViewRef} className="feedex-web-view relative flex-1 min-h-0 flex flex-col" data-scroll-hidden={barsHidden || undefined} data-framed={framed || undefined}>
            {/* 사이트가 밀리는 판 안에 보일 때는 요약·번역 안내 칸도 판 안(사이트 바로 위)에 둔다. 여기는 판을 쓰지 않는 경우다. */}
            {!webTopInPager && webTop}
            {nativeWeb ? (<>
              <WebStatusBar key={article.id} url={effectiveUrl} isDark={isDark} hidden={false} canLogin={false} notice={effectiveUrl} shortNotice={siteHost(effectiveUrl)}>
                <button type="button" onClick={() => nativeBridge()?.postMessage({ type: 'openExternal', url: effectiveUrl })} className="inline-flex items-center gap-1 hover:underline">
                  <WebLabel short={t('브라우저', 'Browser')} long={t('브라우저에서 열기', 'Open in browser')} /><ExternalLink className="w-3 h-3" aria-hidden="true" />
                </button>
              </WebStatusBar>
              {slapContextBar}
              {/* 맥 앱이 이 자리에 원문 화면을 겹쳐 띄운다. */}
              <div ref={nativeSlotRef} data-native-article className="relative flex-1 min-h-0 bg-white" />
            </>) : mobileOriginal ? (
              <div className="feedex-web-fill flex flex-1 flex-col items-center justify-center gap-4 px-8 text-center">
                <p className="text-sm text-slate-500 dark:text-slate-400">{t('4Pillars의 보안 확인은 원문에서 진행할 수 있어요.', 'Complete 4Pillars’ security check on the original site.')}</p>
                <a href={mobileOriginal.href} target={separateOriginal ? '_blank' : undefined} rel="noreferrer" onClick={(event) => { if (!separateOriginal && leavesForOriginal(event)) onLeaveForOriginal?.(); }}
                  className="inline-flex items-center gap-2 rounded-xl bg-emerald-500 px-4 py-3 text-sm font-semibold text-slate-950">
                  {t('원문에서 읽기', 'Read on the original')} <ExternalLink size={15} aria-hidden="true" />
                </a>
              </div>
            ) : (<>
            <WebStatusBar
              key={article.id}
              url={effectiveUrl}
              isDark={isDark}
              hidden={barsHidden}
              canLogin={!xPost}
              busy={webPreviewShown || frameLoading}
              notice={webStatus?.notice ?? ''}
              shortNotice={webStatus?.short ?? ''}
              onLeave={onLeaveForOriginal}
            >
              {webCopyShown && !xWaiting && webCopy?.textOnly && <button type="button" onClick={showWebCopy} className="hover:underline"><WebLabel short={t('원래 모양', 'Original layout')} long={t('원래 모양 다시 받기', 'Get the original layout again')} /></button>}
              {webCopyShown && !copyFor?.retrying && (copyFor?.partial || (xWaiting && xFailed)) && <button type="button" onClick={showWebCopy} disabled={refreshing} className="hover:underline">{t('다시 시도', 'Try again')}</button>}
              {webFrameShown && <button type="button" onClick={showWebCopy} className="hover:underline"><WebLabel short={isDark ? t('다크 사본', 'Dark copy') : t('사본으로', 'Copy')} long={isDark ? t('다크 웹 사본으로 보기', 'View as a dark web copy') : t('웹 사본으로 보기', 'View as a web copy')} /></button>}
              {webFrameShown && mobileTableSite && <button type="button" onClick={() => setFitOriginalTable(!fitOriginalTable)} className="hover:underline">{fitOriginalTable ? t('기본 크기', 'Default size') : t('표 너비 맞춤', 'Fit tables')}</button>}
              {/* X 글은 공개 미러로 보여 주므로, 로그인한 상태로 보려면 X에서 연다. 다른 글의 원문은 막대가 이 창에서 연다. */}
              {webStatus?.xUrl && (
                <a href={webStatus.xUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 hover:underline">
                  {t('X에서 열기', 'Open on X')}<ExternalLink className="w-3 h-3" aria-hidden="true" />
                </a>
              )}
            </WebStatusBar>
            {webCopyShown ? (
              <>
                <WebPager enabled={isMobile} onBack={onClose}>
                <div className="feedex-web-page flex flex-1 min-h-0 flex-col">
                {webTop}
                <div className="relative flex-1 min-h-0 overflow-hidden feedex-web-frame">
                  {/*
                    * 스크립트는 스크롤 알림용으로만 돈다. 사본은 정리돼 있고 보안 정책이 나머지를 막는다.
                    * allow-same-origin이 없으므로 앱에 닿을 수 없고, X 글 링크는 앱에 알리고, 나머지 링크는 새 탭에서 연다.
                    */}
                  {/* 완성된 사본은 새 프레임에서 그린다. 미리보기 프레임이 다 그릴 때까지 위를 덮고 있다. */}
                  {!xWaiting && (
                    <iframe
                      ref={copyRef}
                      key={`copy-${article.id}-ready`}
                      srcDoc={copyHtml}
                      onLoad={() => { insetCopy.current(); setHoldingPreview(null); }}
                      title={article.title}
                      className="absolute left-0 top-0 border-0 feedex-web-frame"
                      style={copyFrameStyle}
                      sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
                      referrerPolicy="no-referrer"
                    />
                  )}
                  {/* 미리보기 프레임. 사본이 도착해도 같은 프레임을 그대로 두므로 다시 불러오지 않는다. */}
                  {(xWaiting || holdingPreview?.articleId === article.id) && (
                    <iframe
                      ref={xWaiting ? copyRef : undefined}
                      key={`copy-${article.id}-preview`}
                      srcDoc={xWaiting ? xPreview : holdingPreview!.html}
                      onLoad={xWaiting ? () => insetCopy.current() : undefined}
                      title={article.title}
                      aria-hidden={xWaiting ? undefined : true}
                      tabIndex={xWaiting ? undefined : -1}
                      className="absolute left-0 top-0 border-0 feedex-web-frame"
                      style={xWaiting ? copyFrameStyle : { ...copyFrameStyle, zIndex: 1, pointerEvents: 'none' }}
                      sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
                      referrerPolicy="no-referrer"
                    />
                  )}
                  {activeYouTube && (
                    <div
                      ref={ytOverlayRef}
                      className="absolute z-10 overflow-hidden rounded-xl bg-black shadow-lg"
                      style={{
                        left: `${activeYouTube.rect[0] * webZoom}px`,
                        top: `${activeYouTube.rect[1] * webZoom}px`,
                        width: `${activeYouTube.rect[2] * webZoom}px`,
                        height: `${activeYouTube.rect[3] * webZoom}px`,
                      }}
                    >
                      <iframe
                        key={`${activeYouTube.id}:${activeYouTube.start}`}
                        src={youtubeEmbedSrc(activeYouTube.id, activeYouTube.start, true)}
                        title={t('YouTube 동영상', 'YouTube video')}
                        className="h-full w-full border-0"
                        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                        allowFullScreen
                        referrerPolicy="strict-origin-when-cross-origin"
                      />
                      <button
                        type="button"
                        onClick={closeYouTube}
                        aria-label={t('동영상 닫기', 'Close video')}
                        title={t('동영상 닫기', 'Close video')}
                        className="absolute right-2 top-2 z-20 flex h-7 w-7 items-center justify-center rounded-full bg-slate-950/80 text-xs font-bold text-white hover:bg-slate-900 cursor-pointer"
                      >
                        ✕
                      </button>
                    </div>
                  )}
                </div>
                </div>
                </WebPager>
              </>
            ) : !frame || frame.articleId !== article.id ? (
              <WebLoading />
            ) : frame.embeddable ? (
              <>
                <WebPager enabled={isMobile && (!mobileTableSite || fitOriginalTable)} onBack={onClose}>
                <div className="feedex-web-page flex flex-1 min-h-0 flex-col">
                {webTop}
                <div ref={framePaneRef} data-wide-frame={mobileTableSite && !fitOriginalTable || undefined} className="relative flex-1 min-h-0 overflow-hidden feedex-web-frame">
                  <iframe
                    key={`${article.id}:${frameReloads}`}
                    src={frame.url}
                    title={article.title}
                    className="absolute left-0 top-0 border-0 feedex-web-frame"
                    style={{ ...originalFrameStyle, ...(mobileTableSite && !fitOriginalTable ? { width: `max(${originalFrameStyle.width}, ${ORIGINAL_TABLE_WIDTH}px)` } : {}), colorScheme: isDark ? 'dark' : 'light' }}
                    sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms allow-storage-access-by-user-activation"
                    onError={showWebCopy}
                    onLoad={() => setLoadedFrame(article.id)}
                    referrerPolicy="strict-origin-when-cross-origin"
                  />
                  {frameLoading && <WebLoading overlay />}
                </div>
                </div>
                </WebPager>
              </>
            ) : webCopy?.articleId !== article.id ? (
              <WebLoading />
            ) : (
              <div className="feedex-web-fill flex-1 flex flex-col items-center justify-center gap-4 px-8 text-center">
                <Globe className="w-9 h-9 text-slate-400" aria-hidden="true" />
                <p className={`text-sm ${isDark ? 'text-slate-300' : 'text-slate-600'}`}>
                  {webCopy?.articleId === article.id && webCopy.error ? webCopy.error : frame.reason === 'challenge' ? t('사이트의 보안 확인 때문에 웹 보기를 열 수 없어요.', 'The site’s security check prevents the web view.') : frame.reason === 'http' ? t('사이트에서 페이지를 불러오지 못했어요.', 'The site could not load the page.') : t('이 사이트는 다른 서비스 안에서 열리지 않도록 막아 두었어요.', 'This site does not allow being opened inside another service.')}
                </p>
                {webCopy?.articleId === article.id && webCopy.retrying && <p className={`-mt-2 text-xs ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>{t('사이트가 잠깐 막은 것일 수 있어요. 이 글을 보고 계시는 동안 잠시 뒤 자동으로 다시 받아 볼게요.', 'The site may be blocking requests briefly. While you’re on this article, it will try again automatically.')}</p>}
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button type="button" className="feedex-cache-clear" onClick={showWebCopy}>{t('웹 사본 다시 시도', 'Retry web copy')}</button>
                  <button type="button" className="feedex-cache-clear" onClick={() => setFrame({ articleId: article.id, embeddable: true, url: effectiveUrl })}>{t('원본 다시 표시', 'Show the original again')}</button>
                  <a
                    href={frame.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-semibold inline-flex items-center gap-1.5 transition"
                  >
                    {t('새 창에서 열기', 'Open in a new window')}
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                  <button
                    type="button"
                    onClick={() => chooseViewMode('reader')}
                    className={`px-4 py-2 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 transition cursor-pointer ${
                      isDark
                        ? 'border-slate-700 text-slate-200 hover:bg-slate-800'
                        : 'border-slate-200 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <BookOpen className="w-3.5 h-3.5" />
                    {t('리더로 보기', 'Open in Reader')}
                  </button>
                </div>
              </div>
            )}
            </>)}
          </div>
        ) : (
        <div ref={bodyRef} tabIndex={0} aria-label={t('본문 내용', 'Article content')} className={`feedex-reader-content flex-1 min-h-0 overflow-y-auto overscroll-contain px-5 sm:px-8 ${slapFeedActive ? 'py-4 space-y-4' : 'py-6 space-y-6'}${slapInlineX ? ' feedex-slap-x-reader' : ''}`}>
          {slapContextBar}
          {translationFeedback}
          {article.body_deferred && <div role="status" className="flex items-center gap-2 text-sm text-slate-400">{article.body_load_error ? <><span>{t('본문을 가져오지 못했습니다.', 'Could not load the text.')}</span><button className="text-emerald-500" onClick={() => onUpdateArticleFields(article.id, { body_load_error: false })}>{t('다시 시도', 'Try again')}</button></> : <><Loader2 size={16} className="animate-spin" /><span>{t('본문 불러오는 중…', 'Loading text…')}</span></>}</div>}
          {/* 글 정보 머리글. Slap 메시지는 대화처럼 보낸 사람을 먼저 보여 준다. 제목은 메시지 첫 줄을 딴 것이라 따로 쓰지 않는다. */}
          {slapFeedActive ? (
            <div className="feedex-slap-head">
              <div className="flex items-center gap-3 min-w-0">
                <SlapAvatar name={article.author} className="h-10 w-10 text-base" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2 min-w-0">
                    <span className={`truncate text-[15px] font-semibold ${isDark ? 'text-white' : 'text-slate-900'}`}>{article.author || 'Slap'}</span>
                    <time
                      dateTime={article.published_at}
                      title={new Date(article.published_at).toLocaleString(locale(), { year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                      className="shrink-0 text-xs text-slate-400"
                    >
                      {formatRelativeTime(article.published_at)}
                    </time>
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5 min-w-0 text-xs text-slate-400">
                    <SlapLogo className="w-3.5 h-3.5 rounded-sm shrink-0" />
                    <span className="truncate font-medium text-emerald-500">{article.feed_title}</span>
                    {article.folder_name && <span className="truncate">· {article.folder_name}</span>}
                    {slapReply && <span className="shrink-0">· ↳ {t('스레드 답글', 'Thread reply')}</span>}
                  </div>
                </div>
              </div>
            </div>
          ) : (
          <div className="space-y-3 border-b pb-6 border-slate-800/60">
            <div className="flex flex-wrap items-center gap-2 text-xs text-emerald-400 font-medium">
              {article.feed_favicon ? (
                <img
                  src={article.feed_favicon}
                  alt=""
                  className="w-4 h-4 rounded-sm"
                />
              ) : (
                <Rss className="w-4 h-4" />
              )}
              <span>{article.feed_title}</span>
              {article.folder_name && (
                <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300">
                  {article.folder_name}
                </span>
              )}
              <span className="text-slate-500">·</span>
              <span className="text-slate-400" title={article.date_source === 'original' ? t('원문 발행일', 'Publish date from the original') : t('피드에서 제공한 발행일', 'Publish date from the feed')}>
                {checkingDate ? t('원문 발행일 확인 중…', 'Checking the original publish date…') : article.date_source === 'updated' || article.date_source === 'collected' ? t('발행일 미제공', 'No publish date') : <>
                {article.date_source !== 'original' && t('피드 제공 · ', 'From feed · ')}
                {new Date(article.published_at).toLocaleString(locale(), {
                  year: 'numeric',
                  month: 'long',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                })}{' '}
                ({formatRelativeTime(article.published_at)})
                </>}
              </span>
              {article.author && (
                <>
                  <span className="text-slate-500">·</span>
                  <span className="text-slate-300">{article.author}</span>
                </>
              )}
            </div>

            {/* X 대화 번역은 큰 제목을 한 번 더 쓰지 않는다. */}
            {!showingXTranslation && <h1
              className={`text-2xl sm:text-3xl font-extrabold leading-tight tracking-tight ${
                isDark ? 'text-white' : 'text-slate-900'
              }`}
            >
              {showTranslation ? translation!.title : slapPost ? article.title.replace(/^↳\s*/, '') : article.title}
            </h1>}
          </div>
          )}

          {/* 번역해서 보여 주는 중이라는 작은 표시. 누르면 원문으로 돌아간다. */}
          {showTranslation && <div role="status" className="feedex-translation-bar">
            <Languages className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 truncate">{translation!.source === 'full' && translation!.bodySource === 'feed' ? t('피드 본문만 번역', 'Feed text translated') : t(`${translation!.provider === 'deepl' ? 'DeepL' : 'Workers AI'} 번역`, `Translated by ${translation!.provider === 'deepl' ? 'DeepL' : 'Workers AI'}`)}</span>
            {canOpenArticleInDeepL && translation!.provider !== 'deepl' && <button type="button" onClick={openArticleInDeepL}>{t('DeepL에서 보기', 'View in DeepL')}</button>}
            <button type="button" onClick={() => setTranslated(false)}>{t('원문 보기', 'Show original')}</button>
          </div>}

          {/* Cloudflare Workers AI 요약 카드 */}
          {aiOpen && (currentAiSummary || summarizing || summaryError) && <AiSummaryCard isDark={isDark} summarizing={summarizing} summary={currentAiSummary} error={summaryError} onRegenerate={() => handleSummarizeAI(true)} onClose={toggleAiSummary} loadingLabel={xPost ? t('X 대화를 요약하는 중…', 'Summarizing the X conversation…') : undefined} />}

          {/* 대표 썸네일 이미지 (contentHtml에 이미 들어 있지 않을 때). X 대화 번역은 작성자 줄과 사진을 본문에 함께 보여 주므로 넣지 않는다.
              Slap 메시지는 메시지에 든 사진·카드만 보여 주고, 목록용 대표 그림을 위에 크게 얹지 않는다. */}
          {article.thumbnail_url && !showingXTranslation && !slapFeedActive &&
            !bodyShowsImage(activeHtml, article.thumbnail_url) && (
              <div className="rounded-2xl overflow-hidden border border-slate-800/60">
                <img
                  src={shownThumbnail(article.thumbnail_url, article) || undefined}
                  alt={article.title}
                  className="w-full max-h-96 object-cover"
                  onError={(e) => {
                    (e.currentTarget as HTMLImageElement).style.display = 'none';
                  }}
                />
              </div>
            )}

          {/* 리더 보기 상태: 불러오는 중이거나 피드 본문으로 대신 보여 주는 중 */}
          {mode === 'reader' && !showingReader && (scrapingReader || (readerFailed && !bodyless)) && (
            <div
              className={`px-3.5 py-2 rounded-xl border text-xs flex items-center gap-2 ${
                isDark ? 'border-slate-800 text-slate-400' : 'border-slate-200 text-slate-500'
              }`}
            >
              {scrapingReader ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>{bodyless ? t('원문에서 본문을 불러오는 중이에요.', 'Loading the text from the original.') : t('원문에서 전체 본문을 불러오는 중이에요. 그동안 피드 본문을 보여드려요.', 'Loading the full text from the original. Showing the feed text meanwhile.')}</span>
                </>
              ) : (
                <span>{t('원문 전체 본문을 불러오지 못해 피드 본문을 보여드려요.', 'Could not load the full text, so the feed text is shown.')}</span>
              )}
            </div>
          )}

          {/* 본문 HTML. 피드에 본문이 없으면 어디서 읽을 수 있는지 안내한다 */}
          {bodyless && !showTranslation ? (
            !scrapingReader && (
              <div className={`rounded-2xl border p-6 text-center ${isDark ? 'border-slate-800 bg-slate-900/50' : 'border-slate-200 bg-slate-50'}`}>
                <p className="text-sm font-semibold">{readerFailed ? t('원문 본문을 불러오지 못했어요', 'Could not load the original text') : t('이 글은 피드에 본문이 없어요', 'This feed has no text for this article')}</p>
                <p className="mt-2 text-xs leading-relaxed text-slate-400">
                  {readerFailed
                    ? t('사이트에서 본문을 가져오지 못했습니다. 잠시 후 다시 시도하거나 원문 사이트에서 읽어 주세요.', 'Could not get the text from the site. Try again later or read it on the original site.')
                    : t('원문 사이트에서 읽거나, 리더 보기로 본문을 불러와 보세요.', 'Read it on the original site, or load the text with Reader.')}
                </p>
                <div className="mt-4 flex flex-wrap justify-center gap-2">
                  <a
                    href={effectiveUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-semibold inline-flex items-center gap-1.5 transition"
                  >
                    <span>{slapPost && !slapSourceUrl ? t('Slap에서 보기', 'Open in Slap') : t('원문 사이트에서 읽기', 'Read on the original site')}</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                  {(!slapPost || (slapSourceUrl && !xPost)) && (mode !== 'reader' || readerFailed) && (
                    <button
                      type="button"
                      onClick={() => chooseViewMode('reader')}
                      className={`px-4 py-2 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${isDark ? 'border-slate-700 hover:bg-slate-800' : 'border-slate-300 hover:bg-slate-100'}`}
                    >
                      <BookOpen className="w-3.5 h-3.5" />
                      <span>{readerFailed ? t('본문 다시 불러오기', 'Reload text') : t('리더로 보기', 'Open in Reader')}</span>
                    </button>
                  )}
                </div>
              </div>
            )
          ) : (
            <ArticleBody
              html={showTranslation ? translation!.html : activeHtml}
              onOpenXPost={xPost || slapPost ? onOpenXPost : undefined}
              onOpenSharedUrl={slapFeedActive ? openSlapSharedInApp : undefined}
              xThread={showingXTranslation}
              slapFeed={slapBodyStyled}
              slapInlineUrl={slapInlineOriginal || slapInlineX ? slapSourceUrl : null}
              slapInlineText={slapInlineX && slapXThread?.articleId === article.id ? slapXThread.mainText : undefined}
              slapWebsiteUrl={slapPageKind === 'site' ? slapSourceUrl : null}
              base={article.url}
              title={showingXTranslation ? undefined : showTranslation ? translation!.title : showingReader ? article.title : undefined}
              style={{ fontSize: `calc(var(--feedex-article-font) * ${fontScale})` }}
              className={`feedex-article-content ${showingXTranslation ? 'feedex-x-translation ' : ''}${slapBodyStyled ? 'feedex-slap-feed ' : ''}${
                isDark ? 'text-slate-200' : 'text-slate-800'
              }`}
            />
          )}

          {/* Slap 메시지가 공유한 기사 본문. 메시지 바로 아래에 이어 읽게 한다. */}
          {slapInlineOriginal && slapSourceUrl && article.full_content_html && !bodyless && (
            <section aria-label={t('링크 원문', 'Linked article')} className="feedex-slap-original">
              <div className="feedex-slap-original-head">
                <BookOpen className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span className="shrink-0">{t('링크 원문', 'Linked article')}</span>
                <span className="truncate text-slate-400">· {siteHost(slapSourceUrl)}</span>
              </div>
              <ArticleBody
                html={article.full_content_html}
                base={slapSourceUrl}
                title={article.title.replace(/^↳\s*/, '')}
                style={{ fontSize: `calc(var(--feedex-article-font) * ${fontScale})` }}
                className={`feedex-article-content feedex-slap-linked-article ${isDark ? 'text-slate-200' : 'text-slate-800'}`}
              />
            </section>
          )}

          {slapInlineX && slapSourceUrl && (
            <section aria-label={t('X 원문', 'X post')} className="feedex-slap-original">
              <div className="feedex-slap-original-head">
                <Globe className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span className="shrink-0">{t('X 원문', 'X post')}</span>
              </div>
              {slapXThread?.articleId === article.id && slapXThread.html ? (
                <ArticleBody
                  html={slapXThread.html}
                  base={slapSourceUrl}
                  xThread
                  onOpenXPost={onOpenXPost}
                  style={{ fontSize: `calc(var(--feedex-article-font) * ${fontScale})` }}
                  className="feedex-article-content feedex-x-translation feedex-slap-x-thread"
                />
              ) : slapXThread?.articleId === article.id && slapXThread.failed ? (
                <div className="flex flex-wrap items-center gap-2 text-sm text-slate-400">
                  <span>{t('X 글을 불러오지 못했어요.', 'Could not load the X post.')}</span>
                  <button type="button" className="text-emerald-500 font-semibold" onClick={() => setSlapXRetry((value) => value + 1)}>{t('다시 시도', 'Try again')}</button>
                  <button type="button" className="text-emerald-500 font-semibold" onClick={() => chooseViewMode('web')}>{t('웹으로 보기', 'View on web')}</button>
                </div>
              ) : (
                <div role="status" className="flex items-center gap-2 text-sm text-slate-400">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{t('X 글을 불러오는 중…', 'Loading the X post…')}</span>
                </div>
              )}
            </section>
          )}

          {/* 아래쪽 원문 기사 안내 */}
          <div
            className={`${slapFeedActive ? 'mt-6 pt-4' : 'mt-10 pt-6'} border-t flex flex-wrap items-center justify-between gap-4 ${
              isDark ? 'border-slate-800' : 'border-slate-200'
            }`}
          >
            {/* Slap 메시지 보기는 위 머리글에 채널이 이미 있어 아래 출처 줄을 되풀이하지 않는다. */}
            {slapFeedActive ? <span aria-hidden="true" /> : slapPost ? (
              <div className="text-xs text-slate-400 inline-flex items-center gap-1.5 min-w-0">
                <SlapLogo className="w-3.5 h-3.5 rounded-sm shrink-0" />
                <span className="truncate">Slap · <span className="font-medium">{article.feed_title}</span></span>
              </div>
            ) : (
              <div className="text-xs text-slate-400">
                {t('원문 출처', 'Source')}: <span className="font-medium">{article.feed_title}</span>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
              {slapPost && slapSourceUrl && (
                <a
                  href={slapSourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={`px-3.5 py-2 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 transition ${
                    isDark ? 'border-slate-700 text-slate-200 hover:bg-slate-800' : 'border-slate-300 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <span>{t('링크 열기', 'Open link')}</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
              {/* Slap 메시지는 늘 Slap 메시지 자체가 주 단추다. 공유 링크는 위의 보조 단추로 연다. */}
              <a
                href={slapPost ? article.url : effectiveUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-semibold inline-flex items-center gap-1.5 transition"
              >
                <span>{slapPost ? t('Slap에서 보기', 'Open in Slap') : t('원문 사이트에서 보기', 'View on the original site')}</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </div>
          </div>
        </div>
        )}
        <nav
          aria-label={t('본문 조작', 'Article actions')}
          className="feedex-mobile-dock feedex-mobile-reader-dock lg:hidden"
          data-collapsed={barsHidden || undefined}
          onPointerDown={barsHidden ? undefined : keepPeeking}
        >
          {barsHidden ? (
            <button
              type="button"
              className="feedex-dock-peek-btn"
              aria-label={t('메뉴 보이기', 'Show menu')}
              onPointerDown={(e) => {
                e.stopPropagation();
                try { navigator.vibrate?.(10); } catch {}
                peekOpenedAt.current = Date.now();
                setPeek(1);
              }}
              onClick={(e) => {
                e.stopPropagation();
                setPeek(1);
              }}
            >
              <span className="feedex-dock-peek-dots" aria-hidden="true">
                <span /><span /><span /><span />
              </span>
            </button>
          ) : (
            <span className="feedex-dock-peek-dots" aria-hidden="true">
              <span /><span /><span /><span />
            </span>
          )}
          {/* 접힌 알약 안의 버튼은 보이지 않으므로 눌리거나 초점을 받지 않게 한다. */}
          {/* 알약을 누른 손을 떼며 생기는 클릭이 방금 펼쳐진 자리의 버튼(이전·다음 글 등)을 누르지 않게 잠깐 막는다. */}
          <div className="feedex-dock-actions" aria-hidden={barsHidden || undefined} inert={barsHidden || undefined}
            onClickCapture={(event) => { if (Date.now() - peekOpenedAt.current < 450) { event.preventDefault(); event.stopPropagation(); } }}>
            <button aria-label={article.is_read ? t('안 읽음으로 표시', 'Mark as unread') : t('읽음으로 표시', 'Mark as read')} aria-pressed={article.is_read} onClick={() => onToggleRead(article)}>{article.is_read ? <CheckCircle2 size={19} /> : <Circle size={19} />}</button>
            <button aria-label={article.is_saved ? t('저장 취소', 'Remove from saved') : t('나중에 읽기', 'Read later')} aria-pressed={article.is_saved} onClick={() => onToggleSaved(article)}><Bookmark size={19} fill={article.is_saved ? 'currentColor' : 'none'} /></button>
            <button aria-label={t('이전 아티클', 'Previous article')} disabled={!hasPrev} onClick={() => onNavigateRelative('prev')}><ChevronLeft size={21} /></button>
            <button aria-label={t('다음 아티클', 'Next article')} disabled={!hasNext} onClick={() => onNavigateRelative('next')}><ChevronRight size={21} /></button>
            <button aria-label={t('글 공유', 'Share article')} aria-expanded={shareDialogOpen || mobileMenu === 'share'} onClick={openShare}><Share2 size={18} /></button>
            <button aria-label={canSummarize ? t('번역 및 AI 요약', 'Translation and AI summary') : t('번역', 'Translation')} aria-expanded={mobileMenu === 'assist'} onClick={() => setMobileMenu('assist')}>{translating || summarizing ? <Loader2 size={19} className="animate-spin" /> : <Sparkles size={19} />}</button>
          </div>
        </nav>
        {shareDialogOpen && <ArticleShareMenu article={article} isDark={isDark} isMobile={isMobile} onClose={closeShareDialog} onCopyLink={copySharedArticle} onNotice={onNotice} />}
        {isMobile && mobileMenu && <>
          <button type="button" className="feedex-reader-menu-backdrop" aria-label={t('메뉴 닫기', 'Close menu')} onClick={closeMobileMenu} />
          {mobileMenu === 'tools' ? <div className="feedex-mobile-reader-menu" aria-label={t('본문 도구', 'Article tools')}>
            {/* 위쪽 ... 메뉴에서도 요약을 바로 열 수 있게 맨 위에 둔다. 아래 막대의 번역·요약 메뉴와 같은 동작이다. */}
            {canSummarize && <button aria-pressed={aiOpen} onClick={() => { closeMobileMenu(); toggleAiSummary(); }}>{summarizing ? <Loader2 size={18} className="animate-spin" /> : <Sparkles size={18} />}{aiAction}</button>}
            {canOpenArticleInDeepL && <button onClick={() => { closeMobileMenu(); openArticleInDeepL(); }}><ExternalLink size={18} />{t('DeepL에서 번역', 'Translate in DeepL')}</button>}
            <button disabled={refreshing} onClick={() => { closeMobileMenu(); void refreshArticle(); }}><RotateCw size={18} className={refreshing ? 'animate-spin' : undefined} />{t('기사 새로고침', 'Refresh article')}</button>
            <p className="feedex-mobile-menu-label">{siteShown ? t('사이트 확대·축소', 'Site zoom') : t('글자 크기', 'Text size')}</p>
            {sizeControl('feedex-mobile-zoom')}
            {slapPost && slapSourceUrl && <a href={slapSourceUrl} target="_blank" rel="noopener noreferrer" onClick={closeMobileMenu}><ExternalLink size={18} />{t('링크 열기', 'Open link')}</a>}
            <a href={article.url} target="_blank" rel="noopener noreferrer" onClick={closeMobileMenu}><ExternalLink size={18} />{slapPost ? t('Slap에서 열기', 'Open in Slap') : t('원문 사이트 열기', 'Open original site')}</a>
          </div> : mobileMenu === 'share' ? <ArticleShareMenu article={article} isDark={isDark} isMobile popover onClose={closeMobileMenu} onCopyLink={copySharedArticle} onNotice={onNotice} /> : <div className="feedex-mobile-reader-menu feedex-mobile-assist-menu" aria-label={t('번역 및 AI 요약', 'Translation and AI summary')}>
            <button aria-pressed={showTranslation} onClick={() => { closeMobileMenu(); toggleTranslation(); }}>{translating ? <Loader2 size={18} className="animate-spin" /> : <Languages size={18} />}{translateAction}</button>
            {canSummarize && <button aria-pressed={aiOpen} onClick={() => { closeMobileMenu(); toggleAiSummary(); }}><Sparkles size={18} />{aiAction}</button>}
          </div>}
        </>}
      </div>
    </div>
  );
};
