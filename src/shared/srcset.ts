/** srcset의 후보 하나: 주소와 크기 표시(예: 424w, 2x). 표시가 없으면 빈 글자. */
export interface SrcsetCandidate { url: string; descriptor: string }

/**
 * srcset을 HTML 규칙대로 후보로 나눈다. 쉼표로만 자르면 주소 안의 쉼표가 끊긴다.
 * 예: Substack 그림 주소 `…/image/fetch/w_424,c_limit,f_auto/…`
 * 주소는 공백이 나올 때까지이고, 주소 끝에 붙은 쉼표만 후보를 나눈다. 크기 표시는 그다음 쉼표까지다.
 */
export function parseSrcset(value: string): SrcsetCandidate[] {
  const result: SrcsetCandidate[] = [];
  let at = 0;
  while (at < value.length) {
    while (at < value.length && /[\s,]/.test(value[at])) at++;
    if (at >= value.length) break;
    let end = at;
    while (end < value.length && !/\s/.test(value[end])) end++;
    let url = value.slice(at, end);
    at = end;
    if (url.endsWith(',')) {
      url = url.replace(/,+$/, '');
      if (url) result.push({ url, descriptor: '' });
      continue;
    }
    let descriptor = '';
    let depth = 0;
    while (at < value.length && (value[at] !== ',' || depth > 0)) {
      if (value[at] === '(') depth++;
      else if (value[at] === ')') depth = Math.max(0, depth - 1);
      descriptor += value[at++];
    }
    at++;
    result.push({ url, descriptor: descriptor.trim().replace(/\s+/g, ' ') });
  }
  return result;
}

export const formatSrcset = (candidates: SrcsetCandidate[]) => candidates.map(({ url, descriptor }) => descriptor ? `${url} ${descriptor}` : url).join(', ');

/**
 * 예전 서버가 주소 안의 쉼표 뒤에 공백을 끼워 망가뜨린 srcset이 남은 사본인지 본다.
 * 그렇게 끊긴 조각(`w_424` 같은 것)은 `/`가 없는 후보가 된다. 정상 주소는 `/`나 `.`가 들어 있다.
 */
export function hasBrokenSrcset(html: string): boolean {
  for (const match of html.matchAll(/\ssrcset\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    const value = (match[1] ?? match[2] ?? '').replace(/&amp;/g, '&');
    if (parseSrcset(value).some(({ url }) => !/[/.]/.test(url) && !url.startsWith('data:'))) return true;
  }
  return false;
}
