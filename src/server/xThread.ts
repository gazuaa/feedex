import type { D1DatabaseLike, Env } from './types';
import { parseHTML } from 'linkedom';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { xVideoHtml } from '../shared/xMedia';
import { originalUrl, pageProviders, readFeed, restProvider, restingUntil } from './xFeed';
import { xStatusTime } from '../shared/xFeed';
import { xThreadAuthorLink, X_THREAD_MARK, X_THREAD_STYLE, X_VIDEO_STYLE } from '../shared/xThreadStyle';
import { lang, t } from '../shared/i18n';
import { fetchLinkCard, type LinkCard } from './previewImage';
import { publicPageUrl } from './rssBuilder';
export { isXStatusUrl as xStatusUrl } from '../shared/xFeed';

// x.com은 로그인하지 않은 사람에게 댓글을 몇 개만 보여 주고, 다른 사이트의 프레임도 거부한다.
// 그래서 X 글의 웹 보기는 공개 Nitter 글 페이지를 받아 글·인용·첨부·댓글만 앱이 다시 짠 문서로 보여 준다.
// 글 페이지에 봇 확인을 거는 경로는 우회하지 않고 한동안 건너뛴다.
const STATUS = /^https:\/\/x\.com\/([a-z\d_]{1,15})\/status\/(\d{1,20})$/i;
const pageless = new Map<string, number>();
// 글 페이지를 방금 주지 못한 미러(시간 초과·서버 오류·봇 확인). 잠시 그 미러를 뒤로 미뤄, 처음 여는 글이
// 느린 미러에서 8초를 다 쓰고 실패하지 않게 한다. 이 기억은 Worker 인스턴스마다 따로라 짧게만 둔다.
const pageMissed = new Map<string, number>();
/** 봇 확인 화면을 준 미러의 글 페이지를 건너뛰는 시간, 실패한 미러를 뒤로 미루는 시간. */
export const X_PAGELESS_MS = 10 * 60_000;
export const X_PAGE_MISS_MS = 10 * 60_000;
type Element = { querySelector(selector: string): Element | null; querySelectorAll(selector: string): Iterable<Element>; getAttribute(name: string): string | null; textContent: string | null; childNodes: Iterable<Node>; parentElement: Element | null; matches(selector: string): boolean };
type Node = { nodeType: number; nodeName: string; textContent: string | null };


const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// 공개 미러의 글 상세 페이지는 인용 글 안의 외부 링크 카드 이미지를 생략하므로, RSS 본문에 있던 인용 글 이미지를 보충한다.
function feedQuoteMedia(feedHtml: string | null | undefined): string {
  if (!feedHtml) return '';
  const cut = feedHtml.search(/<hr\b/i);
  if (cut < 0) return '';
  const { document } = parseHTML(`<!doctype html><html><body>${feedHtml.slice(cut)}</body></html>`);
  const quote = document.querySelector('blockquote') as unknown as Element | null;
  if (!quote) return '';
  let html = '';
  for (const image of quote.querySelectorAll('img')) {
    const src = image.getAttribute('src') || '';
    if (!/^https:\/\/pbs\.twimg\.com\//i.test(src)) continue;
    html += `<a class="photo" href="${escape(src)}"><img src="${escape(src)}" alt=""></a>`;
  }
  return html ? `<div class="media">${html}</div>` : '';
}

// 인용 상자 안의 작성자(b)나 링크(cite)를 제외하고 글 본문과 줄바꿈만 추출한다.
function quoteNodeText(element: Element | null): string {
  if (!element) return '';
  let text = '';
  for (const node of element.childNodes) {
    if (node.nodeType === 3) text += node.textContent || '';
    else if (node.nodeName === 'BR') text += '\n';
    else if (node.nodeName === 'B' || node.nodeName === 'CITE' || node.nodeName === 'IMG' || node.nodeName === 'FOOTER') { /* 제외 */ }
    else if (node.nodeType === 1) text += quoteNodeText(node as unknown as Element);
  }
  return text;
}

// 공개 미러가 긴 트윗을 140자~280자에서 잘라 보냈을 때, 피드 인용문에 있던 전체 글로 보충한다.
function feedQuoteText(feedHtml: string | null | undefined, statusUrl: string): string {
  if (!feedHtml) return '';
  const cut = feedHtml.search(/<hr\b/i);
  if (cut < 0) return '';
  const { document } = parseHTML(`<!doctype html><html><body>${feedHtml.slice(cut)}</body></html>`);
  const quote = document.querySelector('blockquote') as unknown as Element | null;
  if (!quote) return '';
  const href = quote.querySelector('cite a')?.getAttribute('href') || '';
  const match = /(?:https?:\/\/[^/]+)?\/([a-z\d_]{1,15})\/status\/(\d{1,20})/i.exec(href);
  const targetMatch = /(?:https?:\/\/[^/]+)?\/([a-z\d_]{1,15})\/status\/(\d{1,20})/i.exec(statusUrl);
  if (match && targetMatch && match[2] !== targetMatch[2]) return '';
  return blockquoteText(quote);
}

/**
 * RSS 본문의 인용 글 본문. 미러 글 페이지는 인용한 글이 X 아티클이면 인용 상자에 본문을 비워 두는데,
 * RSS에는 아티클 앞부분이 들어 있다. 인용 주소가 다르면(다른 글을 인용) 빈 글을 돌려준다.
 */
export function feedQuotedPostText(feedHtml: string | null | undefined, quoteUrl: string | null): string {
  if (!feedHtml) return '';
  const cut = feedHtml.search(/<hr\b/i);
  if (cut < 0) return '';
  const { document } = parseHTML(`<!doctype html><html><body>${feedHtml.slice(cut)}</body></html>`);
  const quote = document.querySelector('blockquote') as unknown as Element | null;
  if (!quote) return '';
  const id = (url: string | null | undefined) => /\/status\/(\d{1,20})/.exec(url || '')?.[1] || null;
  const cited = id(quote.querySelector('cite a')?.getAttribute('href')), wanted = id(quoteUrl);
  if (cited && wanted && cited !== wanted) return '';
  // 작성자(b)·주소(cite)·그림은 빼고, 링크·강조 안의 글자와 빈 줄은 살린다.
  [...quote.querySelectorAll('b, cite, footer, img')].forEach((node) => (node as unknown as HTMLElement).remove());
  [...quote.querySelectorAll('br')].forEach((br) => (br as unknown as HTMLElement).replaceWith('\n'));
  [...quote.querySelectorAll('p')].forEach((p) => (p as unknown as HTMLElement).append('\n\n'));
  return (quote.textContent || '').replace(/[ \t]*\n[ \t]*/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 5000);
}

function blockquoteText(quote: Element): string {
  const paragraphs = [...quote.querySelectorAll('p')].map((p) => {
    let t = '';
    for (const node of (p as unknown as Element).childNodes) {
      if (node.nodeType === 3) t += node.textContent || '';
      else if (node.nodeName === 'BR') t += '\n';
      else if (node.nodeName === 'B' || node.nodeName === 'CITE' || node.nodeName === 'IMG' || node.nodeName === 'FOOTER') { /* 제외 */ }
    }
    return t.replace(/[ \t]*[\r\n]+[ \t]*/g, '\n').trim();
  }).filter(Boolean);
  if (paragraphs.length) return paragraphs.join('\n\n');
  return quoteNodeText(quote).replace(/[ \t]*[\r\n]+[ \t]*/g, '\n').trim();
}

// X의 외부 링크 카드 이미지(pbs.twimg.com/card_img/...)는 일주일이 지나면 새 주소로 바뀌고 예전 주소는 404가 된다.
// 그림이 깨졌을 때 공개 미러의 글 상세 페이지에서 현재 카드 이미지 주소를 받아와 본문과 썸네일을 갱신한다.
async function fetchXCardImage(url: string, db?: D1DatabaseLike): Promise<string | null> {
  const match = STATUS.exec(url);
  if (!match) return null;
  const [, username, id] = match;
  for (const provider of pageProviders) {
    if (await restingUntil(provider, db) || (pageless.get(provider) || 0) > Date.now()) continue;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch(`${provider}/${username}/status/${id}`, {
        headers: { Accept: 'text/html', 'User-Agent': 'FeedExRSS/1.0' }, redirect: 'manual', credentials: 'omit', signal: controller.signal,
      });
      if (response.status === 429) { await response.body?.cancel(); await restProvider(provider, response.headers.get('Retry-After'), db); continue; }
      if (!response.ok) { await response.body?.cancel(); continue; }
      const { document } = parseHTML(await readFeed(response, 3_000_000));
      const main = document.querySelector('.main-tweet .timeline-item') as unknown as Element | null;
      if (!main) {
        if (!document.querySelector('.error-panel')) pageless.set(provider, Date.now() + X_PAGELESS_MS);
        continue;
      }
      const hosts = new Set([new URL(provider).hostname]);
      const cardImg = [...main.querySelectorAll('.card .card-image img')].find((node) => !node.matches('.quote *'))?.getAttribute('src') || null;
      if (!cardImg) return null;
      const mapped = originalUrl(cardImg.replace(/#m$/, ''), provider, hosts).replace(/#m$/, '');
      return /^https:\/\/pbs\.twimg\.com\//i.test(mapped) ? mapped : null;
    } catch { /* 다음 경로를 쓴다. */ }
    finally { clearTimeout(timer); }
  }
  return null;
}

export async function refreshXCardImages(url: string, contentHtml: string | null | undefined, db?: D1DatabaseLike): Promise<{ contentHtml: string; thumbnailUrl: string } | null> {
  if (!contentHtml || !/https:\/\/pbs\.twimg\.com\/card_img\//i.test(contentHtml)) return null;
  const quotedUrl = /<blockquote[\s\S]*?https:\/\/pbs\.twimg\.com\/card_img\/[\s\S]*?<cite>\s*<a[^>]+href="(https:\/\/x\.com\/[a-z\d_]{1,15}\/status\/\d{1,20})"/i.exec(contentHtml)?.[1];
  const fresh = await fetchXCardImage(quotedUrl || url, db);
  if (!fresh) return null;
  const updated = contentHtml.replace(/https:\/\/pbs\.twimg\.com\/card_img\/[^"'\s>]+/gi, escape(fresh));
  return { contentHtml: updated, thumbnailUrl: fresh };
}

type XThread = { html: string; url: string; thread: true; partial?: true };
type ParentState = 'visible' | 'missing' | 'unconfirmed';

/** `partial`은 답글인데 미러가 원글을 불러오지 못한 사본이다. 기기는 저장하지 않는다. */
/**
 * 미러 가운데 nitterts는 글의 링크 카드(그림·제목·설명)를 빼고 본문의 링크만 준다. 그 미러로 받은 글은 카드가 사라지므로
 * 이 글의 첫 바깥 링크 페이지에서 대표 정보를 읽어 카드를 만든다. 미러가 카드를 줬으면 그것을 쓴다.
 */
const CARDLESS_PROVIDERS = new Set(['https://nitterts.pages.dev']);
async function missingLinkCard(main: Element, provider: string): Promise<LinkCard | null> {
  // 카드를 주는 미러에서 카드가 없으면 X도 카드를 만들지 않은 글이다. 그때는 링크 페이지를 받지 않는다.
  if (!CARDLESS_PROVIDERS.has(provider)) return null;
  const outside = (node: Element) => !node.matches('.quote *');
  if ([...main.querySelectorAll('.card')].some(outside)) return null;
  const hosts = new Set([provider, ...pageProviders].map((item) => new URL(item).hostname));
  const href = [...main.querySelectorAll('.tweet-content a[href]')].filter(outside)
    .map((node) => node.getAttribute('href') || '')
    .find((value) => {
      try {
        const host = new URL(value).hostname.toLowerCase();
        return /^https?:\/\//i.test(value) && !hosts.has(host) && !/(?:^|\.)(?:x\.com|twitter\.com|t\.co|twimg\.com)$/.test(host);
      } catch { return false; }
    });
  if (!href) return null;
  try { return await fetchLinkCard(publicPageUrl(href), 4000); } catch { return null; }
}

export async function fetchXThread(url: string, feedHtml?: string | null, db?: D1DatabaseLike, feedTitle?: string, loadFeedHtml?: () => Promise<string | null>): Promise<XThread> {
  const match = STATUS.exec(url);
  if (!match) throw new Error('X 글 주소가 아닙니다.');
  const [, username, id] = match;
  let partial: XThread | null = null;
  const now = Date.now(), missedAt = (provider: string) => {
    const at = pageMissed.get(provider) || 0;
    return now - at < X_PAGE_MISS_MS ? at : 0;
  };
  // 최근에 글 페이지를 주지 못한 미러는 뒤로 미룬다. 둘 다 그랬으면 더 오래전에 실패한 쪽부터 본다.
  const order = [...pageProviders].sort((a, b) => missedAt(a) - missedAt(b));
  const failures: string[] = [];
  const missed = (provider: string, reason: string) => { pageMissed.set(provider, Date.now()); failures.push(`${new URL(provider).host} ${reason}`); };
  for (const provider of order) {
    if (await restingUntil(provider, db)) { failures.push(`${new URL(provider).host} 요청 한도로 쉬는 중`); continue; }
    if ((pageless.get(provider) || 0) > Date.now()) { failures.push(`${new URL(provider).host} 봇 확인으로 건너뜀`); continue; }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch(`${provider}/${username}/status/${id}`, {
        headers: { Accept: 'text/html', 'User-Agent': 'FeedExRSS/1.0' }, redirect: 'manual', credentials: 'omit', signal: controller.signal,
      });
      if (response.status === 429) { await response.body?.cancel(); await restProvider(provider, response.headers.get('Retry-After'), db); missed(provider, 'HTTP 429'); continue; }
      if (!response.ok) { await response.body?.cancel(); missed(provider, `HTTP ${response.status}`); continue; }
      const { document } = parseHTML(await readFeed(response, 3_000_000));
      const main = document.querySelector('.main-tweet .timeline-item') as unknown as Element | null;
      if (!main) {
        // 지워진 글 같은 안내 화면은 이 글만의 문제다. 봇 확인처럼 글이 아예 없는 화면이면 이 경로의 글 페이지는 한 시간 쓰지 않는다.
        if (document.querySelector('.error-panel')) failures.push(`${new URL(provider).host} 글 없음 안내`);
        else { pageless.set(provider, Date.now() + X_PAGELESS_MS); missed(provider, '글 없는 화면(봇 확인)'); }
        continue;
      }
      const page = document as unknown as Element;
      const before = page.querySelector('.main-thread .before-tweet');
      // 미러의 'Replying to'는 계정만 가리킬 때도 있다. 앞 글 영역의 표시나 RSS의 답글 표기가 있어야 누락으로 본다.
      const expectsParent = /^R to @[a-z\d_]{1,15}:/i.test(feedTitle || '') || Boolean(before?.querySelector('.timeline-item:is(.unavailable, .earlier-replies)'));
      const parent: ParentState = before?.querySelector('.timeline-item .tweet-header') ? 'visible' : expectsParent ? 'missing' : 'unconfirmed';
      // 인용 상자가 비었으면(인용한 글이 X 아티클) 그 글의 RSS 본문을 한 번만 받아 인용 글을 채운다.
      const quoteBox = [...main.querySelectorAll('.quote')][0];
      if (loadFeedHtml && quoteBox && !quoteBox.querySelector('.quote-text')?.textContent?.trim()) {
        const load = loadFeedHtml; loadFeedHtml = undefined;
        feedHtml = await load() || feedHtml;
      }
      // 이 글이 X 아티클이면 미러의 아티클 페이지에서 본문을 받아 카드 대신 펼친다. 못 받으면 카드로 둔다.
      const articleCard = [...main.querySelectorAll('.article-card .card-container')].find((node) => !node.matches('.quote *'));
      const articlePage = /\/i\/article\/(\d{1,20})/.exec(articleCard?.getAttribute('href') || '')?.[1] === id ? await fetchXArticle(provider, id, db) : null;
      const linkCard = articleCard ? null : await missingLinkCard(main, provider);
      const result = { html: threadDocument(page, main, provider, url, feedHtml, parent, articlePage, linkCard), url, thread: true as const };
      // 답글인데 원글이 없으면 그 미러가 대화를 불러오지 못한 것이다. 다른 미러를 한 번 더 보고, 그래도 없으면 원글 없이 보여 준다.
      pageMissed.delete(provider);
      if (parent !== 'missing') return result;
      partial ??= { ...result, partial: true };
      failures.push(`${new URL(provider).host} 원글 없음`);
    } catch (error) {
      // 다음 경로를 쓴다.
      missed(provider, error instanceof Error && error.name === 'AbortError' ? '응답 시간 초과' : '연결 오류');
    } finally { clearTimeout(timer); }
  }
  // 어느 미러에서 왜 받지 못했는지 Workers 로그에 남긴다. 처음 열 때 실패하고 다시 시도하면 되는 경우를 가려낸다.
  console.warn(`X 글 페이지 ${partial ? '원글 없이 받음' : '실패'}: ${username}/${id} — ${failures.join(', ') || '쓸 수 있는 미러 없음'}`);
  if (partial) return partial;
  throw new Error('X 글 페이지를 받지 못했습니다.');
}

/** X 아티클 페이지. 글을 준 미러에 먼저 묻고, 아티클 페이지가 없는 미러(nitterts)면 다른 글 페이지 미러에 묻는다. */
async function fetchXArticle(first: string, id: string, db?: D1DatabaseLike): Promise<Element | null> {
  for (const provider of [first, ...pageProviders.filter((item) => item !== first)]) {
    if (provider !== first && (await restingUntil(provider, db) || (pageless.get(provider) || 0) > Date.now())) continue;
    const page = await fetchXArticlePage(provider, id);
    if (page) return page;
  }
  return null;
}

/** 미러의 X 아티클 페이지(/i/article/글 번호). 못 받으면 null. */
async function fetchXArticlePage(provider: string, id: string): Promise<Element | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const response = await fetch(`${provider}/i/article/${id}`, {
      headers: { Accept: 'text/html', 'User-Agent': 'FeedExRSS/1.0' }, redirect: 'manual', credentials: 'omit', signal: controller.signal,
    });
    if (!response.ok) { await response.body?.cancel(); return null; }
    const { document } = parseHTML(await readFeed(response, 3_000_000));
    return (document.querySelector('.article-page .article-body') ? document.querySelector('.article-page') : null) as unknown as Element | null;
  } catch { return null; } finally { clearTimeout(timer); }
}

// 화면에 보인 사본을 번역에서 그대로 쓰되, 서버가 만들지 않은 HTML은 번역기에 보내지 않는다.
// 원글 없이 받은 사본은 증표를 따로 만들어, 그런 사본을 받아도 되는 곳(번역)에서만 쓰게 한다.
function threadProof(env: Env, url: string, html: string, partial = false) {
  const key = env.X_SETTINGS_SECRET || env.JWT_SECRET;
  if (!key || key.length < 32 || html.length > 1_000_000) return;
  return createHmac('sha256', key).update(`feedex-x-translation-v1${partial ? '-partial' : ''}\n${url}\n${html}`).digest('base64url');
}

export function xThreadWithProof(env: Env, copy: XThread) {
  return { ...copy, translationProof: threadProof(env, copy.url, copy.html, Boolean(copy.partial)) };
}

/** `allowPartial`이면 원글 없이 받은 사본도 받는다. 요약처럼 결과를 저장해 두는 곳은 완성본만 받는다. */
export function verifiedXThread(env: Env, url: string, snapshot: unknown, allowPartial = false): string | undefined {
  if (!snapshot || typeof snapshot !== 'object' || !('html' in snapshot) || !('proof' in snapshot)) return;
  const { html, proof } = snapshot;
  if (typeof html !== 'string' || typeof proof !== 'string' || !/^[\w-]{43}$/.test(proof) || !html.includes(X_THREAD_MARK)) return;
  for (const partial of allowPartial ? [false, true] : [false]) {
    const expected = threadProof(env, url, html, partial);
    if (expected && timingSafeEqual(Buffer.from(expected), Buffer.from(proof))) return html;
  }
}

export function xThreadTranslationBody(html: string): string {
  const { document } = parseHTML(html);
  const main = document.querySelector('main');
  if (!main?.querySelector('article.post.main')) return '';
  main.querySelectorAll('.avatar-link, .avatar, .mini, .stats, .replying, .more, .empty').forEach(node => node.remove());
  main.querySelectorAll('.who').forEach(node => node.setAttribute('translate', 'no'));
  for (const text of main.querySelectorAll('.text')) {
    if (text.querySelector('p')) continue;
    // Workers AI는 문단을 번역한다. 일반 X 글과 인용 글에도 문단을 만들어 준다.
    const paragraph = document.createElement('p');
    paragraph.innerHTML = text.innerHTML;
    text.replaceChildren(paragraph);
  }
  return main.innerHTML;
}

export function xThreadSummaryPosts(html: string) {
  const { document } = parseHTML(html);
  if (!document.querySelector('main > article.post.main')) return [];
  // 본 대화의 글만 고른다. 댓글은 별도 section 안에 있고 여기에는 포함되지 않는다.
  return [...document.querySelectorAll('main > article.post:is(.before, .main, .after)')].map(post => ({
    kind: post.classList.contains('main') ? 'selected' : post.classList.contains('before') ? 'before' : 'after',
    // X 아티클 글은 글 칸이 비고 본문이 펼친 아티클(.x-article)에 있다. 함께 요약한다.
    body: (post.querySelector('.body > .text')?.innerHTML || '') + (post.querySelector('.body > .x-article')?.innerHTML || ''),
    quote: post.querySelector('.quote-post .text')?.innerHTML || '',
    author: post.querySelector('.body > .who span')?.textContent?.trim() || '',
    quoteAuthor: post.querySelector('.quote .who span')?.textContent?.trim() || '',
  } as const));
}

function threadDocument(document: Element, main: Element, provider: string, statusUrl: string, feedHtml: string | null | undefined, parent: ParentState, articlePage: Element | null = null, linkCard: LinkCard | null = null): string {
  // 아티클은 다른 미러에서 받을 수 있어, 글 페이지 미러 주소는 모두 X 주소로 바꾼다.
  const hosts = new Set([provider, ...pageProviders].map((item) => new URL(item).hostname));
  const link = (value: string | null) => {
    if (!value) return null;
    const mapped = originalUrl(value.replace(/#m$/, ''), provider, hosts).replace(/#m$/, '');
    return /^https?:\/\//i.test(mapped) ? mapped : null;
  };
  // 글 본문은 글자·링크·줄바꿈만 남긴다. 인용 글 본문은 하나의 링크라 그 안의 링크는 글자로 둔다.
  // 링크 안에 링크를 넣으면 브라우저가 바깥 링크를 거기서 닫아, 나머지 글이 상자 밖으로 흘러나온다.
  const rich = (element: Element | null, inLink = false): string => {
    if (!element) return '';
    let html = '';
    for (const node of element.childNodes) {
      if (node.nodeType === 3) html += escape(node.textContent || '');
      else if (node.nodeName === 'BR') html += '<br>';
      else if (node.nodeName === 'A') {
        const href = link((node as unknown as Element).getAttribute('href'));
        html += !href ? escape(node.textContent || '') : inLink ? `<span class="link">${escape(node.textContent || '')}</span>` : `<a href="${escape(href)}">${escape(node.textContent || '')}</a>`;
      } else if (node.nodeType === 1) html += rich(node as unknown as Element, inLink);
    }
    return html;
  };
  // 인용한 글 안의 요소가 아니라 이 글 자신의 요소를 찾는다.
  const own = (item: Element, selector: string) => [...item.querySelectorAll(selector)].find((node) => !node.matches('.quote *')) || null;
  // 처음 화면에 보이는 원글·이어진 글의 그림은 바로 받는다. 늦게 받는 그림은 문서의 load를 기다리지 않아서,
  // 앱이 미리보기를 걷어 낸 뒤에 아바타와 사진이 비었다가 채워지며 깜빡였다. 화면 아래 댓글의 그림만 늦게 받는다.
  const lazy = (kind: string) => kind === 'reply' ? ' loading="lazy"' : '';
  const media = (item: Element, href: string, kind: string, container?: Element | null) => {
    const box = container || own(item, '.attachments');
    if (!box) return '';
    let html = '';
    for (const image of box.querySelectorAll('img')) {
      const src = link(image.getAttribute('src')), rawFull = link(image.parentElement?.getAttribute('href') || null);
      const full = rawFull && /^https:\/\/pbs\.twimg\.com\//i.test(rawFull) ? rawFull : src;
      if (src) html += `<a class="photo" href="${escape(full!)}"><img src="${escape(src)}" alt=""${lazy(kind)}></a>`;
    }
    for (const video of box.querySelectorAll('video')) {
      const poster = link(video.getAttribute('poster'));
      const source = link(video.getAttribute('src') || video.querySelector('source')?.getAttribute('src') || video.getAttribute('data-url'));
      html += xVideoHtml(source, poster, href, video.matches('video.gif'));
    }
    return html ? `<div class="media">${html}</div>` : '';
  };
  // X 아티클 본문: 표지, 제목, 문단·소제목·목록·인용·그림만 남긴다. 글쓴이와 숫자는 글 머리와 아래에 이미 있다.
  const articleBody = (page: Element) => {
    const photo = (image: Element | null | undefined) => {
      const src = link(image?.getAttribute('src') || null), rawFull = link(image?.parentElement?.getAttribute('href') || null);
      if (!src || !/^https:\/\/pbs\.twimg\.com\//i.test(src)) return '';
      const full = rawFull && /^https:\/\/pbs\.twimg\.com\//i.test(rawFull) ? rawFull : src;
      return `<a class="photo" href="${escape(full)}"><img src="${escape(src.replace(/([?&]name=)small\b/, '$1medium'))}" alt=""></a>`;
    };
    const body = page.querySelector('.article-body');
    // 스크립트·스타일의 글자는 본문이 아니다.
    for (const node of [...(body?.querySelectorAll('script, style, noscript, template') || [])]) (node as unknown as HTMLElement).remove();
    let html = '';
    for (const node of [...(body?.querySelectorAll(':scope > *') || [])]) {
      if (node.matches('.article-title, .article-author, .tweet-stats')) continue;
      const tag = (node as unknown as { nodeName: string }).nodeName;
      if (tag === 'P') { const text = rich(node); if (text.trim()) html += `<p>${text}</p>`; }
      else if (/^H[1-6]$/.test(tag)) html += `<h3>${rich(node)}</h3>`;
      else if (tag === 'UL' || tag === 'OL') html += `<${tag.toLowerCase()}>${[...node.querySelectorAll('li')].map((item) => `<li>${rich(item)}</li>`).join('')}</${tag.toLowerCase()}>`;
      else if (tag === 'BLOCKQUOTE') html += `<blockquote>${rich(node)}</blockquote>`;
      else if (tag === 'PRE') html += `<pre>${escape(node.textContent || '')}</pre>`;
      else if (node.querySelector('img, video')) {
        const images = [...node.querySelectorAll('img')].map(photo).join('');
        if (images) html += `<div class="media">${images}</div>`;
      } else { const text = rich(node); if (text.trim()) html += `<p>${text}</p>`; }
    }
    if (!html) return '';
    const cover = photo(page.querySelector('.article-cover'));
    const title = escape(page.querySelector('.article-title')?.textContent?.trim() || '');
    return `<div class="x-article">${cover ? `<div class="media">${cover}</div>` : ''}${title ? `<h2>${title}</h2>` : ''}${html}</div>`;
  };
  const card = (item: Element, kind: string) => {
    if (kind === 'main' && articlePage && own(item, '.article-card')) {
      const article = articleBody(articlePage);
      if (article) return article;
    }
    const box = own(item, '.card');
    // 미러가 카드를 빼먹은 이 글은 링크 페이지에서 읽은 카드로 채운다.
    if (!box && kind === 'main' && linkCard) {
      return `<a class="card" href="${escape(linkCard.href)}">${linkCard.image ? `<img src="${escape(linkCard.image)}" alt=""${lazy(kind)}>` : ''}<span><strong>${escape(linkCard.title)}</strong>${linkCard.description ? `<small>${escape(linkCard.description)}</small>` : ''}<em>${escape(linkCard.site)}</em></span></a>`;
    }
    const href = link(box?.querySelector('.card-container')?.getAttribute('href') || null);
    if (!box || !href) return '';
    const image = link(box.querySelector('.card-image img')?.getAttribute('src') || null);
    const text = (selector: string) => escape(box.querySelector(selector)?.textContent?.trim() || '');
    return `<a class="card" href="${escape(href)}">${image ? `<img src="${escape(image)}" alt=""${lazy(kind)}>` : ''}<span><strong>${text('.card-title')}</strong><small>${text('.card-description')}</small><em>${text('.card-destination')}</em></span></a>`;
  };
  const quote = (item: Element, kind: string) => {
    const box = item.querySelector('.quote');
    if (!box) return '';
    const href = link(box.querySelector('.quote-link')?.getAttribute('href') || null);
    const name = escape(box.querySelector('.fullname')?.textContent?.trim() || ''), user = box.querySelector('.username')?.textContent?.trim() || '';
    const attachments = box.querySelector('.quote-media-container, .attachments');
    const avatar = link(box.querySelector('img.avatar')?.getAttribute('src') || null);
    const quoteMedia = (attachments ? media(box, href || statusUrl, kind, attachments) : '') || (kind === 'main' ? feedQuoteMedia(feedHtml) : '');
    const author = xThreadAuthorLink(user, `${avatar ? `<img class="mini" src="${escape(avatar)}" alt=""${lazy(kind)}>` : ''}<b>${name}</b> <span>${escape(user)}</span>`);
    // 인용한 글이 X 아티클이면 미러 글 페이지에 본문이 없다. 원글이면 RSS 본문의 인용 글로 채운다.
    const fromFeed = kind === 'main' && !box.querySelector('.quote-text')?.textContent?.trim() ? feedQuotedPostText(feedHtml, href) : '';
    const text = rich(box.querySelector('.quote-text'), true)
      || (fromFeed ? fromFeed.split(/\n{2,}/).map((part) => escape(part).replace(/\n/g, '<br>')).join('<br><br>') : '')
      || t('인용 글 열기', 'Open quoted post');
    // 원글처럼 인용 글에도 날짜를 둔다. 미러가 날짜를 주지 않으면 글 번호에서 읽는다.
    const dated = box.querySelector('.tweet-date a');
    const stamp = xStatusTime(href);
    const shortDate = dated?.textContent?.trim() || (stamp ? new Intl.DateTimeFormat(lang(), { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(stamp)) : '');
    const fullDate = dated?.getAttribute('title') || stamp || '';
    const when = shortDate ? ` · <time title="${escape(fullDate)}">${escape(shortDate)}</time>` : '';
    return `<div class="quote"><span class="who">${author}${when}</span><a class="quote-post" href="${escape(href || statusUrl)}"><span class="text">${text}</span></a>${quoteMedia}</div>`;
  };
  const stats = (item: Element) => {
    const labels: Record<string, string> = { 'icon-comment': t('댓글', 'Replies'), 'icon-retweet': t('재게시', 'Reposts'), 'icon-quote': t('인용', 'Quotes'), 'icon-heart': t('좋아요', 'Likes'), 'icon-views': t('조회', 'Views') };
    const parts = [...item.querySelectorAll('.tweet-stats .tweet-stat')].flatMap((stat) => {
      const icon = [...stat.querySelectorAll('span')].map((span) => span.getAttribute('class') || '').find((name) => labels[name]);
      const count = stat.textContent?.trim();
      return icon && count ? [`${labels[icon]} ${escape(count)}`] : [];
    });
    return parts.length ? `<p class="stats">${parts.join(' · ')}</p>` : '';
  };
  const post = (item: Element, kind: string) => {
    const header = item.querySelector('.tweet-header');
    const avatar = link(header?.querySelector('img.avatar')?.getAttribute('src') || null);
    const name = escape(header?.querySelector('.fullname')?.textContent?.trim() || '');
    const user = header?.querySelector('.username')?.textContent?.trim() || '';
    const date = header?.querySelector('.tweet-date a');
    const href = link(date?.getAttribute('href') || null) || statusUrl;
    const when = escape(kind === 'main' ? item.querySelector('.tweet-published')?.textContent?.trim() || date?.getAttribute('title') || '' : date?.textContent?.trim() || '');
    const replying = kind !== 'main' || parent !== 'unconfirmed' ? own(item, '.replying-to') : null;
    const contentNode = own(item, '.tweet-content');
    let contentHtml = rich(contentNode);
    if (kind === 'main') {
      const feedQuote = feedQuoteText(feedHtml, statusUrl);
      const textOnly = contentNode?.textContent?.trim() || '';
      if (feedQuote && feedQuote.length > textOnly.length + 30) {
        const paragraphs = feedQuote.split(/\n{2,}/).filter(Boolean);
        contentHtml = paragraphs.length
          ? paragraphs.map((p) => `<p>${escape(p).replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}">${u}</a>`).replace(/\n/g, '<br>')}</p>`).join('')
          : escape(feedQuote).replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}">${u}</a>`).replace(/\n/g, '<br>');
      }
    }
    const portrait = avatar ? xThreadAuthorLink(user, `<img class="avatar" src="${escape(avatar)}" alt=""${lazy(kind)}>`, true) : '<span class="avatar"></span>';
    const author = xThreadAuthorLink(user, `<b>${name}</b> <span>${escape(user)}</span>`);
    return `<article class="post ${kind}">${portrait}<div class="body">`
      + `<p class="who">${author} · <a href="${escape(href)}" title="${escape(date?.getAttribute('title') || '')}">${when}</a></p>`
      + (replying ? `<p class="replying">${rich(replying)}</p>` : '')
      + `<div class="text">${contentHtml}</div>${media(item, href, kind)}${card(item, kind)}${quote(item, kind)}${stats(item)}</div></article>`;
  };
  // "이전 답글 더 보기" 같은 칸은 글이 아니므로 뺀다.
  const items = (selector: string, kind: string) => [...document.querySelectorAll(selector)].filter((item) => item.querySelector('.tweet-header')).map((item) => post(item, kind)).join('');
  const replies = [...document.querySelectorAll('.replies .reply')].map((group) => `<div class="thread">${[...group.querySelectorAll('.timeline-item')].map((item) => post(item, 'reply')).join('')}</div>`).join('');
  const more = document.querySelector('.replies .show-more');
  const header = main.querySelector('.tweet-header');
  const title = escape(`${header?.querySelector('.fullname')?.textContent?.trim() || 'X'} (${header?.querySelector('.username')?.textContent?.trim() || ''}) ${t('X 글', 'X post')}`);
  return `<!doctype html><html lang="${lang()}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><base href="${escape(statusUrl)}" target="_blank">${X_THREAD_MARK}<title>${title}</title><style>${X_THREAD_STYLE}${X_VIDEO_STYLE}</style></head><body><main>`
    + (parent === 'missing' ? `<p class="empty parent-missing">${t('공개 미러가 이 답글의 원글을 불러오지 못했어요. 위의 다시 시도를 누르거나 X에서 열어 보세요.', 'The public mirror did not return the original post. Try again or open it on X.')}</p>` : items('.main-thread .before-tweet .timeline-item', 'before')) + post(main, 'main') + items('.main-thread .after-tweet .timeline-item', 'after')
    + `<section class="replies"><h2>${t('댓글', 'Replies')}</h2>${replies || `<p class="empty">${t('아직 보이는 댓글이 없어요.', 'No replies to show yet.')}</p>`}</section>`
    + `<p class="more"><a data-x-external href="${escape(statusUrl)}">${more ? t('댓글 더 보기 · ', 'More replies · ') : ''}${t('X에서 열기 (로그인한 상태로 보기·반응)', 'Open on X to view or react while signed in')}</a></p>`
    + '</main></body></html>';
}
