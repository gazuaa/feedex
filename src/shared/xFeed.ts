export interface XAccount {
  id: string;
  username: string;
  name: string;
  protected: boolean;
  profileImageUrl: string | null;
}

const reserved = new Set(['home', 'explore', 'search', 'notifications', 'messages', 'settings', 'login', 'logout', 'signup', 'intent', 'i', 'share', 'compose', 'tos', 'privacy']);
export function xProfile(input: string): { username: string; url: string } | null {
  let value = input.trim();
  if (/^@[a-z\d_]{1,15}$/i.test(value)) value = `https://x.com/${value.slice(1)}`;
  else if (!/^[a-z][a-z\d+.-]*:/i.test(value)) value = `https://${value}`;
  try {
    const url = new URL(value);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port || !/^(?:(?:www|mobile|m)\.)?(?:x|twitter)\.com$/i.test(url.hostname)) return null;
    const username = /^\/([a-z\d_]{1,15})\/?$/i.exec(url.pathname)?.[1].toLowerCase();
    return username && !reserved.has(username) ? { username, url: `https://x.com/${username}` } : null;
  } catch { return null; }
}

export const X_CALLBACK_QUERY = 'x_callback';
export const xCallbackUrl = (origin: string) => `${new URL(origin).origin}/?${X_CALLBACK_QUERY}=1`;

// X 글 하나의 주소. X 피드의 글 링크는 모두 이 모양으로 저장한다.
export const isXStatusUrl = (url: string) => /^https:\/\/x\.com\/[a-z\d_]{1,15}\/status\/\d{1,20}$/i.test(url);

// X 글 고유 상태 번호를 뽑는다. 재게시 묶음과 위/아래 읽음 범위 판정에 함께 쓴다.
export function xStatusId(url?: string | null, guid?: string | null): string | null {
  const fromGuid = guid ? /^x:(\d{1,20})$/.exec(guid.trim())?.[1] : null;
  if (fromGuid) return fromGuid;
  if (!url) return null;
  return /^https:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/[a-z\d_]{1,15}\/status\/(\d{1,20})(?:[/?#]|$)/i.exec(url.trim())?.[1] ?? null;
}

/**
 * X 글 번호에 들어 있는 작성 시각(ISO). 번호 앞쪽 비트가 2010-11-04 기준 밀리초다.
 * 미러 RSS의 인용 글에는 날짜가 없어서 이것으로 날짜를 보여 준다. 2010년 이전 옛 번호면 null.
 */
export function xStatusTime(url?: string | null): string | null {
  const id = xStatusId(url);
  if (!id || id.length < 15) return null;
  const ms = Number(BigInt(id) >> 22n) + 1288834974657;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

// 구독 주소가 X 계정 프로필 그대로인 피드. X 계정들은 본문 보기를 함께 쓴다.
export const isXProfileFeed = (url: string | null | undefined) => Boolean(url) && xProfile(url!)?.url === url!.toLowerCase();
