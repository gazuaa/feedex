import type { D1DatabaseLike } from './types';
import { fetchAndParseFeed } from './rssParser';
import { XFeedError } from './xFeed';

// X 계정의 프로필 사진 주소. 이미 받아 둔 X 피드에서 먼저 찾고, 없으면 그 계정의 공개 미러 RSS를 한 번 받아
// 채널 그림에서 찾는다. 미러는 요청 한도가 빡빡하므로 한 번에 몇 계정만 받고, 찾은 결과는 일주일 남긴다.
const HANDLE = /^[a-z\d_]{1,15}$/i;
const PROFILE_IMAGE = /^https:\/\/pbs\.twimg\.com\/profile_images\//;
/** 한 요청에서 미러로 새로 받는 계정 수. 나머지는 기기가 나중에 다시 묻는다. */
const MIRROR_LOOKUPS = 4;
/** "사진 없음"을 남기는 시간. 미러가 잠깐 사진 없는 피드를 줘도 오래 가리지 않게 짧게 둔다. */
const KEEP_NONE_SECONDS = 3 * 3600;
const cacheKey = (handle: string) => `https://sfeed.internal/x-avatar/${handle}`;
const edgeCache = () => (globalThis as unknown as { caches?: { default?: Cache } }).caches?.default;

/**
 * 찾은 계정은 사진 주소나 null(사진 없음)을 돌려준다. 이번에 찾지 못한 계정은 빠진다.
 * `more`는 한 번에 받는 수를 넘겨 남겨 둔 계정이 있다는 뜻이다. 미러가 한도에 걸려 멈췄으면 false다.
 */
export async function resolveXAvatars(db: D1DatabaseLike, input: unknown, refreshInput?: unknown): Promise<{ avatars: Record<string, string | null>; more: boolean }> {
  const clean = (list: unknown) => [...new Set((Array.isArray(list) ? list : []).filter((value): value is string => typeof value === 'string' && HANDLE.test(value)).map((value) => value.toLowerCase()))];
  const handles = clean(input).slice(0, 20);
  // 기기가 받은 주소의 그림을 못 받은 계정(사진을 바꿔 예전 주소가 404). 캐시와 피드 표를 건너뛰고 미러에서 새로 받는다.
  const refresh = new Set(clean(refreshInput).filter((handle) => handles.includes(handle)));
  const found: Record<string, string | null> = {};
  if (!handles.length) return { avatars: found, more: false };
  const cache = edgeCache();
  for (const handle of handles.filter((item) => !refresh.has(item))) {
    const hit = await cache?.match(cacheKey(handle)).catch(() => undefined);
    if (!hit) continue;
    const row = (await hit.json().catch(() => null)) as { url?: string | null; at?: number } | null;
    // 예전에는 "사진 없음"을 하루 남겼고 시각도 적지 않았다. 시각이 없거나 지난 "사진 없음"은 다시 찾는다.
    if (row?.url) found[handle] = row.url;
    else if (row?.at && Date.now() - row.at < KEEP_NONE_SECONDS * 1000) found[handle] = null;
  }
  const cached = new Set(Object.keys(found));
  const missing = handles.filter((handle) => !(handle in found) && !refresh.has(handle));
  if (missing.length) {
    const rows = await db.prepare(`SELECT xml_url,favicon_url FROM feeds WHERE xml_url IN (${missing.map(() => '?').join(',')})`).bind(...missing.map((handle) => `https://x.com/${handle}`)).all<{ xml_url: string; favicon_url: string | null }>();
    for (const row of rows.results || []) if (row.favicon_url && PROFILE_IMAGE.test(row.favicon_url)) found[row.xml_url.slice('https://x.com/'.length)] = row.favicon_url;
  }
  let lookups = 0, more = false;
  // 사진을 못 받은 계정을 먼저 받는다.
  for (const handle of handles.filter((item) => !(item in found)).sort((a, b) => Number(refresh.has(b)) - Number(refresh.has(a)))) {
    if (lookups++ >= MIRROR_LOOKUPS) { more = true; break; }
    try {
      const feed = await fetchAndParseFeed(`https://x.com/${handle}`, db);
      // "사진 없음"은 미러가 X 기본 얼굴을 줬을 때만 답한다. 사진 항목이 비었거나 이상하면 미러가 잠깐 잘못 준 것일 수 있어
      // 못 찾은 것으로 두고 기기가 10분 뒤 다시 묻게 한다.
      if (feed.faviconUrl && PROFILE_IMAGE.test(feed.faviconUrl)) found[handle] = feed.faviconUrl;
      else if (feed.xNoPhoto) found[handle] = null;
      // 구독한 계정이면 목록 얼굴로 쓰는 피드 아이콘도 새 사진으로 바꿔 둔다.
      if (refresh.has(handle) && found[handle]) await db.prepare('UPDATE feeds SET favicon_url=? WHERE xml_url=?').bind(found[handle], `https://x.com/${handle}`).run().catch(() => {});
    } catch (error) {
      // 미러가 한도에 걸렸으면 이번에는 그만 묻는다. 그 밖에 받지 못한 계정도 기억하지 않고 나중에 다시 묻는다.
      if (error instanceof XFeedError && error.retryAfter) break;
    }
  }
  // 캐시에서 꺼낸 것은 다시 넣지 않는다. 다시 넣으면 기한이 계속 늘어 예전 사진 주소가 영영 남는다.
  if (cache) await Promise.all(Object.entries(found).filter(([handle]) => !cached.has(handle)).map(([handle, url]) => cache.put(cacheKey(handle), new Response(JSON.stringify({ url, at: Date.now() }), { headers: { 'Content-Type': 'application/json', 'Cache-Control': `max-age=${url ? 7 * 86400 : KEEP_NONE_SECONDS}` } })).catch(() => {})));
  return { avatars: found, more };
}
