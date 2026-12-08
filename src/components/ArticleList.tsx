import { ArticleBlockTag } from './ArticleBlockTag';
import { useArticleSelection } from '../client/articleSelection';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bookmark,
  CheckCircle2,
  Circle,
  ExternalLink,
  Sparkles,
  Rss,
  Inbox,
  Plus,
} from 'lucide-react';
import {
  formatArticleDate,
  type ArticleItem,
  type ArticlePublication,
  type LayoutMode,
} from '../client/api';
import { shownThumbnail, useArticleThumbnail } from '../client/thumbnails';
import { XPostRow, XTimeline, type XRowVariant } from './XTimeline';
import { parseXPost } from '../client/xTimeline';
import { useXAvatars } from '../client/xAvatars';
import { isXStatusUrl } from '../shared/xFeed';
import { isSlapMessageUrl } from '../shared/slapFeed';
import { SlapLogo } from './SlapLogo';
import { isCurrentSummary } from '../shared/aiSummary';
import { t } from '../shared/i18n';
import { deferRows } from '../client/mobileScrollRecovery';

function slapArticleDisplay(article: ArticleItem) {
  const isSlap = isSlapMessageUrl(article.url);
  const slapReply = isSlap && article.title.startsWith('↳ ');
  const title = slapReply ? article.title.slice(2).trim() : article.title;
  const prefix = title.replace(/…$/, '').trim();
  const hideSummary = Boolean(
    isSlap && article.summary && prefix.length >= 6 && article.summary.startsWith(prefix),
  );
  // 대화는 누가 말했는지가 먼저라, Slap 메시지는 출처 앞에 보낸 사람을 둔다.
  const sender = isSlap ? article.author?.trim() || null : null;
  // 그림이 없는 메시지는 똑같은 Slap 로고 대신 보낸 사람 머리글자를 보여 준다.
  const avatar = isSlap && !article.thumbnail_url;
  return { isSlap, slapReply, title, hideSummary, sender, avatar };
}

const SLAP_AVATAR_COLORS = ['bg-emerald-600', 'bg-sky-600', 'bg-violet-600', 'bg-amber-600', 'bg-rose-600', 'bg-teal-600', 'bg-indigo-600', 'bg-fuchsia-600'];

/** Slap 메시지를 보낸 사람의 머리글자 동그라미. 같은 이름은 늘 같은 색이다. */
function SlapAvatar({ name, className = '' }: { name: string | null; className?: string }) {
  const label = (name || 'Slap').trim();
  let hash = 0;
  for (const char of label) hash = (hash * 31 + char.codePointAt(0)!) >>> 0;
  return (
    <div aria-hidden="true" className={`feedex-slap-avatar shrink-0 rounded-full flex items-center justify-center font-bold text-white ${SLAP_AVATAR_COLORS[hash % SLAP_AVATAR_COLORS.length]} ${className}`}>
      {Array.from(label)[0]?.toUpperCase()}
    </div>
  );
}
// 가까운 글의 이미지를 찾는 동안에는 사이트 로고를 보여 준다.
export function FeedLogo({ article }: { article: ArticleItem }) {
  const [failed, setFailed] = useState(0);
  let origin = '';
  try { origin = new URL(article.feed_html_url || article.url).origin; } catch {}
  const candidates = [...new Set([article.feed_favicon, origin ? `${origin}/favicon.ico` : null].filter(Boolean))] as string[];
  const logo = candidates[failed];
  return <div className="feedex-feed-logo" aria-label={t(`${article.feed_title} 로고`, `${article.feed_title} logo`)}>{logo ? <img src={logo} alt="" loading="lazy" onError={() => setFailed((value) => value + 1)} /> : <span>{(article.feed_title || 'RSS').slice(0, 2)}</span>}</div>;
}
function Thumbnail({ article, accountId, onUpdateArticleFields, card = false, isDark = false }: { article: ArticleItem; accountId: string; onUpdateArticleFields?: ArticleListProps['onUpdateArticleFields']; card?: boolean; isDark?: boolean }) {
  const [broken, setBroken] = useState<string | null>(null);
  const { ref, url: found } = useArticleThumbnail<HTMLDivElement>(article, accountId, onUpdateArticleFields);
  const url = shownThumbnail(found, article);
  return <div ref={ref} className={card ? 'h-full w-full' : `feedex-magazine-thumbnail h-16 w-16 rounded-lg overflow-hidden shrink-0 border ${isDark ? 'border-slate-800' : 'border-slate-200'}`}>
    {url && url !== broken ? <img src={url} alt={article.title} loading="lazy" referrerPolicy="no-referrer" className="w-full h-full object-cover" onError={(e) => { (e.currentTarget as HTMLElement).style.display = 'none'; setBroken(url); }} /> : <FeedLogo article={article} />}
  </div>;
}
const MagazineThumbnail = Thumbnail;

interface ArticleListProps {
  accountId?: string;
  onUpdateArticleFields?: (id: string, fields: Partial<ArticleItem>) => void;
  onPrepareArticle?: (article: ArticleItem, current: () => boolean) => void;
  articles: ArticleItem[];
  layout: LayoutMode;
  selectedArticleId: string | null;
  onSelectArticle: (article: ArticleItem) => void;
  onOpenXPost?: (article: ArticleItem, url: string) => void;
  onToggleRead: (article: ArticleItem, e: React.MouseEvent) => void;
  onToggleSaved: (article: ArticleItem, e: React.MouseEvent) => void;
  onOpenDiscover: () => void;
  isDark: boolean;
  loading: boolean;
  hasSubscriptions: boolean;
  retainReadRows?: boolean;
  publicationFor?: (article: ArticleItem) => ArticlePublication;
  /** X 폴더·X 계정을 볼 때는 보기 설정과 상관없이 X 타임라인 모양으로 그린다. */
  timeline?: boolean;
  blockedArticleIds?: ReadonlySet<string>;
}

export const ArticleList: React.FC<ArticleListProps> = ({
  accountId = '',
  onUpdateArticleFields,
  onPrepareArticle,
  articles,
  layout,
  selectedArticleId,
  onSelectArticle,
  onOpenXPost,
  onToggleRead,
  onToggleSaved,
  onOpenDiscover,
  isDark,
  loading,
  hasSubscriptions,
  retainReadRows = false,
  publicationFor,
  timeline = false,
  blockedArticleIds,
}) => {
  const listRef = useRef<HTMLDivElement>(null), latestArticles = useRef(articles);
  latestArticles.current = articles;
  const tabStop = articles.some((article) => article.id === selectedArticleId) ? selectedArticleId : articles[0]?.id;
  const rowProps = (article: ArticleItem) => ({
    'data-article-selected': selectedArticleId === article.id,
    'aria-current': selectedArticleId === article.id ? 'true' as const : undefined,
    'aria-label': article.title,
    role: 'button' as const,
    tabIndex: tabStop === article.id ? 0 : -1,
    onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
      if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault(); onSelectArticle(article);
      }
    },
  });
  const preparationIds = articles.map((article) => article.id).join(':');
  useArticleSelection(listRef, selectedArticleId, `${layout}:${timeline}:${loading}:${preparationIds}`);
  // 여러 피드가 섞인 목록에서도 X 글은 X 폴더와 같은 모양으로 보여 준다.
  const xPosts = useMemo(() => new Map(timeline ? [] : articles.filter((article) => isXStatusUrl(article.url)).map((article) => [article.id, parseXPost(article)])), [articles, timeline]);
  const avatarOf = useXAvatars([...xPosts.values()].flatMap((post) => [post.quote?.handle || '', post.avatar ? '' : post.handle]));
  const xRow = (article: ArticleItem, variant: XRowVariant) => {
    const post = xPosts.get(article.id);
    return post ? <XPostRow key={article.id} variant={variant} publishedAt={publicationFor?.(article).published_at} tabIndex={rowProps(article).tabIndex} article={article} post={post} avatarOf={avatarOf} selected={selectedArticleId === article.id} blocked={Boolean(blockedArticleIds?.has(article.id))} onSelectArticle={onSelectArticle} onOpenXPost={onOpenXPost} onUpdateArticleFields={onUpdateArticleFields} isDark={isDark} /> : null;
  };
  useEffect(() => {
    if (!onPrepareArticle || !listRef.current || typeof IntersectionObserver === 'undefined') return;
    let active = true;
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        observer.unobserve(entry.target);
        const id = (entry.target as HTMLElement).dataset.articleId;
        const article = latestArticles.current.find((row) => row.id === id);
        if (article) onPrepareArticle(article, () => {
          const box = entry.target.getBoundingClientRect();
          return active && box.bottom >= 0 && box.top <= window.innerHeight + 150;
        });
      }
    }, { rootMargin: '150px 0px' });
    listRef.current.querySelectorAll('[data-article-id]').forEach((row) => observer.observe(row));
    return () => { active = false; observer.disconnect(); };
  }, [onPrepareArticle, preparationIds, layout, loading, timeline]);
  if (loading) {
    return (
      <div className="p-6 lg:p-8 space-y-4 max-w-5xl mx-auto">
        {[1, 2, 3, 4, 5].map((n) => (
          <div
            key={n}
            className={`h-28 rounded-2xl animate-pulse border ${
              isDark
                ? 'bg-slate-900/60 border-slate-800/80'
                : 'bg-slate-100 border-slate-200'
            }`}
          />
        ))}
      </div>
    );
  }

  if (articles.length === 0) {
    return (
      <div className="py-24 px-6 text-center max-w-md mx-auto">
        <div
          className={`w-14 h-14 rounded-2xl mx-auto mb-4 flex items-center justify-center ${
            isDark
              ? 'bg-slate-900 border border-slate-800 text-emerald-400'
              : 'bg-emerald-50 text-emerald-600'
          }`}
        >
          <Inbox className="w-7 h-7" />
        </div>
        <h3
          className={`text-lg font-bold mb-1.5 ${
            isDark ? 'text-white' : 'text-slate-900'
          }`}
        >
          {hasSubscriptions ? t('표시할 아티클이 없습니다', 'No articles to show') : t('관심 있는 피드로 시작하세요', 'Start with feeds you care about')}
        </h3>
        <p className="text-xs text-slate-400 leading-relaxed mb-6">
          {hasSubscriptions
            ? t('모든 아티클을 다 읽었거나 검색 조건에 맞는 글이 없습니다. 새로운 RSS 피드를 추가하거나 안읽음 필터를 해제해 보세요.', 'You have read everything, or nothing matches your search. Add a new RSS feed or turn off the unread filter.')
            : t('아직 구독 중인 피드가 없습니다. 추천 목록에서 원하는 피드를 골라 구독해 보세요. 선택한 피드만 내 목록에 추가됩니다.', 'You have no subscriptions yet. Pick feeds from the suggestions; only the ones you choose are added.')}
        </p>
        <button
          type="button"
          onClick={onOpenDiscover}
          className="px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer transition"
        >
          <Plus className="w-4 h-4" />
          <span>{t('추천 피드 추가하기', 'Add suggested feeds')}</span>
        </button>
      </div>
    );
  }

  if (timeline) return <XTimeline publicationFor={publicationFor} blockedArticleIds={blockedArticleIds} articles={articles} selectedArticleId={selectedArticleId} onSelectArticle={onSelectArticle} onOpenXPost={onOpenXPost} onUpdateArticleFields={onUpdateArticleFields} isDark={isDark} retainReadRows={retainReadRows} listRef={listRef} />;

  // 1. 간단한 목록 보기 (Feedly 제목만 보기)
  if (layout === 'list') {
    return (
      <div ref={listRef} data-render-deferred={deferRows(articles.length) || undefined} className="feedex-list-items p-4 lg:p-8 max-w-6xl mx-auto" data-retain-read={retainReadRows || undefined}>
        <div
          className={`rounded-2xl border overflow-hidden divide-y ${
            isDark
              ? 'bg-slate-900/50 border-slate-800/80 divide-slate-800/70'
              : 'bg-white border-slate-200 divide-slate-100 shadow-xs'
          }`}
        >
          {articles.map((article) => {
            const x = xRow(article, 'plain'); if (x) return x;
            const slap = slapArticleDisplay(article);
            return (
              <div
                key={article.id}
                data-article-id={article.id}
                data-article-read={article.is_read}
                {...rowProps(article)}
                onClick={() => onSelectArticle(article)}
                className={`feedex-compact-row group flex items-center justify-between gap-3 px-4 py-2.5 text-sm transition cursor-pointer ${
                  isDark
                    ? 'hover:bg-slate-800/60'
                    : 'hover:bg-slate-50'
                }`}
              >
                <div className="feedex-compact-content flex items-center gap-3 min-w-0 flex-1">
                  {/* 안 읽음 / 읽음 상태 전환 */}
                  <button
                    type="button"
                    onClick={(e) => onToggleRead(article, e)}
                    title={article.is_read ? t('안읽음으로 표시', 'Mark as unread') : t('읽음으로 표시', 'Mark as read')}
                    className="shrink-0 text-slate-400 hover:text-emerald-400 cursor-pointer"
                  >
                    {article.is_read ? (
                      <CheckCircle2 className="w-4 h-4 text-slate-600" />
                    ) : (
                      <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 block mx-0.5" />
                    )}
                  </button>

                  {/* 피드 출처 */}
                  <div className="feedex-compact-source flex items-center gap-1.5 w-32 sm:w-40 shrink-0 truncate">
                    {article.feed_favicon ? (
                      <img
                        src={article.feed_favicon}
                        alt=""
                        className="w-3.5 h-3.5 rounded-sm shrink-0"
                      />
                    ) : slap.isSlap ? (
                      <SlapLogo className="w-3.5 h-3.5 rounded-sm shrink-0" />
                    ) : (
                      <Rss className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                    )}
                    <span className="text-xs font-medium text-slate-400 truncate">
                      {slap.sender ? `${slap.sender} · ${article.feed_title}` : article.feed_title}
                    </span>
                  </div>

                  {/* 제목과 한 줄 요약 */}
                  <div className="feedex-compact-title min-w-0 flex-1 truncate">
                    {slap.slapReply && (
                      <span className={`mr-1.5 inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold align-middle ${
                        isDark ? 'bg-violet-500/15 text-violet-300' : 'bg-violet-500/10 text-violet-700'
                      }`}>
                        {t('답글', 'Reply')}
                      </span>
                    )}
                    <span
                      className={`${
                        article.is_read
                          ? isDark
                            ? 'text-slate-400 font-normal'
                            : 'text-slate-500 font-normal'
                          : isDark
                          ? 'text-slate-100 font-semibold'
                          : 'text-slate-900 font-semibold'
                      }`}
                    >
                      {slap.title}
                    </span>
                    {/* 예전 형식 요약은 글을 열 때 다시 만들므로 요약됨으로 표시하지 않는다. */}
                    {isCurrentSummary(article.ai_summary) && (
                      <span className="ml-2 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-500/15 text-emerald-400">
                        <Sparkles className="w-2.5 h-2.5" /> {t('AI 요약됨', 'AI summary')}
                      </span>
                    )}
                    {article.summary && !slap.hideSummary && (
                      <span className="ml-2 text-xs text-slate-500">
                        — {article.summary}
                      </span>
                    )}
                  </div>
                </div>

                {/* 오른쪽 시각과 빠른 동작 */}
                <div className="flex items-center gap-2 shrink-0">
                  <ArticleBlockTag blocked={Boolean(blockedArticleIds?.has(article.id))} />
                  <span className="text-[11px] text-slate-500 whitespace-nowrap">
                    {formatArticleDate(publicationFor?.(article) ?? article)}
                  </span>

                  <button
                    type="button"
                    onClick={(e) => onToggleSaved(article, e)}
                    title={t('나중에 읽기(북마크)', 'Read later (bookmark)')}
                    className={`p-1 rounded transition cursor-pointer ${
                      article.is_saved
                        ? 'text-indigo-400'
                        : 'text-slate-500 opacity-0 group-hover:opacity-100 hover:text-indigo-400'
                    }`}
                  >
                    <Bookmark
                      className={`w-3.5 h-3.5 ${
                        article.is_saved ? 'fill-current' : ''
                      }`}
                    />
                  </button>

                  <a
                    href={article.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => e.stopPropagation()}
                    title={t('원문 새 창 열기', 'Open original in a new window')}
                    className="p-1 rounded text-slate-500 opacity-0 group-hover:opacity-100 hover:text-emerald-400 transition"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // 2. 카드 보기 (격자 배치)
  if (layout === 'cards') {
    return (
      <div ref={listRef} data-render-deferred={deferRows(articles.length) || undefined} className="feedex-list-items feedex-article-cards p-4 lg:p-8 max-w-7xl mx-auto grid grid-cols-1 gap-5" data-retain-read={retainReadRows || undefined}>
        {articles.map((article) => {
          const x = xRow(article, 'card'); if (x) return x;
          const slap = slapArticleDisplay(article);
          return (
            <article
              key={article.id}
              data-article-id={article.id}
              data-article-read={article.is_read}
              {...rowProps(article)}
              onClick={() => onSelectArticle(article)}
              className={`group rounded-2xl border overflow-hidden flex flex-col justify-between transition duration-200 cursor-pointer ${
                isDark
                  ? 'bg-slate-900/60 border-slate-800/80 hover:border-slate-700 hover:bg-slate-900'
                  : 'bg-white border-slate-200 hover:border-slate-300 shadow-xs'
              }`}
            >
              <div>
                {/* 표지 이미지 또는 그라데이션 띠 */}
                <div className="h-44 w-full overflow-hidden relative bg-gradient-to-br from-slate-800 via-slate-900 to-emerald-950">
                  {slap.avatar ? (
                    <div className="h-full w-full flex items-center justify-center"><SlapAvatar name={slap.sender} className="h-16 w-16 text-2xl" /></div>
                  ) : (
                    <Thumbnail article={article} accountId={accountId} onUpdateArticleFields={onUpdateArticleFields} card />
                  )}

                  {!article.is_read && (
                    <span className="absolute top-3 left-3 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-emerald-500 text-slate-950 shadow">
                      NEW
                    </span>
                  )}

                  {isCurrentSummary(article.ai_summary) && (
                    <span className="absolute top-3 right-3 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-950/85 text-emerald-400 border border-emerald-500/30 flex items-center gap-1 backdrop-blur-xs">
                      <Sparkles className="w-3 h-3" /> {t('AI 요약', 'AI summary')}
                    </span>
                  )}
                </div>

                {/* 카드 본문 */}
                <div className="p-4">
                  <div className="flex items-center justify-between gap-2 text-xs text-slate-400 mb-2">
                    <div className="flex items-center gap-1.5 truncate">
                      <ArticleBlockTag blocked={Boolean(blockedArticleIds?.has(article.id))} />
                      {article.feed_favicon ? (
                        <img
                          src={article.feed_favicon}
                          alt=""
                          className="w-3.5 h-3.5 rounded-sm shrink-0"
                        />
                      ) : slap.isSlap ? (
                        <SlapLogo className="w-3.5 h-3.5 rounded-sm shrink-0" />
                      ) : (
                        <Rss className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                      )}
                      {slap.sender && <span className={`font-semibold truncate ${isDark ? 'text-slate-300' : 'text-slate-600'}`}>{slap.sender}</span>}
                      <span className="font-medium truncate">{slap.sender ? `· ${article.feed_title}` : article.feed_title}</span>
                    </div>
                    <span className="shrink-0 text-[11px] text-slate-500">
                      {formatArticleDate(publicationFor?.(article) ?? article)}
                    </span>
                  </div>

                  <h2
                    className={`text-base leading-snug mb-2 line-clamp-2 ${
                      article.is_read
                        ? isDark
                          ? 'text-slate-400 font-medium'
                          : 'text-slate-500 font-medium'
                        : isDark
                        ? 'text-slate-100 font-bold group-hover:text-emerald-300'
                        : 'text-slate-900 font-bold group-hover:text-emerald-600'
                    }`}
                  >
                    {slap.slapReply && (
                      <span className={`mr-1.5 inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold align-middle ${
                        isDark ? 'bg-violet-500/15 text-violet-300' : 'bg-violet-500/10 text-violet-700'
                      }`}>
                        {t('답글', 'Reply')}
                      </span>
                    )}
                    {slap.title}
                  </h2>

                  {article.summary && !slap.hideSummary && (
                    <p className="text-xs text-slate-400 leading-relaxed line-clamp-3">
                      {article.summary}
                    </p>
                  )}
                </div>
              </div>

              {/* 카드 바닥글 */}
              <div
                className={`px-4 py-2.5 border-t flex items-center justify-between text-xs ${
                  isDark ? 'border-slate-800/70' : 'border-slate-100'
                }`}
              >
                <span className="text-slate-500 truncate max-w-[160px]">
                  {article.author || article.folder_name || t('RSS 아티클', 'RSS article')}
                </span>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={(e) => onToggleRead(article, e)}
                    title={article.is_read ? t('안읽음으로 표시', 'Mark as unread') : t('읽음으로 표시', 'Mark as read')}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-emerald-400 hover:bg-slate-800/40 transition cursor-pointer"
                  >
                    {article.is_read ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-500/70" />
                    ) : (
                      <Circle className="w-4 h-4" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={(e) => onToggleSaved(article, e)}
                    title={t('나중에 읽기(북마크)', 'Read later (bookmark)')}
                    className={`p-1.5 rounded-lg transition cursor-pointer ${
                      article.is_saved
                        ? 'text-indigo-400 bg-indigo-500/10'
                        : 'text-slate-400 hover:text-indigo-400 hover:bg-slate-800/40'
                    }`}
                  >
                    <Bookmark
                      className={`w-4 h-4 ${article.is_saved ? 'fill-current' : ''}`}
                    />
                  </button>

                  <a
                    href={article.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => e.stopPropagation()}
                    title={t('원문 보기', 'View original')}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-emerald-400 hover:bg-slate-800/40 transition"
                  >
                    <ExternalLink className="w-4 h-4" />
                  </a>
                </div>
              </div>
            </article>
          );
        })}
      </div>
    );
  }

  // 3. 매거진 보기 (Feedly 기본 클래식 배치)
  // 글마다 상자를 두지 않고 구분선으로 나눈다. 썸네일은 왼쪽, 제목을 먼저 읽게 하고 출처·시간은 아래에 둔다.
  return (
    <div ref={listRef} data-render-deferred={deferRows(articles.length) || undefined} className="feedex-list-items feedex-magazine-list max-w-5xl mx-auto" data-retain-read={retainReadRows || undefined}>
      {articles.map((article) => {
        const x = xRow(article, 'row'); if (x) return x;
        const slap = slapArticleDisplay(article);
        return (
          <article
            key={article.id}
            data-article-id={article.id}
            data-article-read={article.is_read}
            {...rowProps(article)}
            onClick={() => onSelectArticle(article)}
            className={`feedex-magazine-row group flex flex-row items-start gap-3 px-4 py-3 border-b transition duration-150 cursor-pointer ${
              isDark ? 'border-slate-800 hover:bg-white/[0.03]' : 'border-slate-200 hover:bg-slate-50'
            }`}
          >
            {slap.avatar ? (
              <SlapAvatar name={slap.sender} className="h-10 w-10 text-base mt-0.5" />
            ) : (
              <MagazineThumbnail article={article} accountId={accountId} onUpdateArticleFields={onUpdateArticleFields} isDark={isDark} />
            )}

            <div className="feedex-magazine-copy flex-1 min-w-0">
              <h2
                className={`text-[15px] leading-snug line-clamp-3 transition ${
                  article.is_read
                    ? isDark
                      ? 'text-slate-400 font-normal'
                      : 'text-slate-500 font-normal'
                    : isDark
                    ? 'text-slate-100 font-semibold group-hover:text-emerald-300'
                    : 'text-slate-900 font-semibold group-hover:text-emerald-600'
                }`}
              >
                {slap.slapReply && (
                  <span className={`mr-1.5 inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold align-middle ${
                    isDark ? 'bg-violet-500/15 text-violet-300' : 'bg-violet-500/10 text-violet-700'
                  }`}>
                    {t('답글', 'Reply')}
                  </span>
                )}
                {slap.title}
              </h2>

              {/*
                * 언제나 한 줄: 출처와 글쓴이는 줄을 바꾸지 않고 잘린다.
                * 구분 기호는 뒤 항목에 붙어 있어서 혼자 남지 않는다.
                */}
              <div className="mt-1.5 flex items-center gap-1.5 min-w-0 whitespace-nowrap text-xs text-slate-400">
                <ArticleBlockTag blocked={Boolean(blockedArticleIds?.has(article.id))} />
                {!article.is_read && (
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
                )}
                {article.feed_favicon ? (
                  <img
                    src={article.feed_favicon}
                    alt=""
                    className="w-3.5 h-3.5 rounded-sm shrink-0"
                  />
                ) : slap.isSlap ? (
                  <SlapLogo className="w-3.5 h-3.5 rounded-sm shrink-0" />
                ) : (
                  <Rss className="w-3.5 h-3.5 shrink-0" />
                )}
                {slap.sender && (
                  <span className={`font-semibold truncate min-w-0 max-w-[40%] ${isDark ? 'text-slate-200' : 'text-slate-700'}`}>
                    {slap.sender}
                  </span>
                )}
                <span
                  className={`font-medium truncate min-w-0 max-w-[60%] ${
                    isDark ? 'text-slate-300' : 'text-slate-600'
                  }`}
                >
                  {slap.sender ? `· ${article.feed_title}` : article.feed_title}
                </span>
                <span className="shrink-0">· {formatArticleDate(publicationFor?.(article) ?? article)}</span>
                {article.author && !slap.sender && (
                  <span className="feedex-magazine-author truncate min-w-0">· {article.author}</span>
                )}
              </div>

            </div>
          </article>
        );
      })}
    </div>
  );
};
