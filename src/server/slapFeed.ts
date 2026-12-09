import { t } from '../shared/i18n';
import {
  SLAP_ORIGIN,
  parseSlapChannelFeed,
  slapChannelFeedUrl,
  slapChannelHtmlUrl,
  slapMessageUrl,
  slapWebsiteTitle,
  type SlapChannelFeedData,
  type SlapMessageInfo,
} from '../shared/slapFeed';
import { sanitizeContentHtml, type ParsedArticle, type ParsedFeed } from './rssParser';
import { signSlapAsset } from './pageAssets';
import type { Env } from './types';

export class SlapFeedError extends Error {
  constructor(message: string, readonly status = 502) {
    super(message);
    this.name = 'SlapFeedError';
  }
}

const escapeHtml = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const decodeEntities = (value: string) =>
  value.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');

function safeHttpUrl(raw: string): string | null {
  try {
    const parsed = new URL(decodeEntities(raw).trim());
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

/** Slack·Slap 마크업을 목록 제목·요약용 평문으로 바꾼다. */
export function slapPlainText(body: string, max = 200): string {
  const text = String(body ?? '')
    .replace(/<(https?:\/\/[^>|]+)\|([^>]+)>/g, '$2')
    .replace(/<(https?:\/\/[^>]+)>/g, '$1')
    .replace(/<@[A-Z0-9]+(?:\|([^>]+))?>/g, (_, name) => (name ? `@${name}` : '@멤버'))
    .replace(/<#[A-Z0-9]+\|([^>]+)>/g, '#$1')
    .replace(/[*_~`]/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function formatInlineMarkup(line: string): string {
  const pattern = /(`[^`\n]+`|<https?:\/\/[^>]+>|https?:\/\/[^\s<>]+|<@[A-Z0-9]+(?:\|[^>]+)?>|<#[A-Z0-9]+\|[^>]+>|\*[^*\n]+\*|\b_[^_\n]+_\b|~[^~\n]+~)/g;
  return line
    .split(pattern)
    .filter((piece) => piece !== '')
    .map((piece) => {
      if (/^`[^`\n]+`$/.test(piece)) {
        return `<code>${escapeHtml(decodeEntities(piece.slice(1, -1)))}</code>`;
      }
      if (/^<@[A-Z0-9]+(?:\|([^>]+))?>$/.test(piece)) {
        const name = /^<@[A-Z0-9]+(?:\|([^>]+))?>$/.exec(piece)?.[1];
        return `<strong>${escapeHtml(name ? `@${name}` : '@멤버')}</strong>`;
      }
      if (/^<#[A-Z0-9]+\|([^>]+)>$/.test(piece)) {
        const ch = /^<#[A-Z0-9]+\|([^>]+)>$/.exec(piece)?.[1] || '';
        return `<strong>#${escapeHtml(ch)}</strong>`;
      }
      if (/^<?https?:\/\//.test(piece)) {
        const stripped = piece.replace(/^<|>$/g, '');
        const pipe = stripped.indexOf('|');
        const rawUrl = pipe < 0 ? stripped : stripped.slice(0, pipe);
        const rawLabel = pipe < 0 ? stripped : stripped.slice(pipe + 1);
        const href = safeHttpUrl(rawUrl);
        const label = decodeEntities(rawLabel || rawUrl);
        return href ? `<a href="${escapeHtml(href)}">${escapeHtml(label)}</a>` : escapeHtml(label);
      }
      if (/^\*[^*\n]+\*$/.test(piece)) {
        return `<strong>${formatInlineMarkup(piece.slice(1, -1))}</strong>`;
      }
      if (/^_[^_\n]+_$/.test(piece)) {
        return `<em>${formatInlineMarkup(piece.slice(1, -1))}</em>`;
      }
      if (/^~[^~\n]+~$/.test(piece)) {
        return `<del>${formatInlineMarkup(piece.slice(1, -1))}</del>`;
      }
      return escapeHtml(decodeEntities(piece));
    })
    .join('');
}

/** Slap 메시지 본문(코드블록·인용·목록·링크·강조)을 리더 HTML로 변환한다. */
export function slapRichTextToHtml(body: string): string {
  const source = String(body ?? '');
  if (!source.trim()) return '';
  const blocks: string[] = [];
  const codeSegments = source.split(/(```[\s\S]*?```)/g);

  for (const segment of codeSegments) {
    if (!segment) continue;
    if (/^```[\s\S]*```$/.test(segment)) {
      const code = segment.slice(3, -3).replace(/^\n/, '');
      blocks.push(`<pre><code>${escapeHtml(decodeEntities(code))}</code></pre>`);
      continue;
    }

    const lines = segment.split(/\r?\n/);
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) {
        i++;
        continue;
      }
      if (/^---+\s*$/.test(line)) {
        blocks.push('<hr>');
        i++;
        continue;
      }
      if (/^\s*>\s?/.test(line)) {
        const quoteLines: string[] = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
          quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
          i++;
        }
        blocks.push(`<blockquote><p>${quoteLines.map(formatInlineMarkup).join('<br>')}</p></blockquote>`);
        continue;
      }
      if (/^\s*\d+\.\s+/.test(line)) {
        const items: string[] = [];
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          items.push(`<li>${formatInlineMarkup(lines[i].replace(/^\s*\d+\.\s+/, ''))}</li>`);
          i++;
        }
        blocks.push(`<ol>${items.join('')}</ol>`);
        continue;
      }
      if (/^\s*[•*-]\s+/.test(line)) {
        const items: string[] = [];
        while (i < lines.length && /^\s*[•*-]\s+/.test(lines[i])) {
          items.push(`<li>${formatInlineMarkup(lines[i].replace(/^\s*[•*-]\s+/, ''))}</li>`);
          i++;
        }
        blocks.push(`<ul>${items.join('')}</ul>`);
        continue;
      }
      const paraLines: string[] = [];
      while (
        i < lines.length
        && lines[i].trim()
        && !/^---+\s*$/.test(lines[i])
        && !/^\s*>\s?/.test(lines[i])
        && !/^\s*\d+\.\s+/.test(lines[i])
        && !/^\s*[•*-]\s+/.test(lines[i])
      ) {
        paraLines.push(lines[i]);
        i++;
      }
      if (paraLines.length) {
        blocks.push(`<p>${paraLines.map(formatInlineMarkup).join('<br>')}</p>`);
      }
    }
  }
  return blocks.join('\n');
}

function messagePublishedIso(ts: string): string {
  const sec = Number(ts);
  if (Number.isFinite(sec) && sec > 0) {
    return new Date(Math.floor(sec * 1000)).toISOString();
  }
  return new Date().toISOString();
}

function previewTitle(preview: SlapMessageInfo['previews'][number]): string {
  return slapWebsiteTitle(preview.url) || preview.title?.trim() || '';
}

/** 목록 제목·요약의 생 주소를 미리보기 제목이나 사이트 이름으로 줄인다. */
function readableLinks(text: string, previews: SlapMessageInfo['previews']): string {
  const titles = new Map<string, string>();
  for (const preview of previews) {
    const href = safeHttpUrl(preview.url);
    const title = previewTitle(preview);
    if (href && title) titles.set(href.replace(/\/$/, ''), title);
  }
  return text.replace(/https?:\/\/[^\s<>]+/g, (raw) => {
    const href = safeHttpUrl(raw.replace(/[),.!?]+$/, ''));
    if (!href) return raw;
    const title = titles.get(href.replace(/\/$/, ''));
    if (title) return title;
    try {
      return new URL(href).hostname.replace(/^www\./, '');
    } catch {
      return raw;
    }
  });
}

function messageTitle(msg: SlapMessageInfo): string {
  const trimmed = (msg.body || '').trim();
  const isBareUrl = /^<?https?:\/\/[^\s<>]+>?$/i.test(trimmed);
  const firstPreviewTitle = msg.previews[0] ? previewTitle(msg.previews[0]) : '';
  let headline = '';
  if (isBareUrl && firstPreviewTitle) {
    headline = firstPreviewTitle;
  } else {
    headline = trimmed
      .split(/\r?\n/)
      .map((line) => readableLinks(slapPlainText(line, 400), msg.previews).trim())
      .find(Boolean) || '';
  }
  if (!headline) {
    headline = firstPreviewTitle || msg.files[0]?.name || t('Slap 메시지', 'Slap message');
  }
  const prefixed = msg.threadTs ? `↳ ${headline}` : headline;
  return prefixed.length > 120 ? `${prefixed.slice(0, 119)}…` : prefixed;
}

function messageSummary(msg: SlapMessageInfo): string | null {
  // 주소를 줄인 뒤에 길이를 자르도록 넉넉히 받는다.
  const parts = [
    readableLinks(slapPlainText(msg.body, 400), msg.previews),
    msg.previews[0]?.description ? slapPlainText(msg.previews[0].description, 120) : '',
  ].filter(Boolean);
  const combined = parts.join(' — ');
  if (!combined) return null;
  return combined.length > 260 ? `${combined.slice(0, 259)}…` : combined;
}

function stripDuplicatePreviewUrls(body: string, previewUrls: ReadonlySet<string>): string {
  if (!body || previewUrls.size === 0) return body;
  return body
    .split(/\r?\n/)
    .filter((line) => {
      const trimmed = line.trim();
      const match = /^<?(https?:\/\/[^>\s|]+)(?:\|([^>]*))?>?$/i.exec(trimmed);
      if (!match) return true;
      const label = match[2]?.trim();
      if (label && label !== match[1]) return true;
      const normalized = safeHttpUrl(match[1]);
      return !(normalized && previewUrls.has(normalized));
    })
    .join('\n');
}

/** Slap 채널 응답을 feedex `ParsedFeed`로 변환한다. */
export function slapChannelToParsedFeed(
  data: SlapChannelFeedData,
  env: Pick<Env, 'X_SETTINGS_SECRET'>,
  origin = 'https://feedex.jyk.workers.dev',
): ParsedFeed {
  const { team, channel, messages } = data;
  const xmlUrl = slapChannelFeedUrl(team.id, channel.id);
  const htmlUrl = slapChannelHtmlUrl(team.id, channel.id);
  const title = channel.kind === 'dm' ? `DM · ${channel.name}` : `#${channel.name}`;
  const description = channel.topic || `${team.name} · Slap`;

  const articles: ParsedArticle[] = messages.map((msg) => {
    const publishedAt = messagePublishedIso(msg.ts);
    const parts: string[] = [];

    if (msg.threadTs) {
      const parentWho = msg.parentName ? `<strong>${escapeHtml(msg.parentName)}</strong>: ` : '';
      const parentSummary = msg.parentBody
        ? escapeHtml(slapPlainText(msg.parentBody, 160))
        : msg.parentBody === ''
          ? escapeHtml(t('삭제된 메시지', 'Deleted message'))
          : escapeHtml(t('원본 스레드 메시지', 'Original thread message'));
      parts.push(`<div class="feedex-slap-thread"><p>${parentWho}${parentSummary}</p></div>`);
    }

    const previewUrls = new Set(
      msg.previews
        .map((preview) => safeHttpUrl(preview.url))
        .filter((href): href is string => Boolean(href)),
    );
    const bodyHtml = slapRichTextToHtml(stripDuplicatePreviewUrls(msg.body, previewUrls));
    if (bodyHtml) parts.push(bodyHtml);

    let firstImageThumb: string | null = null;
    const otherFiles: typeof msg.files = [];

    for (const file of msg.files) {
      if (file.isImage) {
        const assetUrl = signSlapAsset(env, origin, {
          teamId: team.id,
          channelId: channel.id,
          messageId: msg.id,
          fileId: file.id,
        });
        if (assetUrl) {
          if (!firstImageThumb) firstImageThumb = assetUrl;
          parts.push(`<figure><img src="${escapeHtml(assetUrl)}" alt="${escapeHtml(file.name)}" loading="lazy" /></figure>`);
        } else {
          otherFiles.push(file);
        }
      } else {
        otherFiles.push(file);
      }
    }

    if (otherFiles.length > 0) {
      // feedex는 파일을 직접 받지 않으므로, 누르면 그 메시지를 Slap에서 열어 파일을 받게 한다.
      const messageUrl = slapMessageUrl(team.id, channel.id, msg.id);
      parts.push(`<ul class="feedex-slap-files">${otherFiles.map((file) => `<li><a href="${escapeHtml(messageUrl)}" title="${escapeHtml(t('Slap에서 파일 열기', 'Open the file in Slap'))}">📎 ${escapeHtml(file.name)}</a></li>`).join('')}</ul>`);
    }

    let firstPreviewThumb: string | null = null;
    for (const preview of msg.previews) {
      const href = safeHttpUrl(preview.url);
      if (!href) continue;
      const previewImg = preview.image && /^https:\/\//i.test(preview.image) ? safeHttpUrl(preview.image) : null;
      if (previewImg && !firstPreviewThumb) firstPreviewThumb = previewImg;
      const site = preview.site && !slapWebsiteTitle(href) ? `<div class="feedex-slap-preview-site">${escapeHtml(preview.site)}</div>` : '';
      const heading = escapeHtml(previewTitle(preview) || href);
      const desc = preview.description ? `<p class="feedex-slap-preview-desc">${escapeHtml(preview.description)}</p>` : '';
      const imgTag = previewImg ? `<div class="feedex-slap-preview-media"><img src="${escapeHtml(previewImg)}" alt="" loading="lazy" /></div>` : '';
      parts.push(`<div class="feedex-slap-preview">${imgTag}<div class="feedex-slap-preview-body">${site}<a class="feedex-slap-preview-title" href="${escapeHtml(href)}">${heading}</a>${desc}</div></div>`);
    }

    if (msg.replies > 0 && !msg.threadTs) {
      parts.push(`<p class="feedex-slap-replies"><small>${escapeHtml(t(`스레드 답글 ${msg.replies}개`, `${msg.replies} thread replies`))}</small></p>`);
    }

    const rawHtml = parts.join('\n') || `<p>${escapeHtml(messageTitle(msg))}</p>`;
    const contentHtml = sanitizeContentHtml(rawHtml, htmlUrl) || null;

    return {
      guid: `slap:${msg.id}`,
      title: messageTitle(msg),
      url: slapMessageUrl(team.id, channel.id, msg.id),
      author: msg.name || null,
      authorEmail: msg.authorEmail ? msg.authorEmail.trim().toLowerCase() : null,
      summary: messageSummary(msg),
      contentHtml,
      thumbnailUrl: firstImageThumb || firstPreviewThumb || null,
      publishedAt,
      originalPublishedAt: publishedAt,
      dateSource: 'original',
    };
  });

  return {
    xmlUrl,
    htmlUrl,
    title,
    description,
    faviconUrl: `${SLAP_ORIGIN}/favicon.svg`,
    articles,
  };
}

/** 서비스 바인딩을 통해 Slap 채널 메시지를 읽어 `ParsedFeed`로 반환한다. */
export async function fetchSlapChannelFeed(
  env: Pick<Env, 'SLAP' | 'X_SETTINGS_SECRET'>,
  xmlUrl: string,
  email: string,
  origin = 'https://feedex.jyk.workers.dev',
): Promise<ParsedFeed> {
  const target = parseSlapChannelFeed(xmlUrl);
  if (!target) {
    throw new SlapFeedError(t('올바른 Slap 채널 피드 주소가 아닙니다.', 'Not a valid Slap channel feed URL.'), 400);
  }
  if (!env.SLAP?.readChannel) {
    throw new SlapFeedError(t('Slap 서비스가 연결되어 있지 않습니다.', 'Slap service binding is unavailable.'), 503);
  }
  const data = await env.SLAP.readChannel(email, target.teamId, target.channelId, { limit: 50 });
  if (!data) {
    throw new SlapFeedError(t('Slap 채널을 찾을 수 없거나 접근 권한이 없습니다.', 'Slap channel not found or you do not have access.'), 403);
  }
  return slapChannelToParsedFeed(data, env, origin);
}
