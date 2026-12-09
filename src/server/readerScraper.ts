import { parseHTML } from 'linkedom';
import { sanitizeContentHtml } from './rssParser';
import { extractOriginalPublishedAt } from './publicationDate';
import { extractPreviewImage } from './previewImage';
import { publicPageUrl, renderPage } from './rssBuilder';
import { revealLazyImages } from '../shared/lazyImages';
import { preserveYouTubeIframes } from '../shared/youtubeEmbed';
import { dropSiteClasses } from '../shared/siteClasses';
import { dropArticleChrome, pageTitles } from '../shared/articleChrome';
import { fetchPublicWebPage } from '../shared/publicWebPage';
import { READER_BODY_VERSION, type ReaderPageKind } from '../shared/readerPageKind';
import type { Env } from './types';

export const READER_FALLBACK_MARK = 'reader-fallback-content';
export const realFullContent = (html: string | null | undefined): string | null =>
  html && !html.includes(READER_FALLBACK_MARK) ? html : null;

/** 예전 추출기가 기사 대신 짧은 카드나 미리보기를 저장한 경우 한 번 다시 뽑는다. */
export function readerBodyNeedsRefresh(html: string): boolean {
  if (html.startsWith(READER_BODY_VERSION)) return false;
  const { document } = parseHTML(`<div id="reader-check">${html}</div>`);
  const body = document.getElementById('reader-check');
  return (body?.querySelectorAll('p').length ?? 0) <= 1 && (body?.textContent?.trim().length ?? 0) < 1_000;
}

export interface ScrapedArticleResult {
  fullContentHtml: string | null;
  leadImageUrl: string | null;
  scrapedFromWeb: boolean;
  originalPublishedAt: string | null;
  pageKind?: ReaderPageKind;
  /** 본문을 못 받았을 때 그 이유. 요약 실패를 사용자에게 짧게 알리는 데 쓴다. */
  failure?: ReaderFailure;
  status?: number;
}

export type ReaderFailure = 'paywall' | 'blocked' | 'missing' | 'http' | 'timeout' | 'unreachable' | 'empty' | 'invalid';
// 여러 번 시도하며 생긴 이유 가운데 사용자에게 더 쓸모 있는 것을 남긴다.
const FAILURE_RANK: ReaderFailure[] = ['paywall', 'blocked', 'missing', 'empty', 'http', 'timeout', 'unreachable', 'invalid'];

/** 받은 페이지가 기사 대신 유료 안내나 확인·로그인 화면인지 본다. */
export function readerPageProblem(html: string): 'paywall' | 'blocked' | null {
  if (/"isAccessibleForFree"\s*:\s*(?:false|"false")/.test(html)) return 'paywall';
  const title = /<title[^>]*>([^<]*)/i.exec(html)?.[1] || '';
  return /security checkpoint|just a moment|verify you are human|access denied|sign in|log in/i.test(title) ? 'blocked' : null;
}

/** 읽을 수 있는 공개 기사 본문만 뽑는다. 확인 화면과 로그인 페이지는 절대 캐시하지 않는다. */
export function extractReaderContent(html: string, url: string, fallbackHtml: string | null): ScrapedArticleResult | null {
  const { document } = parseHTML(html);
  if (/security checkpoint|just a moment|verify you are human|access denied|sign in|log in/i.test(document.querySelector('title')?.textContent || '') || /"isAccessibleForFree"\s*:\s*(?:false|"false")/.test(html)) return null;
  const leadImageUrl = extractPreviewImage(html, url);
  const pagePublishedAt = extractOriginalPublishedAt(html, url);
  const originalPublishedAt = pagePublishedAt || extractOriginalPublishedAt(fallbackHtml, url);
  const ogType = document.querySelector('meta[property="og:type"]')?.getAttribute('content')?.trim().toLowerCase();
  const titles = pageTitles(document);
  document.querySelectorAll('script,style,noscript,template,nav,header,footer,aside,form,object,embed,svg,math,link,meta,base,[hidden],[aria-hidden="true"]').forEach((node) => node.remove());
  preserveYouTubeIframes(document, url);
  revealLazyImages(document, url);
  const readable = (node: { textContent: string | null; querySelector?(selector: string): unknown }) =>
    (node.textContent || '').replace(/\s+/g, ' ').trim().length > 120 ||
    (Boolean(node.querySelector?.('iframe[src*="youtube.com/embed/"]')) && (node.textContent || '').replace(/\s+/g, ' ').trim().length > 20);
  const longest = (selector: string) => [...document.querySelectorAll(selector)].filter(readable)
    .sort((a, b) => (b.textContent?.length || 0) - (a.textContent?.length || 0))[0];
  // 예를 들어 Decrypt의 article 태그는 관련 글 카드이고 실제 본문은 .post-content에 있다.
  const articleBody = longest('[itemprop="articleBody"], .post-content, .entry-content, .article-content, #article-view-content-div, .article_view, .view_content')
    || longest('article:has(p), .prose, #contents');
  const content = articleBody || document.querySelector('main');
  const blocks = [...(content || document).querySelectorAll('p,h2,h3,blockquote,pre,ul,ol,iframe')];
  const candidate = content && readable(content) ? content.innerHTML : blocks.slice(0, 80).map((node) => node.outerHTML).join('\n');
  // 일반 랜딩 페이지도 글을 뽑을 수 있으므로, 기사 표기나 실제 기사 구조가 있을 때만 자동으로 펼친다.
  const hasEditorialStructure = articleBody && articleBody.querySelectorAll('p').length >= 2
    && (articleBody.matches('[itemprop="articleBody"]') || articleBody.closest('article')?.querySelector('h1'));
  const pageKind = ogType === 'article' || pagePublishedAt || (!ogType && hasEditorialStructure) ? 'article' : 'site';
  const { document: safe } = parseHTML(`<div id="reader-body">${candidate}</div>`);
  for (const element of safe.querySelectorAll('*')) {
    for (const { name, value } of Array.from(element.attributes)) {
      if (/^on/i.test(name) || ['srcdoc', 'style'].includes(name.toLowerCase()) || (/^(?:href|src|action|formaction|xlink:href)$/i.test(name) && /^\s*(?:javascript|vbscript|data:text\/html)/i.test(value))) element.removeAttribute(name);
    }
  }
  dropArticleChrome(safe.querySelector('#reader-body')!, titles);
  dropSiteClasses(safe.querySelector('#reader-body')!);
  const sanitized = sanitizeContentHtml(safe.querySelector('#reader-body')?.innerHTML || '', url);
  if (!sanitized || (sanitized.replace(/<[^>]+>/g, '').trim().length <= 120 && !sanitized.includes('youtube.com/embed/'))) return null;
  return { fullContentHtml: sanitized, leadImageUrl, scrapedFromWeb: true, originalPublishedAt, pageKind };
}

export async function scrapeFullArticle(url: string, fallbackHtml: string | null, _title: string, env?: Pick<Env, 'BROWSER'>, phone = false): Promise<ScrapedArticleResult> {
  let failure: ReaderFailure | undefined, status: number | undefined;
  const note = (next: ReaderFailure, code?: number) => {
    if (!failure || FAILURE_RANK.indexOf(next) < FAILURE_RANK.indexOf(failure)) { failure = next; status = code; }
  };
  const noteError = (error: unknown) => note(error instanceof Error && /timeout|abort/i.test(error.name) ? 'timeout' : 'unreachable');
  const unavailable = (): ScrapedArticleResult => ({ fullContentHtml: null, leadImageUrl: null, scrapedFromWeb: false, originalPublishedAt: extractOriginalPublishedAt(fallbackHtml, url), failure: failure ?? 'empty', status });
  const extracted = (html: string, resolvedUrl: string) => {
    const result = extractReaderContent(html, resolvedUrl, fallbackHtml);
    if (!result?.fullContentHtml) { note(readerPageProblem(html) ?? 'empty'); return null; }
    return { ...result, fullContentHtml: READER_BODY_VERSION + result.fullContentHtml };
  };
  try { publicPageUrl(url); } catch { note('invalid'); return unavailable(); }
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; FeedEx/1.0)', Accept: 'text/html,application/xhtml+xml' },
      signal: AbortSignal.timeout(7000), redirect: 'follow',
    });
    if (res.ok && res.headers.get('x-vercel-mitigated') !== 'challenge' && res.headers.get('cf-mitigated') !== 'challenge') {
      const result = extracted((await res.text()).slice(0, 2_000_000), publicPageUrl(res.url || url));
      if (result) return result;
    } else {
      note(res.ok || [401, 403, 429].includes(res.status) ? 'blocked' : [404, 410].includes(res.status) ? 'missing' : 'http', res.ok ? undefined : res.status);
      await res.body?.cancel();
    }
  } catch (error) { noteError(error); /* 아래의 공개 브라우저 렌더링 페이지를 시도한다. */ }
  if (env?.BROWSER) {
    try {
      const page = await renderPage(url, env, 'article', phone);
      const result = extracted(page.html, page.url);
      if (result) return result;
    } catch (error) { noteError(error); /* 실제 피드 본문이나 조치할 수 있는 오류를 남긴다. */ }
  }
  try {
    const page = await fetchPublicWebPage(url, { timeoutMs: 8_000 });
    if (page) {
      const result = extracted(page.html, page.url);
      if (result) return result;
    }
  } catch (error) { noteError(error); /* 웹 보기와 같은 공개 사본도 받지 못했다. */ }
  return unavailable();
}
