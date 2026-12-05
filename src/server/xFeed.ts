import { t } from '../shared/i18n';
import type { ParsedArticle, ParsedFeed } from './rssParser';
import { xProfile } from '../shared/xFeed';
import { retryAfterMs } from './retryAfter';
import type { D1DatabaseLike } from './types';
import { describeError, describeResponse, NOT_A_FEED, recordMirror } from './xMirrorHealth';

export const providers = ['https://nitter.mie.foundation', 'https://ruf.st'];
/**
 * X 글 페이지(글·댓글 사본, 아티클)를 받는 미러. RSS 미러 가운데 ruf.st는 글 페이지에 늘 봇 확인 화면을 줘서
 * 글 페이지를 mie 한 곳에만 기대고 있었다. nitterts는 RSS를 끈 TypeScript 포트라 RSS에는 쓰지 않고 글 페이지만 받는다.
 */
export const pageProviders = ['https://nitter.mie.foundation', 'https://nitterts.pages.dev', 'https://ruf.st'];
// 주소를 옮긴 미러. 옛 주소는 301로 새 주소를 알려 주는데, 요청은 주소 이동을 따라가지 않으므로 그동안 이 미러를
// 쓰지 못했다. 옛 주소로 기억해 둔 다음 쪽 위치(x_backfill)도 새 주소에서 이어 받는다.
const MOVED_PROVIDERS: Record<string, string> = { 'https://nitter.mizuki.st': 'https://ruf.st' };
export const currentProvider = (provider: string) => MOVED_PROVIDERS[provider] ?? provider;
const cache = new Map<string, { expires: number; feed: ParsedFeed; bytes: number }>();
let cachedBytes = 0;
const flights = new Map<string, Promise<ParsedFeed>>();
const limited = new Map<string, number>();
let turn = 0;
// 한도를 알린 경로는 그 시간까지 쉬게 한다. 글 피드와 글 페이지 요청이 같은 기록을 쓴다.
export async function restingUntil(provider: string, db?: D1DatabaseLike): Promise<number> {
  const now = Date.now(), local = limited.get(provider) || 0;
  if (local > now) return local;
  const shared = await db?.prepare('SELECT retry_at FROM x_provider_cooldowns WHERE provider=? AND retry_at>?')
    .bind(provider, now).first<number>('retry_at').catch(() => null);
  if (shared) limited.set(provider, shared);
  return shared || 0;
}
export async function restProvider(provider: string, retryAfter: string | null, db?: D1DatabaseLike): Promise<number> {
  const now = Date.now();
  // 경로가 정해 준 대기 시간을 다음 워커 실행과 수동 요청에도 적용한다.
  const resume = Math.max(limited.get(provider) || 0, now + Math.max(30_000, retryAfterMs(retryAfter, now)));
  limited.set(provider, resume);
  await db?.prepare(`INSERT INTO x_provider_cooldowns(provider,retry_at) VALUES(?,?)
    ON CONFLICT(provider) DO UPDATE SET retry_at=MAX(retry_at,excluded.retry_at)`)
    .bind(provider, resume).run().catch(() => {});
  return resume;
}
const LIMIT_MESSAGE = t('X 게시물 제공 경로의 요청 한도에 도달했습니다. 잠시 후 다시 시도해 주세요.', "The X feed provider hit its request limit. Try again in a moment.");
export class XFeedError extends Error {
  // retryAfter는 한도에 걸린 제공 경로 중 가장 먼저 다시 열리는 시점까지 남은 초다.
  constructor(message: string, readonly retryAfter?: number, readonly allProvidersLimited = false) { super(message); this.name = 'XFeedError'; }
}

// 응답 전체를 메모리에 무제한으로 쌓지 않고, 공개 RSS·글 페이지만 읽는다.
export async function readFeed(response: Response, limit = 1_000_000): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) throw new XFeedError(t('X 게시물 응답이 비어 있습니다.', "The X post response is empty."));
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > limit) throw new XFeedError(t('X 게시물 응답이 너무 큽니다.', "The X post response is too large."));
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return new TextDecoder().decode(bytes);
}

export function originalUrl(value: string, provider: string, hosts: ReadonlySet<string>): string {
  try {
    const url = new URL(value, provider);
    if (!hosts.has(url.hostname)) return value;
    // 스트리밍 주소는 미러의 서명 경로 안에 들어 있다. 영상 데이터는 기기가 X 영상 서버에서 받는다.
    if (url.pathname.startsWith('/video/')) {
      const source = decodeURIComponent(url.pathname.split('/').slice(3).join('/'));
      if (/^https:\/\/video\.twimg\.com\//i.test(source)) return source;
    }
    // 이미지 프록시 주소를 원래 공개 이미지 주소로 돌려 혼합 콘텐츠와 불필요한 경유를 줄인다.
    if (url.pathname.startsWith('/pic/')) {
      const path = decodeURIComponent(url.pathname.slice(5));
      if (/^https:\/\/(?:pbs|abs|video)\.twimg\.com\//i.test(path)) return path;
      if (/^(?:pbs|abs|video)\.twimg\.com\//i.test(path)) return `https://${path}`;
      // 원본 크기 이미지(orig/), 프로필 사진, GIF 미리보기도 X 이미지 서버의 같은 경로다.
      const media = path.replace(/^orig\//, '');
      if (/^(?:media|card_img|ext_tw_video_thumb|amplify_video_thumb|tweet_video_thumb|profile_images|profile_banners)\//.test(media)) return `https://pbs.twimg.com/${media}`;
    }
    return `https://x.com${url.pathname}${url.search}`;
  } catch { return value; }
}

function channelImage(xml: string, provider: string, hosts: ReadonlySet<string>): string | null {
  const image = /<image>[\s\S]*?<url>\s*([^<\s]+)\s*<\/url>/i.exec(xml)?.[1];
  return image ? originalUrl(image.replace(/&amp;/g, '&'), provider, hosts) : null;
}
function profileImage(xml: string, provider: string, hosts: ReadonlySet<string>): string | null {
  const url = channelImage(xml, provider, hosts);
  return url && /^https:\/\/pbs\.twimg\.com\/profile_images\//.test(url) ? url : null;
}
/** 채널 그림이 X 기본 얼굴(default_profile_images)이면 계정이 사진을 올리지 않은 것이다. 그림이 없거나 다른 것이면 알 수 없다. */
function hasDefaultPhoto(xml: string, provider: string, hosts: ReadonlySet<string>): boolean {
  return /^https:\/\/(?:abs|pbs)\.twimg\.com\/sticky\/default_profile_images\//.test(channelImage(xml, provider, hosts) || '');
}

type Parse = (xml: string, url: string) => ParsedFeed;

/** 이만큼 지난 글을 리트윗한 것은 받지 않는다. */
export const STALE_REPOST_MS = 24 * 3_600_000;
const REPOST = /^RT by @[a-z\d_]{1,15}:/i;
/**
 * 미러 RSS의 리트윗 날짜는 리트윗한 시각이 아니라 원래 글의 시각이다. 그래서 이틀 전 글을 지금 리트윗하면 이틀 전
 * 날짜의 글이 지금 새로 들어와, 오래된 글이 뒤늦게 올라온 것처럼 보인다. 하루 넘게 지난 글을 리트윗한 것은 뺀다.
 * 리트윗한 시각은 RSS 순서(타임라인 순서, 최신이 위)로 가늠한다. 아래쪽 본인 글보다는 나중이므로 그 날짜가 하한이다.
 * 첫 쪽의 맨 위(위에 본인 글이 없는) 리트윗은 지난번 새로고침 뒤에 한 것이므로 지금(`seenAt`)으로 본다.
 * 시각을 가늠할 수 없으면 남긴다.
 */
export function dropStaleReposts(articles: ParsedArticle[], seenAt?: number): ParsedArticle[] {
  const time = (article: ParsedArticle) => Date.parse(article.publishedAt);
  let ownAbove = false;
  return articles.filter((article, index) => {
    if (!REPOST.test(article.title)) { ownAbove = true; return true; }
    const posted = time(article);
    if (!Number.isFinite(posted)) return true;
    let reposted = !ownAbove && seenAt !== undefined ? seenAt : -Infinity;
    for (const below of articles.slice(index + 1)) {
      if (REPOST.test(below.title)) continue;
      const at = time(below);
      if (Number.isFinite(at)) reposted = Math.max(reposted, at);
    }
    return !Number.isFinite(reposted) || reposted - posted <= STALE_REPOST_MS;
  });
}
/** 미러가 알려 준 더 옛날 글 쪽. 미러마다 위치 값이 다를 수 있어 그 미러와 함께 기억한다. */
export interface XOlderPage { provider: string; cursor: string }
// 미러 RSS는 Min-Id 헤더로 다음 쪽(더 옛날 글)의 위치를 알려 준다.
export function xOlderPage(provider: unknown, cursor: unknown): XOlderPage | undefined {
  if (typeof provider !== 'string' || typeof cursor !== 'string' || !/^[\w-]{8,500}$/.test(cursor)) return;
  const current = currentProvider(provider);
  if (providers.includes(current)) return { provider: current, cursor };
}

// 미러 RSS 한 쪽을 읽는다. 다른 계정이나 보안 확인 페이지면 null이다. 글 주소와 본문의 미러 주소는 X 주소로 바꾼다.
function readXPage(xml: string, provider: string, profile: { username: string; url: string }, parse: Parse) {
  if (!/<rss[\s>]/i.test(xml) || !/<channel[\s>]/i.test(xml)) return null;
  const parsed = parse(xml, `${provider}/${profile.username}/rss`);
  // 어떤 경로는 다른 공개 주소 이름으로 피드를 만든다. 피드가 채널 주소로 밝힌 호스트도 같은 경로로 본다.
  const hosts = new Set([new URL(provider).hostname]);
  try { if (parsed.htmlUrl) hosts.add(new URL(parsed.htmlUrl, provider).hostname); } catch { /* 채널 주소가 없으면 요청한 호스트만 쓴다. */ }
  // 다른 계정이나 보안 확인 페이지를 피드로 잘못 저장하지 않는다.
  const source = originalUrl(parsed.htmlUrl || '', provider, hosts);
  if (xProfile(source)?.url !== profile.url) return null;
  const articles: ParsedArticle[] = parsed.articles.flatMap((article) => {
    const url = originalUrl(article.url, provider, hosts);
    if (!/^https:\/\/x\.com\/[a-z\d_]{1,15}\/status\/\d+$/i.test(url)) return [];
    return [{ ...article, guid: `x:${url.split('/').at(-1)}`, url,
      thumbnailUrl: article.thumbnailUrl ? originalUrl(article.thumbnailUrl, provider, hosts) : null,
      contentHtml: article.contentHtml?.replace(/((?:href|src)=["'])([^"']+)(["'])/gi, (_all, before, value, after) => `${before}${originalUrl(value.replace(/&amp;/gi, '&'), provider, hosts).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')}${after}`)
        // 인용 글 링크처럼 글자로 적힌 미러 주소도 X 주소로 바꾼다.
        .replace(/https?:\/\/([a-z\d.-]+)(\/[^\s<>"']*)?/gi, (all, host) => hosts.has(host.toLowerCase()) ? originalUrl(all, provider, hosts).replace(/#m$/, '') : all) || null,
    }];
  });
  return { parsed, hosts, articles };
}

/**
 * 미러가 알려 준 다음 쪽(더 옛날 글 약 20개)을 받는다. `limited`는 미러가 쉬는 중이라 나중에 다시 받을 것,
 * `failed`는 이 쪽을 받지 못한 것이다. 다음 쪽이 없으면 `older`가 비어 있다.
 */
export async function fetchXOlderPage(profileUrl: string, page: XOlderPage, parse: Parse, db?: D1DatabaseLike): Promise<{ articles: ParsedArticle[]; older?: XOlderPage } | 'limited' | 'failed'> {
  const profile = xProfile(profileUrl), provider = currentProvider(page.provider);
  if (!profile || !providers.includes(provider)) return 'failed';
  if (await restingUntil(provider, db)) return 'limited';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(`${provider}/${profile.username}/rss?cursor=${encodeURIComponent(page.cursor)}`, {
      headers: { Accept: 'application/rss+xml, application/xml;q=0.9', 'User-Agent': 'FeedExRSS/1.0' },
      redirect: 'manual', credentials: 'omit', signal: controller.signal,
    });
    if (response.status === 429) { await response.body?.cancel(); await restProvider(provider, response.headers.get('Retry-After'), db); await recordMirror(db, provider, { kind: 'limited' }); return 'limited'; }
    if (!response.ok) { await response.body?.cancel(); await recordMirror(db, provider, { kind: 'failed', detail: describeResponse(response) }); return 'failed'; }
    const read = readXPage(await readFeed(response), provider, profile, parse);
    if (!read) { await recordMirror(db, provider, { kind: 'failed', detail: NOT_A_FEED }); return 'failed'; }
    await recordMirror(db, provider, { kind: 'ok' });
    const older = xOlderPage(provider, response.headers.get('Min-Id'));
    // 글이 없는 쪽이나 같은 위치를 다시 알려 주면 끝까지 받은 것이다. 빈 쪽 판단은 거르기 전의 글 수로 한다.
    return { articles: dropStaleReposts(read.articles), older: read.articles.length && older?.cursor !== page.cursor ? older : undefined };
  } catch (error) { await recordMirror(db, provider, { kind: 'failed', detail: describeError(error) }); return 'failed'; }
  finally { clearTimeout(timer); }
}

export async function fetchXFeed(input: string, parse: Parse, db?: D1DatabaseLike): Promise<ParsedFeed> {
  const profile = xProfile(input);
  if (!profile) throw new XFeedError(t('X 계정의 프로필 주소를 입력해 주세요.', "Enter an X profile URL."));
  const cached = cache.get(profile.url);
  if (cached && cached.expires > Date.now()) return cached.feed;
  const running = flights.get(profile.url); if (running) return running;
  const work = (async () => {
    const deadline = Date.now() + 10_000;
    // 한 경로에 요청이 몰리지 않게 시작 경로를 번갈아 고른다.
    const start = turn++ % providers.length;
    let limitedUntil = 0;
    let limitedProviders = 0;
    for (const provider of [...providers.slice(start), ...providers.slice(0, start)]) {
      if (Date.now() >= deadline) break;
      // 한도에 걸린 경로는 알려 준 시간까지 다시 부르지 않고, 아직 받을 수 있는 다른 경로를 쓴다.
      const until = await restingUntil(provider, db);
      if (until) {
        limitedProviders++;
        limitedUntil = limitedUntil ? Math.min(limitedUntil, until) : until;
        continue;
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.min(5000, Math.max(1, deadline - Date.now())));
      try {
        const response = await fetch(`${provider}/${profile.username}/rss`, {
          headers: { Accept: 'application/rss+xml, application/xml;q=0.9', 'User-Agent': 'FeedExRSS/1.0' },
          redirect: 'manual', credentials: 'omit', signal: controller.signal,
        });
        if (response.status === 429) {
          await response.body?.cancel();
          const resume = await restProvider(provider, response.headers.get('Retry-After'), db);
          await recordMirror(db, provider, { kind: 'limited' });
          limitedProviders++;
          limitedUntil = limitedUntil ? Math.min(limitedUntil, resume) : resume;
          continue;
        }
        // 주소 이동·서버 오류·보안 확인 페이지는 다른 미러로 넘어가되, 미러가 조용히 멈춘 것을 알 수 있게 남긴다.
        if (!response.ok) { await response.body?.cancel(); await recordMirror(db, provider, { kind: 'failed', detail: describeResponse(response) }); continue; }
        const xml = await readFeed(response);
        const read = readXPage(xml, provider, profile, parse);
        if (!read) { await recordMirror(db, provider, { kind: 'failed', detail: NOT_A_FEED }); continue; }
        await recordMirror(db, provider, { kind: 'ok' });
        const { parsed, hosts } = read;
        const feed: ParsedFeed = {
          ...parsed, xmlUrl: profile.url, htmlUrl: profile.url,
          description: t(`@${profile.username}의 공개 X 게시물`, `Public X posts from @${profile.username}`),
          // 채널 이미지는 계정의 프로필 사진이다. 목록과 X 타임라인의 얼굴로 쓴다.
          faviconUrl: profileImage(xml, provider, hosts) || 'https://abs.twimg.com/favicons/twitter.3.ico',
          ...(hasDefaultPhoto(xml, provider, hosts) ? { xNoPhoto: true } : {}),
          articles: dropStaleReposts(read.articles, Date.now()),
          xOlder: xOlderPage(provider, response.headers.get('Min-Id')),
        };
        cachedBytes -= cache.get(profile.url)?.bytes || 0;
        cache.delete(profile.url);
        const bytes = JSON.stringify(feed).length * 2;
        cache.set(profile.url, { feed, bytes, expires: Date.now() + 300_000 }); cachedBytes += bytes;
        while (cache.size > 64 || cachedBytes > 4_000_000) {
          const oldest = cache.keys().next().value!;
          cachedBytes -= cache.get(oldest)!.bytes; cache.delete(oldest);
        }
        return feed;
      } catch (error) {
        if (error instanceof XFeedError) throw error;
        await recordMirror(db, provider, { kind: 'failed', detail: describeError(error) });
      } finally { clearTimeout(timer); }
    }
    // 받을 수 있는 경로가 하나도 없었다면 가장 먼저 풀리는 시점을 알려, 다음 계정을 곧바로 실패시키지 않게 한다.
    if (limitedUntil) throw new XFeedError(
      LIMIT_MESSAGE,
      Math.max(1, Math.ceil((limitedUntil - Date.now()) / 1000)),
      limitedProviders === providers.length,
    );
    throw new XFeedError(t('X 공개 게시물을 가져오지 못했습니다. 비공개·삭제된 계정이거나 제공 경로가 일시 중단됐을 수 있습니다.', "Could not load public X posts. The account may be private or deleted, or the feed may be unavailable."));
  })().finally(() => flights.delete(profile.url));
  flights.set(profile.url, work); return work;
}
