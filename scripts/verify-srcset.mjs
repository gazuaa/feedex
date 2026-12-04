import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { parseHTML } from 'linkedom';

// Substack 그림 주소에는 쉼표가 들어 있다. srcset을 쉼표로만 자르면 주소가 조각나 사본의 그림이 깨진다.
const vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false }, appType: 'custom', logLevel: 'silent' });
try {
  const { parseSrcset, formatSrcset } = await vite.ssrLoadModule('/src/shared/srcset.ts');
  const { proxyPageAssets } = await vite.ssrLoadModule('/src/server/pageAssets.ts');
  const { sanitizeContentHtml } = await vite.ssrLoadModule('/src/server/rssParser.ts');
  const a = 'https://substackcdn.com/image/fetch/$s_!_0og!,w_424,c_limit,f_auto,q_auto:good,fl_progressive:steep/https%3A%2F%2Fsubstack-post-media.s3.amazonaws.com%2Fpublic%2Fimages%2Fa_902x654.png';
  const b = a.replace('w_424', 'w_848');
  const substack = `${a} 424w, ${b} 848w`;
  assert.deepEqual(parseSrcset(substack), [{ url: a, descriptor: '424w' }, { url: b, descriptor: '848w' }], '주소 안의 쉼표는 후보를 나누지 않는다');
  assert.deepEqual(parseSrcset('a.png 1x,b.png 2x'), [{ url: 'a.png', descriptor: '1x' }, { url: 'b.png', descriptor: '2x' }], '쉼표 뒤에 공백이 없어도 나눈다');
  assert.deepEqual(parseSrcset('a.png, b.png 2x'), [{ url: 'a.png', descriptor: '' }, { url: 'b.png', descriptor: '2x' }], '주소 끝의 쉼표는 후보를 끝낸다');
  assert.deepEqual(parseSrcset('  '), []);
  assert.equal(formatSrcset(parseSrcset(substack)), substack);

  const { document } = parseHTML(`<html><body><picture><source type="image/webp" srcset="${substack}"><img src="${a}" srcset="${substack}"></picture></body></html>`);
  proxyPageAssets(document, 'https://research.artemis.ai/p/post', (url) => `/page-asset?u=${encodeURIComponent(url)}`);
  for (const node of document.querySelectorAll('img, source')) {
    const urls = parseSrcset(node.getAttribute('srcset')).map(({ url }) => decodeURIComponent(url.replace('/page-asset?u=', '')));
    assert.deepEqual(urls, [a, b], '사본은 그림 주소를 통째로 프록시에 넘긴다');
  }

  const clean = sanitizeContentHtml(`<p><img src="${a}" srcset="${substack}"></p>`, 'https://research.artemis.ai/p/post');
  assert.ok(clean.includes(`${a} 424w`) && clean.includes(`${b} 848w`), '리더 본문도 쉼표가 든 그림 주소를 그대로 둔다');
  console.log('PASS: srcset with commas inside image addresses (Substack) stays whole in web copies and reader text.');
} finally { await vite.close(); }
