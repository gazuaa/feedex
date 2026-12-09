import type { FolderItem, SubscriptionItem } from '../client/api';

export const SLAP_ORIGIN = 'https://slap.jyk.workers.dev';
export const SLAP_FEED_PREFIX = `${SLAP_ORIGIN}/feed/`;

export interface SlapChannelInfo {
  id: string;
  teamId: string;
  teamName: string;
  name: string;
  kind: 'public' | 'private' | 'dm' | string;
  topic: string;
  archived: boolean;
  messageCount: number;
  lastTs: string | null;
}

export interface SlapWorkspaceInfo {
  id: string;
  name: string;
  role: string;
  channels: SlapChannelInfo[];
}

export interface SlapAttachmentInfo {
  id: string;
  name: string;
  mime: string;
  size: number;
  isImage: boolean;
}

export interface SlapPreviewInfo {
  url: string;
  title: string;
  description: string;
  site: string;
  image: string | null;
}

export interface SlapMessageInfo {
  id: string;
  channelId: string;
  userId: string;
  authorEmail?: string | null;
  name: string;
  body: string;
  ts: string;
  threadTs: string | null;
  parentName: string | null;
  parentBody: string | null;
  replies: number;
  files: SlapAttachmentInfo[];
  previews: SlapPreviewInfo[];
}

export interface SlapChannelFeedData {
  team: { id: string; name: string };
  channel: { id: string; name: string; kind: string; topic: string; archived: boolean };
  messages: SlapMessageInfo[];
}

/** feedex가 Slap 채널 구독을 식별하는 피드 주소. */
export function slapChannelFeedUrl(teamId: string, channelId: string): string {
  return `${SLAP_FEED_PREFIX}${encodeURIComponent(teamId)}/${encodeURIComponent(channelId)}`;
}

/** 사용자가 브라우저·Slap 앱에서 바로 열어 볼 수 있는 채널 주소. */
export function slapChannelHtmlUrl(teamId: string, channelId: string): string {
  return `${SLAP_ORIGIN}/?team=${encodeURIComponent(teamId)}&open=${encodeURIComponent(channelId)}`;
}

/** Slap 채널 안 특정 메시지를 가리키는 글 주소. */
export function slapMessageUrl(teamId: string, channelId: string, messageId: string): string {
  return `${slapChannelHtmlUrl(teamId, channelId)}#msg-${encodeURIComponent(messageId)}`;
}

/** Slap 채널 피드 주소(`https://slap.jyk.workers.dev/feed/<teamId>/<channelId>`)에서 팀·채널 ID를 뽑는다. */
export function parseSlapChannelFeed(url?: string | null): { teamId: string; channelId: string } | null {
  if (!url || !url.startsWith(SLAP_FEED_PREFIX)) return null;
  try {
    const parsed = new URL(url);
    if (parsed.origin !== SLAP_ORIGIN) return null;
    const match = /^\/feed\/([^/]+)\/([^/]+)$/.exec(parsed.pathname);
    if (!match) return null;
    const teamId = decodeURIComponent(match[1]).trim();
    const channelId = decodeURIComponent(match[2]).trim();
    return teamId && channelId ? { teamId, channelId } : null;
  } catch {
    return null;
  }
}

export const isSlapChannelFeed = (url?: string | null): boolean => Boolean(parseSlapChannelFeed(url));

/** 일반 웹사이트의 링크 제목에는 페이지 문구 대신 사이트 주소를 쓴다. */
export function slapWebsiteTitle(url: string, confirmedWebsite = false): string | null {
  try {
    const target = new URL(url);
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) return null;
    const host = target.hostname.replace(/^www\./, '');
    // 지갑 조회 사이트는 기사 본문 판별이 끝나기 전에도 사이트 제목으로 표시한다.
    return confirmedWebsite || host === 'hiddenfunds.xyz' ? host : null;
  } catch {
    return null;
  }
}

/** 글의 원문 주소가 Slap 채널 메시지인지 확인한다. 외부 웹 스크래핑을 건너뛸 때 쓴다. */
export function isSlapMessageUrl(url?: string | null): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.origin === SLAP_ORIGIN && Boolean(parsed.searchParams.get('team')) && Boolean(parsed.searchParams.get('open'));
  } catch {
    return false;
  }
}

/** Slap 메시지 본문 HTML에 공유된 외부 링크(미리보기 카드 링크 우선, 없으면 본문 첫 외부 링크)를 꺼낸다. */
export function slapSharedUrl(contentHtml?: string | null): string | null {
  if (!contentHtml) return null;
  const decode = (raw: string) => raw.replace(/&amp;/gi, '&').replace(/&#38;/g, '&').trim();
  const valid = (raw: string): string | null => {
    try {
      const parsed = new URL(decode(raw));
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
      if (parsed.username || parsed.password) return null;
      if (parsed.origin === SLAP_ORIGIN) return null;
      if (parsed.pathname.startsWith('/slap-asset/')) return null;
      return parsed.href;
    } catch {
      return null;
    }
  };
  const firstExternalHref = (slice: string): string | null => {
    const regex = /\bhref="(https?:\/\/[^"]+)"/gi;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(slice)) !== null) {
      const url = valid(match[1]);
      if (url) return url;
    }
    return null;
  };
  // 중첩 div 구조와 기존 blockquote 모두 지원하도록 미리보기 블록 시작 위치부터 먼저 찾는다.
  const previewStart = /<(?:div|blockquote)\b[^>]*class="[^"]*\bfeedex-slap-preview\b[^"]*"[^>]*>/i.exec(contentHtml);
  if (previewStart) {
    const fromPreview = firstExternalHref(contentHtml.slice(previewStart.index));
    if (fromPreview) return fromPreview;
  }
  return firstExternalHref(contentHtml);
}

/** 안의 피드가 모두 Slap 채널인 폴더 ID 집합. 사이드바와 보관함에서 일반 폴더와 분리해 보여 준다. */
export function slapFolderIds(
  folders: readonly Pick<FolderItem, 'id'>[],
  subscriptions: readonly Pick<SubscriptionItem, 'folder_id' | 'xml_url'>[],
): Set<string> {
  return new Set(
    folders
      .filter((folder) => {
        const feeds = subscriptions.filter((sub) => sub.folder_id === folder.id);
        return feeds.length > 0 && feeds.every((sub) => isSlapChannelFeed(sub.xml_url));
      })
      .map((folder) => folder.id),
  );
}
