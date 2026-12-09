import { SLAP_ORIGIN, slapWebsiteTitle } from '../shared/slapFeed';
import { t } from '../shared/i18n';

function normalizeHref(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.href;
  } catch {
    return null;
  }
}

function isBareAnchor(anchor: Element): boolean {
  const href = normalizeHref(anchor.getAttribute('href'));
  const text = normalizeHref((anchor.textContent || '').trim());
  if (!href || !text) return false;
  return href === text || href.replace(/\/$/, '') === text.replace(/\/$/, '');
}

/**
 * 구/신 Slap 메시지 HTML을 읽기 쉬운 카드·스레드 레이아웃으로 정리한다.
 * - 예전 `<blockquote>` 인용·미리보기 카드를 새 카드 DOM으로 바꾼다.
 * - 카드에 이미 뜬 생 URL 줄이 본문에 중복되어 있으면 지운다.
 * - 외부 링크가 있는 카드에 클릭용 `data-slap-card-url`과 전환 안내를 붙인다.
 *   `inlineUrl` 카드는 원문 본문이 메시지 아래에 붙어 있으므로 아래로 내려가라고 안내한다.
 *   `inlineText`는 아래에 붙인 X 원글 본문이다. 받았으면 그 카드와, 원글을 옮겨 적은 메시지 글을 지운다.
 */
export function upgradeSlapMarkup(root: HTMLElement, inlineUrl?: string | null, inlineText?: string, websiteUrl?: string | null): void {
  const doc = root.ownerDocument;
  const confirmedWebsite = normalizeHref(websiteUrl);

  // 1) 첫 요소가 링크 카드가 아닌 일반 blockquote면 스레드 원글 배너로 바꾼다.
  const first = root.firstElementChild;
  if (first && first.tagName === 'BLOCKQUOTE' && !first.classList.contains('feedex-slap-preview')) {
    const thread = doc.createElement('div');
    thread.className = 'feedex-slap-thread';
    while (first.firstChild) thread.appendChild(first.firstChild);
    first.replaceWith(thread);
  }

  const cardUrls = new Set<string>();

  // 2) 링크 미리보기 카드(구 blockquote 포함)를 가로형 카드 구조로 맞춘다.
  for (const card of Array.from(root.querySelectorAll('.feedex-slap-preview'))) {
    const link = card.querySelector('a[href]') as HTMLAnchorElement | null;
    const href = normalizeHref(link?.getAttribute('href'));
    const isExternal = Boolean(href && !href.startsWith(SLAP_ORIGIN));
    if (href) cardUrls.add(href);

    if (card.tagName === 'BLOCKQUOTE') {
      const upgraded = doc.createElement('div');
      upgraded.className = 'feedex-slap-preview';

      const img = card.querySelector('img');
      if (img) {
        const media = doc.createElement('div');
        media.className = 'feedex-slap-preview-media';
        img.removeAttribute('width');
        img.removeAttribute('height');
        media.appendChild(img);
        upgraded.appendChild(media);
      }

      const body = doc.createElement('div');
      body.className = 'feedex-slap-preview-body';

      const small = card.querySelector('small');
      if (small?.textContent?.trim()) {
        const site = doc.createElement('div');
        site.className = 'feedex-slap-preview-site';
        site.textContent = small.textContent.trim();
        body.appendChild(site);
      }

      if (link) {
        link.className = 'feedex-slap-preview-title';
        const titleText = link.textContent?.trim() || href || '';
        link.textContent = titleText;
        body.appendChild(link);
      }

      // small·a 이외의 설명 텍스트(span 등)를 찾아 카드 설명으로 옮긴다.
      const descSource = Array.from(card.querySelectorAll('span'))
        .map((el) => el.textContent?.trim() || '')
        .find((text) => text && text !== link?.textContent?.trim());
      if (descSource) {
        const desc = doc.createElement('p');
        desc.className = 'feedex-slap-preview-desc';
        desc.textContent = descSource;
        body.appendChild(desc);
      }

      upgraded.appendChild(body);
      card.replaceWith(upgraded);
      annotatePreviewCard(doc, upgraded, isExternal ? href : null, inlineUrl, confirmedWebsite);
    } else {
      annotatePreviewCard(doc, card as HTMLElement, isExternal ? href : null, inlineUrl, confirmedWebsite);
    }
  }

  // 3) 카드에 이미 들어 있는 주소와 같은 본문 생 URL을 지워 중복을 막는다.
  if (cardUrls.size > 0) {
    for (const anchor of Array.from(root.querySelectorAll('a[href]'))) {
      if (anchor.closest('.feedex-slap-preview, .feedex-slap-thread')) continue;
      const href = normalizeHref(anchor.getAttribute('href'));
      if (!href || !cardUrls.has(href) || !isBareAnchor(anchor)) continue;

      const parentP = anchor.closest('p');
      // 바로 앞 형제가 <br>이나 공백 텍스트 노드면 함께 정리한다.
      let prev = anchor.previousSibling;
      if (prev && prev.nodeType === 3 && !(prev.textContent || '').trim()) {
        const beforeSpace = prev.previousSibling;
        prev.remove();
        prev = beforeSpace;
      }
      if (prev && prev.nodeName === 'BR') {
        prev.remove();
      }
      anchor.remove();
      if (parentP && !(parentP.textContent || '').trim() && !parentP.querySelector('img, video, iframe')) {
        parentP.remove();
      }
    }
  }

  // 4) 메시지 본문에 이미 쓴 글을 카드 설명이 되풀이하면(X 글을 붙여 넣은 경우 등) 카드 설명을 지운다.
  const bodyText = Array.from(root.children)
    .filter((el) => !el.matches('.feedex-slap-preview, .feedex-slap-thread, .feedex-slap-files, .feedex-slap-replies'))
    .map((el) => comparable(el.textContent))
    .join(' ');
  if (bodyText) {
    for (const desc of Array.from(root.querySelectorAll('.feedex-slap-preview-desc'))) {
      const head = comparable(desc.textContent).replace(/…$/, '').slice(0, 80);
      if (head.length >= 20 && bodyText.includes(head)) desc.remove();
    }
  }

  // 4-1) 메시지가 링크 제목만 옮겨 적은 것이면(기사 공유 등) 카드 제목과 겹치므로 메시지 글을 지운다.
  const titles = Array.from(root.querySelectorAll('.feedex-slap-preview-title')).map((el) => comparable(el.textContent));
  const plainBlocks = Array.from(root.children).filter((el) => !el.matches('.feedex-slap-preview, .feedex-slap-thread, .feedex-slap-files, .feedex-slap-replies'));
  const said = plainBlocks.map((el) => comparable(el.textContent)).join(' ').trim();
  const quoted = comparable(inlineText);
  const copiedPost = said.length >= 20 && quoted.includes(said.replace(/…$/, ''));
  if (said.length >= 8 && (copiedPost || titles.some((title) => title.startsWith(said))) && !plainBlocks.some((el) => el.querySelector('img, video, iframe'))) {
    for (const el of plainBlocks) el.remove();
  }
  // X 원글이 아래에 붙었으면 그 글을 가리키는 카드는 더 알려 줄 것이 없다.
  if (quoted && inlineUrl) {
    const target = inlineUrl.replace(/\/$/, '');
    for (const card of Array.from(root.querySelectorAll('[data-slap-card-url]'))) {
      if ((card.getAttribute('data-slap-card-url') || '').replace(/\/$/, '') === target) card.remove();
    }
  }

  // 5) 본문의 생 주소 링크와 스레드 원글 속 주소는 사이트·경로만 짧게 보여 준다. 누르면 원래 주소로 간다.
  for (const anchor of Array.from(root.querySelectorAll('a[href]'))) {
    if (anchor.closest('.feedex-slap-preview') || !isBareAnchor(anchor)) continue;
    const href = normalizeHref(anchor.getAttribute('href'));
    if (!href) continue;
    anchor.setAttribute('title', href);
    anchor.textContent = shortUrl(href);
  }
  const thread = root.querySelector('.feedex-slap-thread');
  if (thread) {
    const walker = doc.createTreeWalker(thread, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent || '';
      if (/https?:\/\//.test(text)) {
        node.textContent = text.replace(/https?:\/\/[^\s<>]+/g, (raw) => {
          const href = normalizeHref(raw.replace(/[),.!?]+$/, ''));
          return href ? shortUrl(href, 32) : raw;
        });
      }
    }
  }
}

/** 생 주소를 `squads.so/path`처럼 짧게 줄인다. 너무 길면 뒤를 말줄임으로 자른다. */
function shortUrl(href: string, max = 48): string {
  try {
    const url = new URL(href);
    const text = `${url.hostname.replace(/^www\./, '')}${url.pathname === '/' ? '' : url.pathname.replace(/\/$/, '')}${url.search}`;
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
  } catch {
    return href;
  }
}

/** 겹침을 비교할 수 있게 공백을 고른 소문자 글로 만든다. */
function comparable(text: string | null | undefined): string {
  return (text || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function annotatePreviewCard(doc: Document, card: HTMLElement, href: string | null, inlineUrl?: string | null, confirmedWebsite?: string | null): void {
  if (!href) return;
  const inline = Boolean(inlineUrl && href.replace(/\/$/, '') === inlineUrl.replace(/\/$/, ''));
  card.setAttribute('data-slap-card-url', href);
  const websiteTitle = inline ? null : slapWebsiteTitle(href, href === confirmedWebsite);
  const title = card.querySelector('.feedex-slap-preview-title');
  if (websiteTitle && title) {
    title.textContent = websiteTitle;
    card.querySelector('.feedex-slap-preview-site')?.remove();
  }
  // 원문 본문이 바로 아래에 붙으면 카드 설명은 본문 첫머리와 겹치므로 뺀다.
  if (inline) card.querySelector('.feedex-slap-preview-desc')?.remove();
  const body = card.querySelector('.feedex-slap-preview-body') ?? card;
  if (!body.querySelector('.feedex-slap-preview-action')) {
    const action = doc.createElement('span');
    action.className = 'feedex-slap-preview-action';
    action.textContent = inline ? `${t('아래에서 원문 읽기', 'Read it below')} ↓`
      : websiteTitle ? `${t('사이트 열기', 'Open site')} →` : `${t('앱에서 원문 보기', 'Open in app')} →`;
    body.appendChild(action);
  }
}

/** 원문 보기 상단 바에 띄울 스레드 원글 짧은 요약을 꺼낸다. */
export function extractSlapThreadLabel(contentHtml?: string | null): string | null {
  if (!contentHtml) return null;
  const match =
    /<div\b[^>]*class="[^"]*\bfeedex-slap-thread\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(contentHtml)
    || /^\s*<blockquote>([\s\S]*?)<\/blockquote>/i.exec(contentHtml);
  if (!match) return null;
  const plain = match[1]
    .replace(/<\/?(?:p|div|br|li|blockquote)\b[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .replace(/https?:\/\/[^\s<>]+/g, (raw) => {
      const href = normalizeHref(raw.replace(/[),.!?]+$/, ''));
      return href ? shortUrl(href, 32) : raw;
    })
    .trim();
  if (!plain) return null;
  return plain.length > 52 ? `${plain.slice(0, 51)}…` : plain;
}
