import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BadgeCheck, CalendarDays, ChevronLeft, ExternalLink, Link2, Loader2, MapPin, RefreshCw } from 'lucide-react';
import { ApiError, apiRequest, type ArticleItem } from '../client/api';
import { parseXPost } from '../client/xTimeline';
import { useXAvatars } from '../client/xAvatars';
import { inNativeApp, nativeBridge } from '../client/nativeApp';
import { openInApp } from '../client/share';
import { opensOriginalSeparately } from '../client/originalWindow';
import { X_PROFILE_EVENT } from '../client/xPostFrame';
import { XPostRow } from './XTimeline';
import { XPostPanel } from './XPostPanel';
import { WebPager } from './ArticleDrawer';
import { pushReaderLayer, type ReaderLayer } from '../client/navigation';
import { useMobileViewport } from '../client/mobile';
import { locale, t } from '../shared/i18n';
import type { XOlderPage } from '../server/xFeed';

export interface XProfileTarget { articleId: string; url: string }
/** 서버(xProfileCard.ts)가 미러 계정 페이지에서 읽은 프로필 칸. 못 읽으면 null이다. */
export interface XProfileCard {
  name: string; username: string; verified: boolean; avatar: string | null; banner: string | null; bio: string;
  location: string | null; website: { href: string; label: string } | null; joinedAt: string | null;
  stats: { posts: number | null; following: number | null; followers: number | null; likes: number | null };
}
interface ProfilePage {
  articles: { guid: string; title: string; url: string; contentHtml: string | null; publishedAt: string }[];
  older: XOlderPage | null;
}
interface ProfileResponse extends ProfilePage {
  feed: { title: string; htmlUrl: string; faviconUrl: string | null };
  profile?: XProfileCard | null;
  // 미러가 잠깐 막혀 feedex에 받아 둔 글을 대신 돌려줬을 때. retryAfter초 뒤 다시 불러온다.
  stale?: boolean; retryAfter?: number | null;
}
// 미러가 막혔을 때 저절로 다시 불러오는 횟수와 가장 긴 대기 시간.
const AUTO_RETRIES = 3, MAX_WAIT_SECONDS = 90;

/** 받은 글을 X 목록 줄(XPostRow)이 읽는 모양으로 바꾼다. 구독한 피드가 아니라 읽음·저장 기록은 없다. */
function profileArticles(handle: string, response: ProfileResponse): ArticleItem[] {
  return response.articles.map((item) => ({
    id: `x-profile:${handle}:${item.guid}`, feed_id: `x-profile:${handle}`, feed_title: response.feed.title, feed_favicon: response.feed.faviconUrl,
    feed_html_url: response.feed.htmlUrl, folder_id: null, folder_name: null, guid: item.guid, title: item.title, url: item.url, author: null,
    summary: null, content_html: item.contentHtml, full_content_html: null, ai_summary: null, thumbnail_url: null, published_at: item.publishedAt,
    is_read: true, is_saved: false,
  }));
}

/** 다른 사이트 링크는 데스크톱 앱이면 기본 브라우저로, 아이폰 홈 화면 앱이면 앱 밖으로, 컴퓨터 브라우저면 새 탭으로 연다. */
function openLink(url: string) {
  if (inNativeApp()) nativeBridge()?.postMessage({ type: 'openExternal', url });
  else openInApp(url, opensOriginalSeparately());
}

/** 큰 숫자는 X처럼 줄여 쓴다(41.2만, 412K). */
export const compactCount = (value: number) => new Intl.NumberFormat(locale(), { notation: 'compact', maximumFractionDigits: 1 }).format(value);

/** 소개 글의 주소는 링크로, @계정은 그 계정 프로필로 연다. */
function BioText({ text }: { text: string }) {
  const parts = text.split(/(https?:\/\/[^\s]+|@[a-z\d_]{1,15}\b)/i);
  return <p className="mt-3 whitespace-pre-wrap break-words text-[15px] leading-relaxed">{parts.map((part, index) => {
    if (/^https?:\/\//i.test(part)) return <button key={index} type="button" className="text-sky-500 hover:underline" onClick={() => openLink(part)}>{part.replace(/^https?:\/\/(?:www\.)?/i, '')}</button>;
    if (/^@[a-z\d_]{1,15}$/i.test(part)) return <button key={index} type="button" className="text-sky-500 hover:underline" onClick={() => window.dispatchEvent(new CustomEvent(X_PROFILE_EVENT, { detail: `https://x.com/${part.slice(1).toLowerCase()}` }))}>{part}</button>;
    return part;
  })}</p>;
}

/**
 * X 글 화면에서 누른 프로필. 인용 글을 누르면 열리는 X 글 화면처럼 보던 글 자리에서 그 계정의 최근 공개 글을
 * X 목록 모양으로 보여 준다. 글을 누르면 이 안에서 그 글을 열고, 돌아가기로 목록과 원래 글로 돌아간다.
 */
export function XProfilePanel({ accountId, source, target, onBack, onNotice, isDark }: { accountId: string; source: ArticleItem; target: XProfileTarget; onBack: () => void; onNotice?: (text: string) => void; isDark: boolean }) {
  const handle = target.url.split('/')[3] || 'X';
  const [response, setResponse] = useState<ProfileResponse | null>(null);
  const [error, setError] = useState(''), [retry, setRetry] = useState(0);
  const [openPost, setOpenPost] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState('');
  const olderRequest = useRef<AbortController | null>(null);
  const scrollArea = useRef<HTMLDivElement>(null);
  const olderButton = useRef<HTMLButtonElement>(null);
  // 휴대폰에서는 프로필 화면을 기록 한 칸으로 쌓아 뒤로 밀기가 원래 글로 돌아오게 한다(XPostPanel과 같다).
  const isMobile = useMobileViewport();
  const layer = useRef<ReaderLayer | null>(null);
  const closePanel = useRef(onBack); closePanel.current = onBack;
  useEffect(() => {
    layer.current = pushReaderLayer(() => closePanel.current());
    return () => { layer.current?.release(); layer.current = null; };
  }, []);
  const back = () => { if (layer.current) layer.current.back(); else onBack(); };
  // 미러 두 곳이 모두 잠깐 막히면 서버가 풀리는 때(초)를 알려 준다. 그때 저절로 다시 불러온다.
  const [waitSeconds, setWaitSeconds] = useState(0);
  const autoTries = useRef(0);
  useEffect(() => { autoTries.current = 0; }, [target.url]);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const later = (seconds: number) => {
      if (autoTries.current >= AUTO_RETRIES) return false;
      autoTries.current++;
      const wait = Math.min(MAX_WAIT_SECONDS, Math.max(3, Math.ceil(seconds)));
      setWaitSeconds(wait);
      timer = setTimeout(() => setRetry((value) => value + 1), (wait + 1) * 1000);
      return true;
    };
    setError(''); setWaitSeconds(0);
    apiRequest<ProfileResponse>('/api/x-profile', { method: 'POST', body: JSON.stringify({ url: target.url }), signal: controller.signal })
      .then((next) => {
        setResponse(next);
        if (next.stale) later(next.retryAfter || 30);
        else autoTries.current = 0;
      })
      .catch((reason) => {
        if (controller.signal.aborted) return;
        if (reason instanceof ApiError && reason.status === 429 && later(reason.retryAfter || 30)) return;
        setError(reason instanceof Error ? reason.message : t('X 계정 글을 불러오지 못했습니다.', 'Could not load posts from this X account.'));
      });
    return () => {
      controller.abort();
      olderRequest.current?.abort();
      olderRequest.current = null;
      if (timer) clearTimeout(timer);
    };
  }, [target.url, retry]);
  const reload = () => {
    autoTries.current = 0;
    olderRequest.current?.abort();
    olderRequest.current = null;
    setLoadingOlder(false);
    setOlderError('');
    setResponse(null);
    setRetry((value) => value + 1);
  };
  const older = response?.older;
  const loadOlder = useCallback(async () => {
    if (!older || olderRequest.current) return;
    const controller = new AbortController();
    olderRequest.current = controller;
    setLoadingOlder(true);
    setOlderError('');
    try {
      const next = await apiRequest<ProfilePage>('/api/x-profile', { method: 'POST', body: JSON.stringify({ url: target.url, older }), signal: controller.signal });
      if (controller.signal.aborted) return;
      setResponse((current) => {
        if (!current || current.older !== older) return current;
        // 앞 페이지 끝에 있던 글이 다시 와도 한 번만 보여 주고, 기존 줄은 그대로 둔다.
        const merged = new Map(current.articles.map((article) => [article.guid, article]));
        for (const article of next.articles) if (!merged.has(article.guid)) merged.set(article.guid, article);
        return { ...current, articles: [...merged.values()], older: next.older };
      });
    } catch (reason) {
      if (!controller.signal.aborted) setOlderError(reason instanceof ApiError ? reason.message : t('이전 글을 불러오지 못했어요.', 'Could not load older posts.'));
    } finally {
      if (olderRequest.current === controller) {
        olderRequest.current = null;
        setLoadingOlder(false);
      }
    }
  }, [older, target.url]);
  useEffect(() => {
    const root = scrollArea.current;
    const button = olderButton.current;
    if (!root || !button || openPost || olderError || loadingOlder || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) void loadOlder();
    }, { root, rootMargin: '0px 0px 240px' });
    observer.observe(button);
    return () => observer.disconnect();
  }, [loadOlder, openPost, isMobile, olderError, loadingOlder]);
  const articles = useMemo(() => response ? profileArticles(handle, response) : [], [handle, response]);
  const posts = useMemo(() => new Map(articles.map((article) => [article.id, parseXPost(article)])), [articles]);
  const avatarOf = useXAvatars([handle, ...[...posts.values()].flatMap((post) => [post.quote?.handle || '', post.avatar ? '' : post.handle])]);
  const card = response?.profile || null;
  const name = card?.name || (response ? (/^(.*?)\s*(?:\/\s*@|\(\s*@)/.exec(response.feed.title)?.[1]?.trim() || response.feed.title) : '');
  const avatar = card?.avatar || response?.feed.faviconUrl || avatarOf(handle);
  const joined = card?.joinedAt ? new Intl.DateTimeFormat(locale(), { year: 'numeric', month: 'long' }).format(new Date(card.joinedAt)) : '';
  const stats = card ? ([
    [card.stats.posts, t('게시물', 'posts')], [card.stats.following, t('팔로잉', 'following')], [card.stats.followers, t('팔로워', 'followers')],
  ] as const).filter(([value]) => value != null) : [];
  // X에서 열기: 데스크톱 앱은 기본 브라우저로, 아이폰 홈 화면 앱은 X 앱으로, 컴퓨터 브라우저는 새 탭으로 연다.
  const openOnX = () => openLink(target.url);
  const line = isDark ? 'border-slate-800' : 'border-slate-200';

  const post = openPost ? <XPostPanel key={openPost} accountId={accountId} source={source} target={{ articleId: source.id, url: openPost }} onBack={() => setOpenPost(null)} onNotice={onNotice} isDark={isDark} /> : null;
  // 컴퓨터에서는 글이 프로필 자리를 차지한다. 휴대폰에서는 프로필을 그대로 둔 채 글을 위에 쌓아, 뒤로 밀 때 프로필이 드러나게 한다.
  if (post && !isMobile) return post;
  const open = (article: ArticleItem, url = article.url) => setOpenPost(url);
  return <><div className="contents" inert={Boolean(post) || undefined}><section aria-label={t(`@${handle} X 프로필`, `@${handle} on X`)} className={`feedex-article-reader fixed inset-0 z-50 lg:relative lg:inset-auto lg:z-auto flex h-full min-h-0 min-w-0 w-full flex-col ${isDark ? 'bg-slate-950 text-slate-100' : 'bg-white text-slate-900'}`}>
    <header className={`feedex-linked-post-header flex items-center gap-2 border-b px-3 py-3 ${isDark ? 'bg-slate-950 border-slate-800' : 'bg-white border-slate-200'}`}>
      <button type="button" className="inline-flex min-h-11 items-center gap-1 rounded-xl px-2" onClick={back}><ChevronLeft size={21} /><span>{t('원래 글', 'Back')}</span></button>
      <span className="min-w-0 flex-1 truncate text-sm text-slate-500">@{handle}</span>
      <button type="button" aria-label={t('X 프로필 새로고침', 'Reload X profile')} className="p-3" onClick={reload}><RefreshCw size={19} /></button>
      <button type="button" aria-label={t('X에서 열기', 'Open on X')} title={t('X에서 열기', 'Open on X')} className="p-3" onClick={openOnX}><ExternalLink size={19} /></button>
    </header>
    <WebPager enabled={isMobile} onBack={back}><div ref={scrollArea} className="flex-1 min-h-0 overflow-y-auto">
      <div className={`mx-auto w-full max-w-[600px] min-h-full sm:border-x ${line}`}>
        {/* 프로필 머리: 배경 사진 위에 프로필 사진을 걸치고, 이름·소개·위치·웹사이트·가입일·숫자를 X 프로필 순서로 둔다. */}
        <div className={`border-b ${line}`}>
          {card?.banner ? <img src={card.banner} alt="" referrerPolicy="no-referrer" className="aspect-[3/1] w-full object-cover" />
            : <div className={`aspect-[3/1] w-full ${isDark ? 'bg-slate-800' : 'bg-slate-200'}`} />}
          <div className="px-4 pb-4">
            <div className="-mt-[12%] flex items-end justify-between gap-3">
              {avatar ? <img src={avatar} alt="" referrerPolicy="no-referrer" className={`aspect-square w-1/4 max-w-[134px] min-w-[72px] shrink-0 rounded-full border-4 object-cover ${isDark ? 'border-slate-950 bg-slate-800' : 'border-white bg-slate-100'}`} />
                : <span className={`aspect-square w-1/4 max-w-[134px] min-w-[72px] shrink-0 rounded-full border-4 ${isDark ? 'border-slate-950 bg-slate-800' : 'border-white bg-slate-100'}`} />}
              <button type="button" onClick={openOnX} className={`mb-1 rounded-full border px-4 py-1.5 text-sm font-semibold ${isDark ? 'border-slate-600 hover:bg-slate-900' : 'border-slate-300 hover:bg-slate-50'}`}>{t('X에서 보기', 'View on X')}</button>
            </div>
            <p className="mt-2 flex min-w-0 items-center gap-1 text-xl font-extrabold"><span className="truncate">{name || `@${handle}`}</span>{card?.verified && <BadgeCheck size={20} className="shrink-0 text-sky-500" aria-label={t('인증된 계정', 'Verified account')} />}</p>
            <p className="truncate text-[15px] text-slate-500">@{card?.username || handle}</p>
            {card?.bio && <BioText text={card.bio} />}
            {(card?.location || card?.website || joined) && <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[15px] text-slate-500">
              {card?.location && <span className="inline-flex min-w-0 items-center gap-1"><MapPin size={17} className="shrink-0" /><span className="truncate">{card.location}</span></span>}
              {card?.website && <button type="button" className="inline-flex min-w-0 items-center gap-1 text-sky-500 hover:underline" onClick={() => openLink(card.website!.href)}><Link2 size={17} className="shrink-0 text-slate-500" /><span className="truncate">{card.website.label}</span></button>}
              {joined && <span className="inline-flex items-center gap-1"><CalendarDays size={17} className="shrink-0" />{t(`${joined} 가입`, `Joined ${joined}`)}</span>}
            </div>}
            {stats.length > 0 && <p className="mt-3 flex flex-wrap gap-x-4 text-[15px] text-slate-500">
              {stats.map(([value, label]) => <span key={label}><b className={isDark ? 'text-slate-100' : 'text-slate-900'}>{compactCount(value!)}</b> {label}</span>)}
            </p>}
          </div>
        </div>
        {response?.stale && <p role="status" className="px-4 py-2 text-[13px] text-slate-500">{t('X 미러가 잠시 바빠서 feedex에 받아 둔 글을 보여 드려요. 곧 다시 불러옵니다.', 'X mirrors are busy, so these are posts feedex already has. Reloading shortly.')}</p>}
        {error ? <div role="alert" className="px-4 py-6 text-sm text-slate-500"><p>{error}</p><button type="button" onClick={reload} className={`mt-3 rounded-full border px-4 py-1.5 font-semibold ${isDark ? 'border-slate-600 text-slate-100' : 'border-slate-300 text-slate-900'}`}>{t('다시 시도', 'Try again')}</button></div>
          : !response && waitSeconds ? <p role="status" className="flex items-center justify-center gap-2 px-4 py-10 text-center text-sm text-slate-400"><Loader2 className="h-5 w-5 shrink-0 animate-spin" />{t(`X 미러가 잠시 바빠요. ${waitSeconds}초 뒤 다시 불러옵니다…`, `X mirrors are busy. Trying again in ${waitSeconds}s…`)}</p>
          : !response ? <p role="status" className="flex items-center justify-center gap-2 py-10 text-sm text-slate-400"><Loader2 className="h-5 w-5 animate-spin" />{t('X 공개 게시물을 불러오는 중입니다…', 'Loading public X posts…')}</p>
          : !articles.length && !older ? <p className="px-4 py-6 text-sm text-slate-500">{t('공개 게시물이 없어요.', 'No public posts.')}</p>
          : <div className="feedex-x-timeline">
            {articles.map((article) => <XPostRow key={article.id} article={article} post={posts.get(article.id) || parseXPost(article)} avatarOf={avatarOf} selected={false} blocked={false} tracksRead={false} onSelectArticle={open} onOpenXPost={open} isDark={isDark} />)}
          </div>}
        {older && <div className="px-4 py-4 text-center [overflow-anchor:none]">
          {olderError && <p role="alert" className="mb-2 text-sm text-slate-500">{olderError}</p>}
          <button ref={olderButton} type="button" disabled={loadingOlder} onClick={() => void loadOlder()} className={`inline-flex min-h-11 items-center gap-2 rounded-full border px-4 text-sm font-semibold ${line}`}>
            {loadingOlder && <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />}
            {loadingOlder ? t('이전 글 불러오는 중…', 'Loading older posts…') : olderError ? t('다시 시도', 'Try again') : t('이전 글 더 보기', 'Load older posts')}
          </button>
        </div>}
      </div>
    </div></WebPager>
  </section></div>{post}</>;
}
