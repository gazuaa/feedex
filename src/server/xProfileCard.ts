import { parseHTML } from 'linkedom';
import { originalUrl, providers, readFeed, restProvider, restingUntil } from './xFeed';
import type { D1DatabaseLike } from './types';

/** 공개 미러의 계정 페이지에서 읽은 프로필. 앱 안 프로필 화면(XProfilePanel) 머리에 쓴다. */
export interface XProfileCard {
  name: string;
  username: string;
  verified: boolean;
  avatar: string | null;
  banner: string | null;
  bio: string;
  location: string | null;
  website: { href: string; label: string } | null;
  joinedAt: string | null;
  stats: { posts: number | null; following: number | null; followers: number | null; likes: number | null };
}

const cache = new Map<string, { expires: number; card: XProfileCard }>();
const CACHE_MS = 30 * 60_000, CACHE_LIMIT = 300;

const number = (text: string | null | undefined) => {
  const value = Number((text || '').replace(/[^\d]/g, ''));
  return text && Number.isFinite(value) ? value : null;
};
// 가입일 title은 "4:21 AM - 8 Mar 2009" 모양이다.
const joined = (title: string | null | undefined) => {
  const date = /(\d{1,2}) ([A-Z][a-z]{2}) (\d{4})/.exec(title || '');
  if (!date) return null;
  const parsed = Date.parse(`${date[1]} ${date[2]} ${date[3]} 00:00:00 UTC`);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
};

/** 미러 계정 페이지 HTML에서 프로필 칸을 읽는다. 프로필 칸이 없으면(봇 확인 화면 등) null. */
export function parseXProfileCard(html: string, provider: string): XProfileCard | null {
  const { document } = parseHTML(html);
  const card = document.querySelector('.profile-card');
  if (!card) return null;
  const hosts = new Set([new URL(provider).hostname]);
  const image = (value: string | null | undefined, kind: 'profile_images' | 'profile_banners') => {
    if (!value) return null;
    const url = originalUrl(value, provider, hosts);
    return url.startsWith(`https://pbs.twimg.com/${kind}/`) ? url : null;
  };
  const username = (card.querySelector('.profile-card-username')?.textContent || '').trim().replace(/^@/, '');
  if (!/^[a-z\d_]{1,15}$/i.test(username)) return null;
  const site = card.querySelector('.profile-website a');
  const href = site?.getAttribute('href') || '';
  const stat = (name: string) => number(card.querySelector(`.profile-statlist .${name} .profile-stat-num`)?.textContent);
  const bio = card.querySelector('.profile-bio');
  bio?.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
  return {
    name: (card.querySelector('.profile-card-fullname')?.textContent || '').trim() || username,
    username,
    verified: Boolean(card.querySelector('.verified-icon')),
    // 화면에는 400×400 사진이면 충분하다. 없으면 원본을 쓴다.
    avatar: image(card.querySelector('.profile-card-avatar img')?.getAttribute('src') || card.querySelector('.profile-card-avatar')?.getAttribute('href'), 'profile_images'),
    banner: image(document.querySelector('.profile-banner img')?.getAttribute('src'), 'profile_banners'),
    bio: (bio?.textContent || '').replace(/[ \t]+\n/g, '\n').trim().slice(0, 1000),
    // 미러는 위치를 두 줄로 줄 때가 있다(직접 쓴 위치, "Based in …"). 직접 쓴 것을 쓴다.
    location: ([...(card.querySelector('.profile-location')?.children || [])].filter((node) => node.tagName === 'SPAN').at(-1)?.textContent || '').trim().slice(0, 100) || null,
    website: /^https?:\/\//i.test(href) ? { href, label: (site?.textContent || '').trim().slice(0, 100) || href.replace(/^https?:\/\/(?:www\.)?/i, '') } : null,
    joinedAt: joined(card.querySelector('.profile-joindate [title]')?.getAttribute('title')),
    stats: { posts: stat('posts'), following: stat('following'), followers: stat('followers'), likes: stat('likes') },
  };
}

/** 계정 프로필을 공개 미러에서 받는다. 못 받으면 null(프로필 화면은 글만 보여 준다). */
export async function fetchXProfileCard(username: string, db?: D1DatabaseLike): Promise<XProfileCard | null> {
  const key = username.toLowerCase(), now = Date.now();
  const hit = cache.get(key);
  if (hit && hit.expires > now) return hit.card;
  for (const provider of providers) {
    if (await restingUntil(provider, db)) continue;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch(`${provider}/${key}`, {
        headers: { Accept: 'text/html', 'User-Agent': 'FeedExRSS/1.0' }, redirect: 'manual', credentials: 'omit', signal: controller.signal,
      });
      if (response.status === 429) { await response.body?.cancel(); await restProvider(provider, response.headers.get('Retry-After'), db); continue; }
      if (!response.ok) { await response.body?.cancel(); continue; }
      const card = parseXProfileCard(await readFeed(response, 2_000_000), provider);
      if (!card) continue;
      if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value!);
      cache.set(key, { expires: now + CACHE_MS, card });
      return card;
    } catch {
      // 다음 미러를 본다.
    } finally { clearTimeout(timer); }
  }
  return null;
}
