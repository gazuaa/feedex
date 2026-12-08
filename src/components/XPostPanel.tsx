import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ExternalLink, Languages, Loader2, RefreshCw, Share2, Sparkles } from 'lucide-react';
import { apiRequest, type ArticleItem } from '../client/api';
import { copyText } from '../client/share';
import { ArticleShareMenu } from './ArticleShareMenu';
import { readContent, writeContent } from '../client/deviceContent';
import { AiSummaryCard, WebPager } from './ArticleDrawer';
import { framedCopy, useMobileViewport } from '../client/mobile';
import { pushReaderLayer, type ReaderLayer } from '../client/navigation';
import { xThreadPreview } from '../client/xThreadPreview';
import { useCopyTheme } from '../client/copyTheme';
import { useXPostFrame, useXReadingCarry } from '../client/xPostFrame';
import { X_THREAD_MARK, X_THREAD_STYLE, X_VIDEO_STYLE } from '../shared/xThreadStyle';
import type { XPost } from '../client/xTimeline';
import { SHARE_ARTICLE_EVENT } from '../client/frameKeys';
import { t } from '../shared/i18n';

export interface XPostTarget { articleId: string; url: string; quote?: XPost['quote'] }
type Copy = { html: string; url: string; thread?: boolean; partial?: boolean; translationProof?: string };
type Translation = { html: string; provider: string; alreadyTargetLanguage?: boolean; alreadyKorean?: boolean; notice?: string };
type Summary = { copy: Copy; open: boolean; pending: boolean; text?: string; error?: string };
/** 사본이 다 그려지기를 기다리며 미리보기를 덮어 두는 최대 시간. 이미지가 멈춰도 이 뒤에는 사본을 보여 준다. */
const PREVIEW_HOLD_MS = 3000;
const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** 사본에서 이 글 본문 글자를 읽는다. 공유할 때 제목으로 쓴다. */
function postTextOf(html: string): string {
  const match = /<article\b[^>]*\bclass="[^"]*\bmain\b[^"]*"[^>]*>[\s\S]*?<div\b[^>]*\bclass="[^"]*\btext\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(html);
  return match ? match[1].replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim() : '';
}

const decodeText = (html: string) => html.replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();

/** 미러 서버가 긴 글을 일부만 잘라 보낸 경우, 인용 원문에 있던 전체 글로 본문을 복원한다. */
function enhanceCopyHtml(html: string, quote?: XPost['quote']): string {
  if (!quote?.text) return html;
  const match = /<article\b[^>]*\bclass="[^"]*\bmain\b[^"]*"[^>]*>[\s\S]*?<div\b[^>]*\bclass="[^"]*\btext\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(html);
  if (!match) return html;
  const currentText = match[1].replace(/<[^>]+>/g, '').trim();
  // 인용 글에 링크 카드의 제목·설명이 붙어 왔으면 그만큼 길어 보일 뿐 잘린 글이 아니다. 사본의 카드 글자는 빼고 견준다.
  const card = /<a\b[^>]*\bclass="card"[^>]*>([\s\S]*?)<\/a>/i.exec(html.slice(match.index))?.[1] || '';
  const cardTexts = [...card.matchAll(/<(strong|small)>([\s\S]*?)<\/\1>/gi)].map((item) => decodeText(item[2])).filter((text) => text.length > 10);
  const ownText = cardTexts.reduce((text, part) => text.replace(part, ''), quote.text).trim();
  if (ownText.length <= currentText.length + 30) return html;
  const paragraphs = ownText.split(/\n{2,}/).filter(Boolean);
  const textHtml = paragraphs.length
    ? paragraphs.map((p) => `<p>${escape(p).replace(/https?:\/\/[^\s<]+/g, (url) => `<a href="${url}">${url}</a>`).replace(/\n/g, '<br>')}</p>`).join('')
    : escape(ownText).replace(/https?:\/\/[^\s<]+/g, (url) => `<a href="${url}">${url}</a>`).replace(/\n/g, '<br>');
  const replacement = match[0].replace(match[1], textHtml);
  return html.replace(match[0], replacement);
}

/** 구독 목록을 바꾸지 않고 인용 글·댓글을 현재 본문 영역에서 읽는다. */
export function XPostPanel({ accountId, source, target, onBack, onNotice, isDark, nested = false, active = true }: { accountId: string; source: ArticleItem; target: XPostTarget; onBack: () => void; onNotice?: (text: string) => void; isDark: boolean; nested?: boolean; active?: boolean }) {
  const url = target.url, [retry, setRetry] = useState(0);
  // 이 글에서 인용·댓글로 넘어간 글. 같은 화면을 하나 더 그 위에 쌓는다.
  const [child, setChild] = useState<XPostTarget | null>(null);
  const [copy, setCopy] = useState<Copy | null>(null), [error, setError] = useState('');
  const frame = useRef<HTMLIFrameElement>(null);
  const activeCopy = copy?.url === url ? copy : null;
  const [translation, setTranslation] = useState<{ copy: Copy; result: Translation } | null>(null);
  const [translated, setTranslated] = useState(false);
  const [translating, setTranslating] = useState(false);
  const [translationError, setTranslationError] = useState('');
  const translationRequest = useRef<AbortController | null>(null);
  const result = activeCopy && translation?.copy === activeCopy ? translation.result : null;
  const alreadyTranslated = result?.alreadyTargetLanguage ?? result?.alreadyKorean;
  const showTranslation = Boolean(translated && result && !alreadyTranslated);
  const [summary, setSummary] = useState<Summary | null>(null);
  const summaryRequest = useRef<AbortController | null>(null);
  const activeSummary = summary?.copy === activeCopy ? summary : null;
  const isMobile = useMobileViewport();
  const [sharing, setSharing] = useState(false);
  const [assisting, setAssisting] = useState(false);
  const isActive = active && !child;
  useEffect(() => {
    if (!isActive) return;
    // 지금 보이는 X 글 화면에서만 H 공유 단축키를 받는다.
    const onShare = () => {
      setAssisting(false);
      setSharing(true);
    };
    window.addEventListener(SHARE_ARTICLE_EVENT, onShare);
    return () => window.removeEventListener(SHARE_ARTICLE_EVENT, onShare);
  }, [isActive]);
  useEffect(() => {
    if (!assisting) return;
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); setAssisting(false); } };
    window.addEventListener('keydown', close, true);
    return () => window.removeEventListener('keydown', close, true);
  }, [assisting]);
  // 휴대폰에서는 X 글 화면마다 기록을 한 칸씩 쌓는다(pushReaderLayer). 그래야 iOS 가장자리 밀기가
  // 목록이 아니라 바로 전 화면으로 돌아간다. 닫기는 기록 이동이 하고, 기록을 쓰지 않는 컴퓨터에서는 직접 닫는다.
  const layer = useRef<ReaderLayer | null>(null);
  const closePanel = useRef(onBack); closePanel.current = onBack;
  useEffect(() => {
    layer.current = pushReaderLayer(() => closePanel.current());
    return () => { layer.current?.release(); layer.current = null; };
  }, []);
  const back = () => { if (layer.current) layer.current.back(); else onBack(); };
  const open = useCallback((next: string, hint?: { text: string; name?: string; handle?: string }) => {
    const match = /^https?:\/\/(?:(?:www\.|mobile\.)?(?:twitter\.com|x\.com)|[^/]+)\/([a-z\d_]{1,15})\/status\/(\d{1,20})(?:[/?#]|$)/i.exec(next);
    if (!match) return;
    const normalized = `https://x.com/${match[1]}/status/${match[2]}`;
    if (normalized === url) return;
    // 번역해 보는 중에는 눌린 글 미리보기 글자도 번역본이라 원문 미리보기로 쓰지 않는다.
    const quote = hint?.text && !showTranslation ? { name: hint.name || '', handle: hint.handle || '', text: hint.text, href: normalized, media: [] } : null;
    setChild((current) => current ?? { articleId: target.articleId, url: normalized, quote });
  }, [showTranslation, target.articleId, url]);
  useCopyTheme(frame, isDark);
  useXPostFrame(frame, open, url);
  const activeQuote = target.quote || null;
  const handle = /^https:\/\/x\.com\/([^/]+)\//.exec(url)?.[1] || 'X';
  const preview = useMemo(() => {
    const quote = activeQuote;
    const media = (quote?.media || []).map((item) => item.video ? `<a href="${escape(url)}">Video<img src="${escape(item.src)}"></a>` : `<img src="${escape(item.src)}">`).join('');
    const paragraphs = (quote?.text || '').split(/\n{2,}/).filter(Boolean);
    const textHtml = paragraphs.length
      ? paragraphs.map((p) => `<p>${escape(p).replace(/\n/g, '<br>')}</p>`).join('')
      : `<p>${escape(quote?.text || '')}</p>`;
    return xThreadPreview({ ...source, url, title: quote?.text || t('글을 불러오는 중…', 'Loading post…'), published_at: '', feed_title: `${quote?.name || handle} (@${handle})`, feed_html_url: `https://x.com/${handle}`, feed_favicon: null, content_html: `${textHtml}${media}` }, Boolean(error));
  }, [url, activeQuote, handle, source, error]);
  useEffect(() => {
    let active = true;
    const controller = new AbortController(); setError('');
    const load = async () => {
      const key = `x-post:${url}`, cached = retry ? undefined : await readContent(accountId, key);
      if (!active) return;
      if (cached && 'html' in cached.data && !cached.data.partial && cached.data.html.includes(X_THREAD_MARK)) {
        setCopy(cached.data);
        return;
      }
      const result = await apiRequest<Copy>(`/api/articles/${encodeURIComponent(source.id)}/x-post?url=${encodeURIComponent(url)}`, { signal: controller.signal });
      if (!active) return;
      setCopy(result);
      // 원글을 못 불러온 답글 사본은 저장하지 않고 다음에 다시 받는다.
      if (!result.partial) await writeContent(accountId, key, result);
    };
    void load().catch(() => { if (active) setError(t('글을 불러오지 못했어요. 다시 시도해 주세요.', 'Could not load the post. Please try again.')); });
    return () => { active = false; controller.abort(); };
  }, [accountId, source.id, url, retry]);
  useEffect(() => {
    setTranslated(false); setTranslating(false); setTranslationError('');
    return () => { translationRequest.current?.abort(); translationRequest.current = null; };
  }, [accountId, source.id, url, retry]);
  useEffect(() => () => { summaryRequest.current?.abort(); summaryRequest.current = null; }, [accountId, source.id, url, retry]);
  const snapshot = activeCopy?.translationProof && !activeCopy.partial ? { html: activeCopy.html, proof: activeCopy.translationProof } : undefined;
  // 번역은 원글 없이 받은 대화도 보이는 그대로 한다. 요약은 결과를 저장하므로 완성본만 보낸다.
  const translationSnapshot = activeCopy?.translationProof ? { html: activeCopy.html, proof: activeCopy.translationProof } : undefined;
  const toggleTranslation = async () => {
    if (translationRequest.current) {
      translationRequest.current.abort(); translationRequest.current = null; setTranslating(false);
      return;
    }
    if (!activeCopy) return;
    if (showTranslation) { setTranslated(false); return; }
    if (result) { setTranslated(true); return; }
    const controller = new AbortController();
    translationRequest.current = controller;
    setTranslating(true); setTranslationError('');
    try {
      const response = await apiRequest<Translation>(`/api/articles/${encodeURIComponent(source.id)}/translate`, {
        method: 'POST', body: JSON.stringify({ source: 'full', xUrl: url, xThread: translationSnapshot }), signal: controller.signal,
      });
      if (translationRequest.current !== controller) return;
      setTranslation({ copy: activeCopy, result: response }); setTranslated(true);
    } catch (err) {
      if (translationRequest.current === controller) setTranslationError(err instanceof Error ? err.message : t('번역하지 못했어요. 다시 시도해 주세요.', 'Could not translate. Please try again.'));
    } finally {
      if (translationRequest.current === controller) { translationRequest.current = null; setTranslating(false); }
    }
  };
  const loadSummary = async () => {
    if (!activeCopy || summaryRequest.current) return;
    const controller = new AbortController();
    summaryRequest.current = controller;
    const pending = { copy: activeCopy, open: true, text: activeSummary?.text };
    setSummary({ ...pending, pending: true });
    try {
      const response = await apiRequest<{ aiSummary: string }>(`/api/articles/${encodeURIComponent(source.id)}/summarize`, {
        method: 'POST', body: JSON.stringify({ xUrl: url, xThread: snapshot }), signal: controller.signal,
      });
      if (summaryRequest.current === controller) setSummary({ ...pending, pending: false, text: response.aiSummary });
    } catch (error) {
      if (summaryRequest.current === controller) setSummary({ ...pending, pending: false, error: error instanceof Error ? error.message : t('요약하지 못했어요. 다시 시도해 주세요.', 'Could not summarize. Please try again.') });
    } finally {
      if (summaryRequest.current === controller) summaryRequest.current = null;
    }
  };
  const toggleSummary = () => {
    if (activeSummary?.open) {
      summaryRequest.current?.abort(); summaryRequest.current = null;
      setSummary({ ...activeSummary, open: false, pending: false });
    } else if (activeSummary?.text) {
      setSummary({ ...activeSummary, open: true, error: undefined });
    } else void loadSummary();
  };
  const isReady = Boolean(activeCopy);
  useXReadingCarry(frame, !isReady, url);
  const readyHtml = useMemo(() => {
    if (!activeCopy) return undefined;
    if (!showTranslation || !result) return framedCopy(enhanceCopyHtml(activeCopy.html, activeQuote));
    return framedCopy(`<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><base href="${escape(url)}" target="_blank">${X_THREAD_MARK}<style>${X_THREAD_STYLE}${X_VIDEO_STYLE}</style></head><body><main>${result.html}</main></body></html>`);
  }, [activeCopy, activeQuote, showTranslation, result, url]);
  const previewHtml = useMemo(() => framedCopy(preview), [preview]);
  // 사본이 준비돼도 미리보기 프레임은 지우거나 새로 만들지 않고 위에 그대로 둔다. 그 아래에서 사본을 다 그리면
  // 미리보기를 걷어 낸다. 미리보기를 새 프레임에 다시 그리면 같은 글을 한 번 더 불러오며 화면이 비어 깜빡인다.
  const [holdingPreview, setHoldingPreview] = useState<{ url: string; html: string } | null>(null);
  useEffect(() => {
    if (!isReady && preview) setHoldingPreview({ url, html: previewHtml });
  }, [isReady, preview, previewHtml, url]);
  // 다른 글로 바뀌면 그릴 때 주소로 걸러진다. 여기서 지우면 처음 열 때 방금 잡아 둔 미리보기까지 지워진다.
  useEffect(() => {
    // 사본이 끝내 다 불러와지지 않아도(멈춘 이미지 등) 미리보기에 오래 머물지 않는다.
    if (isReady && holdingPreview) {
      const timer = setTimeout(() => setHoldingPreview(null), PREVIEW_HOLD_MS);
      return () => clearTimeout(timer);
    }
  }, [isReady, holdingPreview]);
  // 공유는 지금 보는 글(인용·댓글에서 넘어간 글 포함)을 다른 글처럼 공유 메뉴로 보낸다. 제목은 그 글의 본문이다.
  const sharedTitle = (activeQuote?.text || (activeCopy ? postTextOf(activeCopy.html) : '') || t(`@${handle}의 X 글`, `X post by @${handle}`)).slice(0, 280);
  const sharedPost: ArticleItem = { ...source, id: `x-post:${url}`, url, title: sharedTitle, thumbnail_url: url === source.url ? source.thumbnail_url : null, summary: null, content_html: null, full_content_html: null, ai_summary: null };
  const copyLink = async () => onNotice?.(await copyText(url) ? t('링크를 복사했어요.', 'Link copied.') : t('링크를 복사하지 못했어요. 원문을 열어 주소를 복사해 주세요.', 'Could not copy the link. Open the original to copy its address.'));
  const frameTitle = t(`${activeQuote?.name || handle} X 글`, `X post by ${activeQuote?.name || handle}`);
  const frameStyle = { colorScheme: isDark ? 'dark' : 'light' } as const;
  const translateAction = translating ? t('번역 취소', 'Cancel translation') : showTranslation ? t('원문 보기', 'Show original') : t('번역', 'Translate');
  const assistLabel = t('번역 및 AI 요약', 'Translation and AI summary');
  const assistItem = `flex min-h-11 w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm ${isDark ? 'hover:bg-slate-800' : 'hover:bg-slate-100'}`;
  const summaryAction = activeSummary?.pending ? t('요약 취소', 'Cancel summary') : activeSummary?.open ? t('요약 닫기', 'Close summary') : t('요약', 'Summary');
  const next = child ? <XPostPanel key={child.url} accountId={accountId} source={source} target={child} onBack={() => setChild(null)} onNotice={onNotice} isDark={isDark} nested active={active} /> : null;
  // 컴퓨터에서는 넘어간 글이 이 글 자리를 차지한다. 휴대폰에서는 이 글을 그대로 둔 채 위에 쌓아, 뒤로 밀 때 이 글이 드러나게 한다.
  if (next && !isMobile) return next;
  return <><div className="contents" inert={Boolean(next) || undefined}><section aria-label={t('앱에서 X 글 보기', 'X post in the app')} className={`feedex-article-reader fixed inset-0 z-50 lg:relative lg:inset-auto lg:z-auto flex h-full min-h-0 min-w-0 w-full flex-col ${isDark ? 'bg-slate-950 text-slate-100' : 'bg-white text-slate-900'}`}>
    <header className={`feedex-linked-post-header relative flex items-center gap-2 border-b px-3 py-3 ${isDark ? 'bg-slate-950 border-slate-800' : 'bg-white border-slate-200'}`}>
      <button type="button" className="inline-flex min-h-11 items-center gap-1 rounded-xl px-2" onClick={back}><ChevronLeft size={21} /><span>{nested ? t('이전 글', 'Previous') : t('원래 글', 'Back')}</span></button>
      <span className="min-w-0 flex-1 truncate text-sm text-slate-500">@{url.split('/')[3]}</span>
      {/* 번역과 요약은 버튼 하나에서 고른다(글 화면 아래 막대의 번역 및 AI 요약 메뉴와 같다). */}
      {/* 메뉴는 머리 막대 오른쪽 끝에 붙인다. 버튼에 붙이면 좁은 화면에서 왼쪽 밖으로 나간다. */}
      <div>
        <button type="button" aria-label={assistLabel} title={assistLabel} aria-haspopup="true" aria-expanded={assisting} disabled={!isReady}
          className={`inline-flex items-center gap-1.5 p-3 disabled:opacity-40 ${showTranslation || activeSummary?.open ? 'text-emerald-600 dark:text-emerald-400' : ''}`} onClick={() => setAssisting((value) => !value)}>
          {translating || activeSummary?.pending ? <Loader2 size={19} className="animate-spin" /> : <Sparkles size={19} />}
          <span className="hidden sm:inline text-xs font-semibold">{t('번역·요약', 'Translate · Summary')}</span>
        </button>
        {assisting && <>
          <div className="fixed inset-0 z-[61]" aria-hidden="true" onClick={() => setAssisting(false)} />
          <div aria-label={assistLabel} className={`absolute right-2 top-full z-[62] mt-1 w-56 rounded-2xl border p-2 shadow-xl ${isDark ? 'border-slate-800 bg-slate-900' : 'border-slate-200 bg-white'}`}>
            <button type="button" aria-label={translateAction} aria-pressed={showTranslation} className={assistItem} onClick={() => { setAssisting(false); void toggleTranslation(); }}>
              {translating ? <Loader2 size={18} className="animate-spin" /> : <Languages size={18} />}{translateAction}
            </button>
            <button type="button" aria-label={summaryAction} aria-pressed={activeSummary?.open ?? false} className={assistItem} onClick={() => { setAssisting(false); toggleSummary(); }}>
              {activeSummary?.pending ? <Loader2 size={18} className="animate-spin" /> : <Sparkles size={18} />}{summaryAction}
            </button>
          </div>
        </>}
      </div>
      <button type="button" aria-label={t('글 공유', 'Share post')} title={t('글 공유 (H)', 'Share post (H)')} aria-expanded={sharing} aria-haspopup="dialog" className="p-3" onClick={() => setSharing(true)}><Share2 size={19} /></button>
      <button type="button" aria-label={t('X 글 새로고침', 'Reload X post')} className="p-3" onClick={() => { setCopy(null); setRetry((value) => value + 1); }}><RefreshCw size={19} /></button>
      <a href={url} target="_blank" rel="noopener noreferrer" aria-label={t('X에서 열기', 'Open on X')} className="p-3"><ExternalLink size={19} /></a>
    </header>
    {error && <p role="status" className="px-4 py-2 text-sm text-slate-500">{error}</p>}
    {(translating || translationError || (translated && result)) && <p role={translationError ? 'alert' : 'status'} className="px-4 py-2 text-sm text-slate-500">
      {translationError || (translating ? t('한국어로 번역하는 중…', 'Translating to English…') : alreadyTranslated ? t('이미 한국어로 된 글이에요.', 'This post is already in English.') : result?.notice || t(`${result?.provider === 'deepl' ? 'DeepL' : 'Workers AI'} 번역`, `Translated by ${result?.provider === 'deepl' ? 'DeepL' : 'Workers AI'}`))}
    </p>}
    {/* 요약 칸은 밀리는 판 안(글 바로 위)에 둔다. 판 밖에 두면 밀 때 요약과 글이 한 박자 어긋나 흔들려 보인다. */}
    <WebPager enabled={isMobile} onBack={back}><div className="flex flex-1 min-h-0 w-full flex-col">
    {activeSummary?.open && <div className="feedex-web-summary">
      <AiSummaryCard isDark={isDark} summarizing={activeSummary.pending} summary={activeSummary.text} error={activeSummary.error || ''}
        loadingLabel={t('X 글을 요약하는 중…', 'Summarizing the X post…')} onRegenerate={loadSummary} onClose={toggleSummary} compact />
    </div>}
    <div className="relative flex-1 min-h-0 w-full overflow-hidden feedex-web-frame">
      {isReady && (
        <iframe
          key={`${url}:ready`}
          ref={frame}
          title={frameTitle}
          srcDoc={readyHtml}
          onLoad={() => setHoldingPreview(null)}
          sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
          referrerPolicy="no-referrer"
          style={frameStyle}
          className="absolute inset-0 h-full w-full border-0 feedex-web-frame"
        />
      )}
      {/* 미리보기 프레임. 사본이 도착해도 같은 프레임을 그대로 두므로 다시 불러오지 않는다. */}
      {(!isReady || holdingPreview?.url === url) && (
        <iframe
          key={`${url}:preview`}
          ref={isReady ? undefined : frame}
          title={frameTitle}
          srcDoc={isReady ? holdingPreview!.html : previewHtml}
          aria-hidden={isReady ? true : undefined}
          tabIndex={isReady ? -1 : undefined}
          sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
          referrerPolicy="no-referrer"
          style={isReady ? { ...frameStyle, zIndex: 1, pointerEvents: 'none' } : frameStyle}
          className="absolute inset-0 h-full w-full border-0 feedex-web-frame"
        />
      )}
    </div></div></WebPager>
    {sharing && <ArticleShareMenu article={sharedPost} isDark={isDark} isMobile={isMobile} onClose={() => setSharing(false)} onCopyLink={() => void copyLink()} onNotice={(text) => onNotice?.(text)} />}
  </section></div>{next}</>;
}
