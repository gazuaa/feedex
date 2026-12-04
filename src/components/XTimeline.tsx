import { ArticleBlockTag } from './ArticleBlockTag';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Play, Repeat2 } from 'lucide-react';
import { apiRequest, type ArticleItem, type ArticlePublication } from '../client/api';
import { parseXPost, xTime, type XMedia, type XPost } from '../client/xTimeline';
import { useXAvatars, xAvatarFailed } from '../client/xAvatars';
import { t } from '../shared/i18n';
import { deferRows } from '../client/mobileScrollRecovery';
import { isXStatusUrl, xStatusId, xStatusTime } from '../shared/xFeed';
import { xArticleCardTarget } from '../client/share';

// 만료된 X 카드 이미지(pbs.twimg.com/card_img/...)는 글마다 한 번만 미러에서 새 주소를 받아온다.
const refreshedCards = new Set<string>();
const failedCardImages = new Set<string>();

interface Props {
  articles: ArticleItem[];
  selectedArticleId: string | null;
  onSelectArticle: (article: ArticleItem) => void;
  onOpenXPost?: (article: ArticleItem, url: string) => void;
  onUpdateArticleFields?: (id: string, fields: Partial<ArticleItem>) => void;
  isDark: boolean;
  retainReadRows?: boolean;
  publicationFor?: (article: ArticleItem) => ArticlePublication;
  blockedArticleIds?: ReadonlySet<string>;
  listRef: React.RefObject<HTMLDivElement | null>;
}

// X 폴더와 X 계정은 X 타임라인처럼 보여 준다. 글을 누르면 다른 목록처럼 리더에서 열린다.
export function XTimeline({ articles, selectedArticleId, onSelectArticle, onOpenXPost, onUpdateArticleFields, isDark, retainReadRows, publicationFor, blockedArticleIds, listRef }: Props) {
  // 인용한 글과 재게시한 글은 글쓴이가 구독 계정이 아닐 수 있어 프로필 사진을 따로 찾는다.
  const posts = useMemo(() => new Map(articles.map((article) => [article.id, parseXPost(article)])), [articles]);
  const tabStop = articles.some((article) => article.id === selectedArticleId) ? selectedArticleId : articles[0]?.id;
  const avatarOf = useXAvatars([...posts.values()].flatMap((post) => [post.quote?.handle || '', post.avatar ? '' : post.handle]));
  return <div ref={listRef} data-render-deferred={deferRows(articles.length) || undefined} className={`feedex-list-items feedex-x-timeline mx-auto w-full max-w-[600px] min-h-full sm:border-x ${isDark ? 'border-slate-800' : 'border-slate-200 bg-white'}`} data-retain-read={retainReadRows || undefined}>
    {articles.map((article) => <XPostRow publishedAt={publicationFor?.(article).published_at} tabIndex={tabStop === article.id ? 0 : -1} blocked={Boolean(blockedArticleIds?.has(article.id))} key={article.id} article={article} post={posts.get(article.id) || parseXPost(article)} avatarOf={avatarOf} selected={selectedArticleId === article.id} onSelectArticle={onSelectArticle} onOpenXPost={onOpenXPost} onUpdateArticleFields={onUpdateArticleFields} isDark={isDark} />)}
  </div>;
}

// timeline은 X 폴더의 줄이다. 여러 피드가 섞인 목록에서는 그 목록의 모양에 맞춘다.
// row는 매거진 목록의 구분선 줄, card는 카드 격자의 상자, plain은 제목 목록의 줄이다(구분선은 목록이 그린다).
export type XRowVariant = 'timeline' | 'row' | 'card' | 'plain';
export function XPostRow({ article, post, avatarOf, selected, blocked, onSelectArticle, onOpenXPost, onUpdateArticleFields, isDark, publishedAt = article.published_at, tabIndex = 0, variant = 'timeline', tracksRead = true }: { article: ArticleItem; post: XPost; avatarOf: (handle: string) => string | undefined; publishedAt?: string; selected: boolean; blocked: boolean; tabIndex?: number; variant?: XRowVariant; tracksRead?: boolean } & Pick<Props, 'onSelectArticle' | 'onOpenXPost' | 'onUpdateArticleFields' | 'isDark'>) {
  const [brokenCard, setBrokenCard] = useState<string | null>(null);
  // 여러 계정의 재게시를 하나로 묶은 행은 재게시한 사람을 모두 보여 준다.
  const repostedBy = article.reposters?.length ? article.reposters.join(', ') : post.repostedBy;
  const refreshExpiredImage = (src: string) => {
    if (!onUpdateArticleFields || !src.includes('pbs.twimg.com/card_img/') || refreshedCards.has(article.id)) return;
    refreshedCards.add(article.id);
    void apiRequest<{ thumbnailUrl: string | null; contentHtml?: string }>(`/api/articles/${article.id}/thumbnail`, {
      method: 'POST',
      body: JSON.stringify({ refresh: true }),
    }).then((res) => {
      if (res.contentHtml) {
        onUpdateArticleFields(article.id, {
          content_html: res.contentHtml,
          ...(res.thumbnailUrl ? { thumbnail_url: res.thumbnailUrl } : {}),
        });
      }
    }).catch(() => {
      refreshedCards.delete(article.id);
    });
  };
  const line = isDark ? 'border-slate-800' : 'border-slate-200';
  // 줄 모양은 바탕을 깔지 않는다. 목록 칸의 바탕을 그대로 쓰고 다른 글 줄과 같은 색으로 반응한다.
  const frame = variant === 'timeline' || variant === 'row' ? `border-b ${line}` : variant === 'plain' ? '' : `rounded-2xl border ${line} ${isDark ? 'bg-slate-900/55' : 'bg-white'}`;
  const hover = variant === 'row' ? isDark ? 'hover:bg-white/[0.03]' : 'hover:bg-slate-50' : isDark ? 'hover:bg-white/[0.03]' : 'hover:bg-black/[0.02]';
  // 읽음 기록이 없는 곳(구독하지 않은 X 프로필의 글 목록)은 읽은 글처럼 흐리게 그리지 않는다.
  const read = tracksRead && article.is_read;
  const strong = read
    ? isDark ? 'text-slate-400' : 'text-slate-500'
    : isDark ? 'text-slate-100' : 'text-slate-900';
  const stop = (event: React.MouseEvent) => event.stopPropagation();
  const quote = post.quote;
  // 미러 RSS의 인용 글에는 날짜가 없어 글 번호에서 읽는다. 인용 주소를 못 찾아 이 글 주소로 대신했으면 비운다.
  const quoteTime = quote && quote.href !== article.url ? xStatusTime(quote.href) : null;
  return <article
    data-article-id={article.id}
    data-article-read={tracksRead ? article.is_read : undefined}
    data-article-selected={selected}
    aria-current={selected ? 'true' : undefined}
    role="button"
    tabIndex={tabIndex}
    aria-label={`${post?.name || 'X'}: ${(post?.text || '').slice(0, 80)}`}
    onClick={() => onSelectArticle(article)}
    onKeyDown={(event) => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); onSelectArticle(article); } }}
    data-x-variant={variant}
    className={`feedex-x-post flex gap-3 px-4 py-3 cursor-pointer transition ${frame} ${hover}`}
  >
    <div className="flex w-10 shrink-0 flex-col items-end gap-1">
      {repostedBy && <Repeat2 aria-hidden="true" className="h-4 w-4 text-slate-500" />}
      <Avatar post={post} isDark={isDark} />
    </div>
    <div className="min-w-0 flex-1">
      {repostedBy && <p className="-mt-0.5 mb-0.5 text-[13px] font-semibold text-slate-500">{t(`${repostedBy} 님이 재게시함`, `${repostedBy} reposted`)}</p>}
      <div className="flex min-w-0 items-center gap-1 text-[15px] leading-5">
        <ArticleBlockTag blocked={blocked} />
        <span className={`truncate font-bold ${strong}`}>{post.name}</span>
        <span className="truncate text-slate-500">@{post.handle}</span>
        <span className="shrink-0 text-slate-500">· {xTime(publishedAt)}</span>
        {tracksRead && !article.is_read && <span role="img" aria-label={t('안 읽음', 'Unread')} className="ml-1 h-2 w-2 shrink-0 rounded-full bg-emerald-500" />}
      </div>
      {post.replyTo && <p className="text-[15px] leading-5 text-slate-500">{t('', 'Replying to ')}<span className="text-sky-500">@{post.replyTo}</span>{t(' 님에게 보내는 답글', '')}</p>}
      {post.text && <p className={`feedex-x-text mt-0.5 whitespace-pre-wrap break-words leading-snug line-clamp-[14] ${strong}`}>{post.text}</p>}
      <MediaGrid media={post?.media || []} line={line} onImageError={refreshExpiredImage} />
      {/* X 아티클 카드의 /i/article/번호는 아티클 번호가 아니라 글 번호다. 그 주소로는 X도 못 여니 그 글을 앱 안에서 연다. */}
      {post.card && <a href={xArticleCardTarget(post.card.href) || post.card.href} target="_blank" rel="noopener noreferrer" onClick={(event) => {
        stop(event);
        const articleStatus = xStatusId(xArticleCardTarget(post.card!.href));
        const url = articleStatus ? `https://x.com/${post.handle}/status/${articleStatus}` : event.currentTarget.href;
        if (!onOpenXPost || !isXStatusUrl(url)) return;
        event.preventDefault();
        if (xStatusId(url) === xStatusId(article.url)) onSelectArticle(article);
        else onOpenXPost(article, url);
      }} className={`mt-3 block overflow-hidden rounded-2xl border ${line}`}>
        {post.card.image && brokenCard !== post.card.image && !failedCardImages.has(post.card.image) && <img src={post.card.image} alt="" loading="lazy" referrerPolicy="no-referrer" onError={(e) => { failedCardImages.add(post.card!.image!); setBrokenCard(post.card!.image); (e.currentTarget as HTMLElement).style.display = 'none'; refreshExpiredImage(post.card!.image!); }} className="aspect-[1.91/1] w-full object-cover" />}
        <span className="block px-3 py-2"><span className="block truncate text-[13px] text-slate-500">{hostOf(post.card.href)}</span><span className={`block truncate text-[15px] ${strong}`}>{post.card.title}</span></span>
      </a>}
      {/* 목록에서 인용 글을 누르면 먼저 이 글을 연다(사용자 요청). 인용한 글은 열린 글 안에서 누르면 보인다. */}
      {quote && <div className={`mt-3 block w-full rounded-2xl border px-3 py-2.5 text-left ${line}`}>
        <span className="flex min-w-0 items-center gap-1 text-[15px]"><Avatar post={{ name: quote.name, handle: quote.handle, avatar: avatarOf(quote.handle) || null }} isDark={isDark} size="mini" /><span className={`truncate font-bold ${strong}`}>{quote.name}</span>{quote.handle && <span className="truncate text-slate-500">@{quote.handle}</span>}{quoteTime && <span className="shrink-0 text-slate-500">· {xTime(quoteTime)}</span>}</span>
        {/* block을 함께 주면 줄 수 제한(line-clamp)의 표시 방식을 덮어 긴 인용 글이 다 펼쳐진다. */}
        {quote.text && <span className={`mt-0.5 whitespace-pre-wrap break-words text-[15px] leading-5 line-clamp-6 ${strong}`}>{quote.text}</span>}
        <MediaGrid media={quote.media || []} line={line} compact onImageError={refreshExpiredImage} />
      </div>}
    </div>
  </article>;
}

// mini는 인용 글 이름 옆의 작은 사진이다.
// 사진을 못 받으면(계정이 사진을 바꿔 예전 주소가 404) 기기가 아는 다른 주소를 쓰고, 서버에 새 주소를 묻는다.
// 새 주소가 오면 다시 그린다. 그동안은 첫 글자를 보여 준다.
function Avatar({ post, isDark, size = 'full' }: { post: Pick<XPost, 'name' | 'handle' | 'avatar'>; isDark: boolean; size?: 'full' | 'mini' }) {
  const [broken, setBroken] = useState<string[]>([]);
  const avatarOf = useXAvatars([]);
  const box = size === 'mini' ? 'h-5 w-5 shrink-0 text-[11px]' : 'h-10 w-10 text-base';
  const src = [post.avatar, avatarOf(post.handle)].find((url): url is string => Boolean(url) && !broken.includes(url!));
  if (src) return <img key={src} src={src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => { setBroken((list) => [...list, src]); xAvatarFailed(post.handle, src); }} className={`${box} rounded-full object-cover`} />;
  const label = (post.name || post.handle || 'X').trim() || 'X';
  return <span aria-hidden="true" className={`flex ${box} items-center justify-center rounded-full font-bold ${isDark ? 'bg-slate-700 text-slate-100' : 'bg-slate-200 text-slate-700'}`}>{label.slice(0, 1).toUpperCase()}</span>;
}

// X처럼 사진 1장은 크게, 2~4장은 격자로 놓는다. 동영상은 썸네일에 재생 표시만 단다.
// compact는 인용 글 안이다. 테두리 없이 낮게 놓는다.
/**
 * 목록의 GIF. 두 가지를 피해야 재생된다.
 * - X 영상 서버는 다른 사이트 주소(Referer)가 붙은 요청을 막는다(403). 영상 태그는 그 표시를 뺄 수 없어서,
 *   표시 없이 직접 받아(이 서버는 교차 요청을 허용한다) 기기 안 주소로 재생한다. 받지 못하면 미리보기 그림이 남는다.
 * - iOS 사파리는 소리가 꺼진 영상만 자동 재생하는데 React는 muted를 속성으로 쓰지 않는다. 소리 끔을 속성까지 건다.
 * 화면에 보일 때만 받고 재생하며, 벗어나면 멈춘다.
 */
function GifVideo({ src, poster, className }: { src: string; poster: string; className: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [local, setLocal] = useState<string | null>(null);
  const visible = useRef(false);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    video.muted = true; video.defaultMuted = true; video.setAttribute('muted', ''); video.setAttribute('playsinline', '');
    let url: string | null = null, loading = false, alive = true;
    const play = () => { if (video.src) void video.play().catch(() => { /* 저전력 모드 등으로 막히면 미리보기 그림이 보인다. */ }); };
    const load = () => {
      if (loading) return;
      loading = true;
      void fetch(src, { referrerPolicy: 'no-referrer', credentials: 'omit' })
        .then((response) => response.ok ? response.blob() : Promise.reject(new Error(String(response.status))))
        .then((blob) => { if (!alive) return; url = URL.createObjectURL(blob); setLocal(url); })
        .catch(() => { /* 미리보기 그림을 그대로 둔다. */ });
    };
    const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(([entry]) => {
      visible.current = Boolean(entry?.isIntersecting);
      if (visible.current) { load(); play(); } else video.pause();
    }, { threshold: 0.2, rootMargin: '200px 0px' });
    if (observer) observer.observe(video); else { visible.current = true; load(); }
    return () => { alive = false; observer?.disconnect(); if (url) URL.revokeObjectURL(url); };
  }, [src]);
  // 받은 영상이 붙으면 보이는 동안 바로 재생한다.
  useEffect(() => { const video = ref.current; if (local && video && visible.current) void video.play().catch(() => {}); }, [local]);
  return <video ref={ref} src={local ?? undefined} poster={poster} muted loop playsInline preload="auto" aria-label="GIF" className={className} />;
}

function MediaGrid({ media = [], line, compact = false, onImageError }: { media?: XMedia[]; line: string; compact?: boolean; onImageError?: (src: string) => void }) {
  const [broken, setBroken] = useState<string[]>([]);
  const items = (media || []).filter((item) => item?.src && !broken.includes(item.src)).slice(0, 4);
  if (!items.length) return null;
  const many = items.length > 1;
  return <div className={`overflow-hidden ${compact ? 'mt-2 rounded-xl' : `mt-3 rounded-2xl border ${line}`} ${many ? `grid aspect-[16/9] grid-cols-2 gap-0.5 ${items.length > 2 ? 'grid-rows-2' : ''}` : ''}`}>
    {items.map((item, index) => <div key={item.src} className={`relative min-h-0 ${items.length === 3 && index === 0 ? 'row-span-2' : ''}`}>
      {item.gif
        // GIF는 X처럼 소리 없이 반복 재생한다. 재생을 못 하면 미리보기 그림이 보인다.
        ? <GifVideo src={item.gif} poster={item.src} className={many ? 'h-full w-full object-cover' : `${compact ? 'max-h-[320px]' : 'max-h-[510px]'} w-full object-cover`} />
        : <img src={item.src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => { setBroken((prev) => [...prev, item.src]); onImageError?.(item.src); }} className={many ? 'h-full w-full object-cover' : `${compact ? 'max-h-[320px]' : 'max-h-[510px]'} w-full object-cover`} />}
      {item.gif && <span className="pointer-events-none absolute bottom-2 left-2 rounded bg-black/70 px-1.5 py-0.5 text-[11px] font-bold text-white">GIF</span>}
      {item.video && <span className="absolute inset-0 flex items-center justify-center"><span className="flex h-12 w-12 items-center justify-center rounded-full bg-sky-500/90 text-white"><Play className="ml-0.5 h-6 w-6 fill-current" /></span></span>}
    </div>)}
  </div>;
}

function hostOf(url: string) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
}

// X 표시. 사이드바·보관함의 X 구역과 X 폴더에 쓴다.
export function XLogo({ className = '' }: { className?: string }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true" className={className} fill="currentColor"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" /></svg>;
}
