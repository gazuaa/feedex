export const READER_BODY_VERSION = '<!--feedex-reader-body:2-->';
export type ReaderPageKind = 'article' | 'site';

function readerPageMark(kind: ReaderPageKind, url: string): string {
  return `<!--feedex-reader-page:${kind}:${encodeURIComponent(url)}-->`;
}

export function markReaderPage(html: string, kind: ReaderPageKind, url: string): string {
  return READER_BODY_VERSION + readerPageMark(kind, url) + html.slice(READER_BODY_VERSION.length);
}

// 메시지의 링크가 바뀌면 이전 링크에 대해 판별한 본문을 붙이지 않는다.
export function readerPageKind(html: string | null | undefined, url: string): ReaderPageKind | null {
  if (!html?.startsWith(READER_BODY_VERSION)) return null;
  if (html.startsWith(readerPageMark('article', url), READER_BODY_VERSION.length)) return 'article';
  if (html.startsWith(readerPageMark('site', url), READER_BODY_VERSION.length)) return 'site';
  return null;
}
