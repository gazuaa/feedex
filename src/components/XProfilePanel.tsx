import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ExternalLink, Loader2, RefreshCw } from 'lucide-react';
import { apiRequest, type ArticleItem } from '../client/api';
import { parseXPost } from '../client/xTimeline';
import { useXAvatars } from '../client/xAvatars';
import { inNativeApp, nativeBridge } from '../client/nativeApp';
import { openInApp } from '../client/share';
import { opensOriginalSeparately } from '../client/originalWindow';
import { XPostRow } from './XTimeline';
import { XPostPanel } from './XPostPanel';
import { t } from '../shared/i18n';

export interface XProfileTarget { articleId: string; url: string }
interface ProfileResponse {
  feed: { title: string; htmlUrl: string; faviconUrl: string | null };
  articles: { guid: string; title: string; url: string; contentHtml: string | null; publishedAt: string }[];
}

/** 받은 글을 X 목록 줄(XPostRow)이 읽는 모양으로 바꾼다. 구독한 피드가 아니라 읽음·저장 기록은 없다. */
function profileArticles(handle: string, response: ProfileResponse): ArticleItem[] {
  return response.articles.map((item) => ({
    id: `x-profile:${handle}:${item.guid}`, feed_id: `x-profile:${handle}`, feed_title: response.feed.title, feed_favicon: response.feed.faviconUrl,
    feed_html_url: response.feed.htmlUrl, folder_id: null, folder_name: null, guid: item.guid, title: item.title, url: item.url, author: null,
    summary: null, content_html: item.contentHtml, full_content_html: null, ai_summary: null, thumbnail_url: null, published_at: item.publishedAt,
    is_read: true, is_saved: false,
  }));
}

/**
 * X 글 화면에서 누른 프로필. 인용 글을 누르면 열리는 X 글 화면처럼 보던 글 자리에서 그 계정의 최근 공개 글을
 * X 목록 모양으로 보여 준다. 글을 누르면 이 안에서 그 글을 열고, 돌아가기로 목록과 원래 글로 돌아간다.
 */
export function XProfilePanel({ accountId, source, target, onBack, isDark }: { accountId: string; source: ArticleItem; target: XProfileTarget; onBack: () => void; isDark: boolean }) {
  const handle = target.url.split('/')[3] || 'X';
  const [response, setResponse] = useState<ProfileResponse | null>(null);
  const [error, setError] = useState(''), [retry, setRetry] = useState(0);
  const [openPost, setOpenPost] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    apiRequest<ProfileResponse>('/api/x-profile', { method: 'POST', body: JSON.stringify({ url: target.url }), signal: controller.signal })
      .then(setResponse)
      .catch((reason) => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : t('X 계정 글을 불러오지 못했습니다.', 'Could not load posts from this X account.')); });
    return () => controller.abort();
  }, [target.url, retry]);
  const articles = useMemo(() => response ? profileArticles(handle, response) : [], [handle, response]);
  const posts = useMemo(() => new Map(articles.map((article) => [article.id, parseXPost(article)])), [articles]);
  const avatarOf = useXAvatars([handle, ...[...posts.values()].flatMap((post) => [post.quote?.handle || '', post.avatar ? '' : post.handle])]);
  const name = response ? (/^(.*?)\s*(?:\/\s*@|\(\s*@)/.exec(response.feed.title)?.[1]?.trim() || response.feed.title) : '';
  const avatar = response?.feed.faviconUrl || avatarOf(handle);
  // X에서 열기: 데스크톱 앱은 기본 브라우저로, 아이폰 홈 화면 앱은 X 앱으로, 컴퓨터 브라우저는 새 탭으로 연다.
  const openOnX = () => {
    if (inNativeApp()) nativeBridge()?.postMessage({ type: 'openExternal', url: target.url });
    else openInApp(target.url, opensOriginalSeparately());
  };

  if (openPost) return <XPostPanel key={openPost} accountId={accountId} source={source} target={{ articleId: source.id, url: openPost }} onBack={() => setOpenPost(null)} isDark={isDark} />;
  const open = (article: ArticleItem, url = article.url) => setOpenPost(url);
  return <section aria-label={t(`@${handle} X 프로필`, `@${handle} on X`)} className={`feedex-article-reader fixed inset-0 z-50 lg:relative lg:inset-auto lg:z-auto flex h-full min-h-0 min-w-0 w-full flex-col ${isDark ? 'bg-slate-950 text-slate-100' : 'bg-white text-slate-900'}`}>
    <header className={`feedex-linked-post-header flex items-center gap-2 border-b px-3 py-3 ${isDark ? 'bg-slate-950 border-slate-800' : 'bg-white border-slate-200'}`}>
      <button type="button" className="inline-flex min-h-11 items-center gap-1 rounded-xl px-2" onClick={onBack}><ChevronLeft size={21} /><span>{t('원래 글', 'Back')}</span></button>
      <span className="min-w-0 flex-1 truncate text-sm text-slate-500">@{handle}</span>
      <button type="button" aria-label={t('X 프로필 새로고침', 'Reload X profile')} className="p-3" onClick={() => { setResponse(null); setRetry((value) => value + 1); }}><RefreshCw size={19} /></button>
      <button type="button" aria-label={t('X에서 열기', 'Open on X')} title={t('X에서 열기', 'Open on X')} className="p-3" onClick={openOnX}><ExternalLink size={19} /></button>
    </header>
    <div className="flex-1 min-h-0 overflow-y-auto">
      <div className={`mx-auto w-full max-w-[600px] min-h-full sm:border-x ${isDark ? 'border-slate-800' : 'border-slate-200'}`}>
        <div className={`flex items-center gap-3 border-b px-4 py-4 ${isDark ? 'border-slate-800' : 'border-slate-200'}`}>
          {avatar ? <img src={avatar} alt="" referrerPolicy="no-referrer" className="h-14 w-14 shrink-0 rounded-full object-cover" /> : <span className={`h-14 w-14 shrink-0 rounded-full ${isDark ? 'bg-slate-800' : 'bg-slate-100'}`} />}
          <div className="min-w-0">
            <p className="truncate text-lg font-bold">{name || `@${handle}`}</p>
            <p className="truncate text-sm text-slate-500">@{handle}</p>
          </div>
        </div>
        {error ? <p role="alert" className="px-4 py-6 text-sm text-slate-500">{error}</p>
          : !response ? <p role="status" className="flex items-center justify-center gap-2 py-10 text-sm text-slate-400"><Loader2 className="h-5 w-5 animate-spin" />{t('X 공개 게시물을 불러오는 중입니다…', 'Loading public X posts…')}</p>
          : !articles.length ? <p className="px-4 py-6 text-sm text-slate-500">{t('공개 게시물이 없어요.', 'No public posts.')}</p>
          : <div className="feedex-x-timeline">
            {articles.map((article) => <XPostRow key={article.id} article={article} post={posts.get(article.id) || parseXPost(article)} avatarOf={avatarOf} selected={false} blocked={false} onSelectArticle={open} onOpenXPost={open} isDark={isDark} />)}
          </div>}
      </div>
    </div>
  </section>;
}
