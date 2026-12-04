// 기사 페이지의 대표 이미지(og:image, twitter:image 또는 <link rel="image_src">).
// 자체 이미지가 없는 피드에 쓴다.

const PATTERNS = [
  /<meta[^>]+(?:property|name)=["']og:image(?::secure_url|:url)?["'][^>]*content=["']([^"']+)["']/i,
  /<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name)=["']og:image(?::secure_url|:url)?["']/i,
  /<meta[^>]+(?:property|name)=["']twitter:image(?::src)?["'][^>]*content=["']([^"']+)["']/i,
  /<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name)=["']twitter:image(?::src)?["']/i,
  /<link[^>]+rel=["']image_src["'][^>]*href=["']([^"']+)["']/i,
];

export function extractPreviewImage(html: string, pageUrl: string): string | null {
  for (const pattern of PATTERNS) {
    const raw = html.match(pattern)?.[1]?.trim().replace(/&amp;/g, '&');
    if (!raw) continue;
    try {
      const url = new URL(raw, pageUrl);
      if (url.protocol === 'https:' || url.protocol === 'http:') return url.href;
    } catch {
      // 잘못된 주소: 다음 태그를 시도한다
    }
  }
  return null;
}

/** 링크 카드에 쓰는 페이지 정보(og:title·og:description, 도메인, 대표 그림). */
export interface LinkCard { href: string; title: string; description: string; site: string; image: string | null }

// 큰따옴표 값 안의 작은따옴표(Zakura's)에서 끊기지 않게 따옴표 종류마다 따로 읽는다.
const metaContent = (html: string, names: string[]) => {
  const tags = html.match(/<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi) || [];
  for (const name of names) {
    for (const tag of tags) {
      const attrs: Record<string, string> = {};
      for (const attr of tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) attrs[attr[1].toLowerCase()] = attr[2] ?? attr[3] ?? attr[4];
      if ((attrs.property || attrs.name || '').toLowerCase() === name && attrs.content?.trim()) return attrs.content.trim();
    }
  }
  return '';
};
const decodeEntities = (text: string) => text.replace(/&(#x[\da-f]+|#\d+|amp|quot|apos|lt|gt|nbsp);/gi, (all, key: string) => {
  const named: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' };
  if (key[0] !== '#') return named[key.toLowerCase()] ?? all;
  const code = key[1].toLowerCase() === 'x' ? parseInt(key.slice(2), 16) : Number(key.slice(1));
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
}).replace(/\s+/g, ' ').trim();

/** 페이지 앞부분(<head>까지)을 읽는다. 닿지 못했거나 보안 확인 화면이면 undefined, 없는 페이지면 null. */
async function readHead(pageUrl: string, timeout = 6000): Promise<{ html: string; url: string } | null | undefined> {
  try {
    const res = await fetch(pageUrl, {
      redirect: 'follow',
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; FeedExReader/1.0)' },
      signal: AbortSignal.timeout(timeout),
    });
    if (!res.ok) {
      await res.body?.cancel();
      return res.status === 404 || res.status === 410 ? null : undefined;
    }
    if (res.headers.get('x-vercel-mitigated') === 'challenge' || res.headers.get('cf-mitigated') === 'challenge') { await res.body?.cancel(); return undefined; }
    // 태그는 <head>에 있으므로 페이지 앞부분만 보면 된다.
    const reader = res.body?.getReader(); if (!reader) return null;
    const decoder = new TextDecoder(); let html = '', bytes = 0;
    try {
      while (bytes < 300_000) {
        const chunk = await reader.read(); if (chunk.done) break;
        const part = chunk.value.subarray(0, 300_000 - bytes); bytes += part.byteLength;
        html += decoder.decode(part, { stream: true });
        if (/<\/head\s*>/i.test(html)) break;
      }
      html += decoder.decode();
    } finally { await reader.cancel().catch(() => {}); }
    if (/<title[^>]*>\s*(?:Vercel Security Checkpoint|Just a moment|Access Denied|Verify you are human)/i.test(html)) return undefined;
    return { html, url: res.url || pageUrl };
  } catch {
    return undefined;
  }
}

/**
 * 페이지에서 직접 이미지를 찾는다. 페이지가 답했지만 이미지가 없거나(또는 사라졌으면)
 * null을, 닿지 못했으면 undefined를 돌려줘서 호출하는 쪽이 확정 답만 기억하게 한다.
 */
export async function fetchPreviewImage(pageUrl: string): Promise<string | null | undefined> {
  const head = await readHead(pageUrl);
  return head ? extractPreviewImage(head.html, head.url) : head;
}

/** 링크 카드 정보. 제목이 없거나 닿지 못하면 null. */
export async function fetchLinkCard(pageUrl: string, timeout = 5000): Promise<LinkCard | null> {
  const head = await readHead(pageUrl, timeout);
  if (!head) return null;
  const title = decodeEntities(metaContent(head.html, ['og:title', 'twitter:title']) || head.html.match(/<title[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1] || '');
  if (!title) return null;
  const image = extractPreviewImage(head.html, head.url);
  return {
    href: pageUrl, title: title.slice(0, 300),
    description: decodeEntities(metaContent(head.html, ['og:description', 'twitter:description', 'description'])).slice(0, 500),
    // X 카드처럼 사이트 이름 대신 도메인을 보여 준다.
    site: new URL(head.url).hostname.replace(/^www\./, ''),
    image: image && /^https:\/\//i.test(image) ? image : null,
  };
}
