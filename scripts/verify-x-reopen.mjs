import assert from 'node:assert/strict';
import React, {act} from 'react';
import {JSDOM} from 'jsdom';
import {createServer} from 'vite';

const vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false},appType:'custom',logLevel:'silent'});
const {window}=new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'https://feedex.example.test/', pretendToBeVisual: true });
// 실제로 탐색하지 않는 jsdom의 자동 load는 막고, 테스트가 사본 로딩 시점을 정한다.
window.document.addEventListener('load', event => {
  if (event.isTrusted && event.target instanceof window.HTMLIFrameElement) event.stopImmediatePropagation();
}, true);
const values=new Map(), media={matches:false,addEventListener(){},removeEventListener(){}};
window.matchMedia=()=>media;
const globals={window,document:window.document,DOMParser:window.DOMParser,HTMLElement:window.HTMLElement,Element:window.Element,getComputedStyle:()=>({paddingRight:'0'}),ResizeObserver:class{observe(){}disconnect(){}},localStorage:{getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)},IS_REACT_ACT_ENVIRONMENT:true};
const originals=new Map(Object.keys(globals).map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
for(const [key,value]of Object.entries(globals))Object.defineProperty(globalThis,key,{configurable:true,value});
let root;
try{
  const {createRoot}=await import('react-dom/client');
  const {ArticleDrawer}=await vite.ssrLoadModule('/src/components/ArticleDrawer.tsx');
  const {X_THREAD_MARK}=await vite.ssrLoadModule('/src/shared/xThreadStyle.ts');
  const copies=new Map(), pending=[];let requests=0;
  const rows=[1,2].map(n=>({id:`reopen-${n}`,feed_id:'x',feed_title:'X test',url:`https://x.com/test/status/${n}`,title:`Post ${n}`,content_html:`<p>Preview ${n}</p>`,published_at:'2026-11-04T00:00:00Z',date_source:'original',is_read:true,is_saved:false}));
  const resources={
    cachedWeb(article){if(!copies.has(article.id))return Promise.resolve(undefined);return new Promise(resolve=>pending.push(()=>resolve(copies.get(article.id))));},
    web(article){requests++;return new Promise(resolve=>pending.push(()=>{const value={url:article.url,thread:true,html:`<!doctype html><html><head>${X_THREAD_MARK}</head><body><main>Saved ${article.id}</main></body></html>`};copies.set(article.id,value);resolve(value);}));},
  };
  const props={accountId:'reopen-test',resources,viewMode:'web',onClose(){},onToggleRead(){},onToggleSaved(){},onUpdateArticleFields(){},onChangeViewMode(){},onNavigateRelative(){},onCopyLink(){},onNotice(){},hasPrev:true,hasNext:true,isDark:false};
  root=createRoot(window.document.getElementById('root'));
  const show=async article=>{
    await act(async()=>{root.render(React.createElement(ArticleDrawer,{...props,key:article.id,article}));});
    const doc=frame=>frame.getAttribute('srcdoc')??frame.getAttribute('srcDoc')??'';
    const preview=window.document.querySelector('iframe');assert.ok(preview,'본문을 기다리는 동안 피드 미리보기를 표시한다.');
    const previewDoc=doc(preview);
    assert.ok(pending.length);
    await act(async()=>{pending.shift()();});
    const ready=[...window.document.querySelectorAll('iframe')].find(frame=>doc(frame).includes(`Saved ${article.id}`));
    assert.ok(ready,'the saved copy is drawn');
    assert.notEqual(ready,preview,'미리보기 탐색에 저장 문서를 덮어쓰지 않고 새 프레임으로 표시한다.');
    // 미리보기는 지웠다가 새 프레임에 다시 그리지 않는다. 그러면 같은 글을 한 번 더 불러오며 화면이 비어 깜빡인다.
    assert.ok(preview.isConnected,'the preview frame stays in place while the saved copy loads');
    assert.equal(doc(preview),previewDoc,'the preview document is not loaded again');
    assert.equal(window.document.querySelectorAll('iframe').length,2,'no extra frame is made to hold the preview');
    await act(async()=>{ready.dispatchEvent(new window.Event('load'));});
    assert.ok(!preview.isConnected,'the preview is removed once the saved copy has loaded');
    assert.deepEqual([...window.document.querySelectorAll('iframe')],[ready],'only the saved copy remains');
  };
  await show(rows[0]);await show(rows[1]);
  for(let n=0;n<4;n++)await show(rows[n%2]);
  assert.equal(requests,2,'다른 글을 읽고 돌아와도 저장된 사본을 다시 요청하지 않는다.');
  // 글을 여는 요청이 늦어져도 사용자가 새로고침한 화면을 덮지 않는다.
  const overlap = { ...rows[0], id: 'refresh-overlap' };
  let finishOpening;
  const thread = (text) => ({ url: overlap.url, thread: true, html: `<main>${text}</main>` });
  const delayed = {
    async cachedWeb() {},
    web() { return new Promise(resolve => { finishOpening = resolve; }); },
    async refreshWeb() { return thread('새 본문'); },
  };
  await act(async () => { root.render(React.createElement(ArticleDrawer, { ...props, key: overlap.id, article: overlap, resources: delayed })); });
  const refresh = () => document.querySelector('button[aria-label="기사 새로고침"]').click();
  const shows = (text) => [...document.querySelectorAll('iframe')].some(frame => frame.getAttribute('srcdoc')?.includes(text));
  await act(async () => { refresh(); });
  assert.ok(shows('<main>새 본문</main>'));
  await act(async () => { finishOpening(thread('이전 본문')); });
  assert.ok(shows('<main>새 본문</main>'));
  assert.ok(!shows('<main>이전 본문</main>'));

  // Slap의 피드 보기에서도 웹 사본의 줄바꿈과 글마다 붙는 작성자 사진을 살린다.
  {
    const shared = {
      ...rows[0],
      id: 'shared-in-slap',
      url: 'https://slap.jyk.workers.dev/?team=test&open=channel#msg-1',
      content_html: '<p><a href="https://x.com/test/status/1">공유한 X 글</a></p>',
    };
    const avatar = '<a class="avatar-link" aria-label="@test" href="https://x.com/test"><img class="avatar" src="https://pbs.twimg.com/profile_images/1/test.jpg" alt=""></a>';
    const post = (kind, text) => `<article class="post ${kind}">${avatar}<div class="body"><p class="who"><b>테스트 작성자</b></p><div class="text">${text}</div></div></article>`;
    const showSlapPost = async (replies) => {
      const html = `<main>${post('main', '첫 문단\n\n두 번째 문단<br>다음 줄')}${replies}</main>`;
      const resources = { async cachedWeb() { return { url: rows[0].url, thread: true, html }; } };
      await act(async () => { root.render(React.createElement(ArticleDrawer, {
        ...props, article: shared, key: `slap-${Boolean(replies.includes('post reply'))}`, resources,
      })); });
      const body = document.querySelector('.feedex-slap-x-reader .feedex-slap-x-thread');
      assert.ok(body);
      return body;
    };
    const withReplies = await showSlapPost(`<section class="replies"><h2>댓글</h2><div class="thread">${post('reply', '댓글 본문')}</div></section>`);
    assert.equal(withReplies.querySelector('.main .text').textContent, '첫 문단\n\n두 번째 문단다음 줄');
    assert.ok(withReplies.querySelector('.main .text br'));
    assert.equal(withReplies.querySelectorAll('.avatar-link img[alt="@test"]').length, 2);
    assert.equal(withReplies.querySelector('.replies .text').textContent, '댓글 본문');
    const withoutReplies = await showSlapPost('<section class="replies"><h2>댓글</h2><p class="empty">아직 보이는 댓글이 없어요.</p></section>');
    assert.equal(withoutReplies.querySelector('.replies'), null);
  }

  const readerUpdates = [];
  const readerResources = { reader(_article, force) {
    return force ? Promise.resolve({ full_content_html: '새 본문' }) : new Promise(resolve => { finishOpening = resolve; });
  } };
  await act(async () => { root.render(React.createElement(ArticleDrawer, { ...props, key: 'reader-overlap', article: { ...overlap, url: 'https://example.test/article' },
    resources: readerResources, viewMode: 'reader', onUpdateArticleFields: (_id, fields) => readerUpdates.push(fields.full_content_html) })); });
  await act(async () => { refresh(); });
  await act(async () => { finishOpening({ full_content_html: '이전 본문' }); });
  assert.deepEqual(readerUpdates, ['새 본문']);

  const reply = { ...rows[0], id: 'partial-reply', title: 'R to @parent: Reply preview' };
  let attempts = 0;
  const readyThread = { url: reply.url, thread: true, html: '<main>Original parent and reply</main>', translationProof: 'test-proof' };
  const retryResources = {
    async cachedWeb() {},
    async web() {
      attempts++;
      return attempts === 1 ? { url: reply.url, thread: true, partial: true, html: '<main>Only reply</main>' } : readyThread;
    },
  };
  await act(async () => { root.render(React.createElement(ArticleDrawer, { ...props, resources: retryResources, key: reply.id, article: reply })); });
  assert.equal(attempts, 1);
  assert.match(window.document.body.textContent, /다시 불러오는 중/);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 1650)); });
  assert.equal(attempts, 2);
  assert.ok([...window.document.querySelectorAll('iframe')].some(frame => (frame.getAttribute('srcdoc') ?? frame.getAttribute('srcDoc') ?? '').includes('Original parent and reply')),
    '원글이 빠진 사본을 받으면 사용자가 다시 누르기 전에 원글을 다시 받는다.');
  const originalFetch = globalThis.fetch;
  let submitted, translationRequests = 0, consumed = 0;
  try {
    globalThis.fetch = async (url, init) => {
      assert.equal(url, `/api/articles/${reply.id}/translate`);
      translationRequests++;
      submitted = JSON.parse(init.body);
      const html = [
        '<article class="post before"><p>원글 작성자</p><p>원글 본문 번역</p><div class="quote"><a href="https://x.com/quoted/status/3">' + '원글에 달린 긴 인용글의 번역입니다. '.repeat(12) + '</a></div></article>',
        '<article class="post before"><p>중간 댓글 번역</p></article>',
        '<article class="post main"><p>선택한 댓글 번역</p></article>',
      ].join('');
      return Response.json({ title: '번역 제목', html, provider: 'deepl', bodySource: 'full' });
    };
    const onTranslateOnOpen = () => { consumed++; renderReply(undefined); };
    const renderReply = (request) => root.render(React.createElement(ArticleDrawer, { ...props, resources: retryResources, key: reply.id, article: reply, onTranslateOnOpen: request }));
    await act(async () => { renderReply(onTranslateOnOpen); });
    assert.equal(consumed, 1);
    assert.deepEqual(submitted.xThread, { html: readyThread.html, proof: readyThread.translationProof });
    const translatedBody = window.document.querySelector('.feedex-article-content');
    assert.match(translatedBody.textContent, /^원글 작성자원글 본문 번역원글에 달린 긴 인용글[\s\S]*중간 댓글 번역선택한 댓글 번역/,
      '긴 인용글이 링크여도 원글을 삭제하지 않고 대화 순서대로 보여 준다.');
    await act(async () => { window.document.querySelector('.feedex-translation-bar button').click(); });
    assert.equal(window.document.querySelector('.feedex-translation-bar'), null);
    await act(async () => { window.document.querySelector('button[aria-label="번역"]').click(); });
    assert.ok(window.document.querySelector('.feedex-translation-bar'));
    assert.equal(translationRequests, 1, '원문으로 돌아갔다가 다시 번역을 켜도 같은 번역을 쓴다.');
  } finally { globalThis.fetch = originalFetch; }
  const { XPostPanel } = await vite.ssrLoadModule('/src/components/XPostPanel.tsx');
  const quotedUrl = 'https://x.com/quoted/status/42';
  const quotedHtml = `<!doctype html><html><head>${X_THREAD_MARK}</head><body><main><article class="post main">引用原文</article></main></body></html>`;
  let quoteTranslations = 0, quoteSummaries = 0;
  try {
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('/x-post?')) return Response.json({ url: quotedUrl, html: quotedHtml, thread: true, translationProof: 'quote-proof' });
      if (url === `/api/articles/${reply.id}/summarize`) {
        quoteSummaries++;
        assert.deepEqual(JSON.parse(init.body), { xUrl: quotedUrl, xThread: { html: quotedHtml, proof: 'quote-proof' } });
        return Response.json({ aiSummary: '**핵심 요약**\n열린 인용글의 요약입니다.' });
      }
      assert.equal(url, `/api/articles/${reply.id}/translate`);
      quoteTranslations++;
      assert.deepEqual(JSON.parse(init.body), { source: 'full', xUrl: quotedUrl, xThread: { html: quotedHtml, proof: 'quote-proof' } });
      return Response.json({ html: '<article class="post main">인용글 본문 번역</article>', provider: 'deepl' });
    };
    await act(async () => { root.render(React.createElement(XPostPanel, { accountId: props.accountId, source: reply, target: { articleId: reply.id, url: quotedUrl }, onBack() {}, isDark: false })); });
    const doc = () => [...window.document.querySelectorAll('iframe')].map(frame => frame.getAttribute('srcdoc') ?? frame.getAttribute('srcDoc') ?? '').join('');
    // 번역과 요약은 머리의 '번역 및 AI 요약' 버튼을 눌러 연 메뉴에서 고른다.
    const pick = async (selector) => {
      assert.equal(window.document.querySelector(selector), null, '메뉴를 열기 전에는 번역·요약 항목이 보이지 않는다');
      await act(async () => { window.document.querySelector('button[aria-label="번역 및 AI 요약"]').click(); });
      await act(async () => { window.document.querySelector(selector).click(); });
    };
    assert.match(doc(), /引用原文/);
    await pick('button[aria-label="번역"]');
    assert.match(doc(), /인용글 본문 번역/);
    await pick('button[aria-label="원문 보기"]');
    assert.match(doc(), /引用原文/);
    await pick('button[aria-label="번역"]');
    assert.equal(quoteTranslations, 1, '같은 인용글은 원문으로 돌아갔다가 번역을 다시 켜도 재요청하지 않는다.');
    await pick('button[aria-label="요약"]');
    assert.match(window.document.querySelector('.feedex-web-summary').textContent, /열린 인용글의 요약/);
    assert.match(doc(), /인용글 본문 번역/);
    await pick('header button[aria-label="요약 닫기"]');
    assert.equal(window.document.querySelector('.feedex-web-summary'), null);
    await pick('button[aria-label="요약"]');
    assert.equal(quoteSummaries, 1, '같은 글의 요약을 다시 펼칠 때 이미 받은 내용을 쓴다.');
  } finally { globalThis.fetch = originalFetch; }
  // 휴대폰 프로필을 아래로 내리면 이전 쪽을 이어받고, 한도에 걸렸을 때는 보던 목록을 둔 채 다시 시도한다.
  {
    const { XProfilePanel } = await vite.ssrLoadModule('/src/components/XProfilePanel.tsx');
    const previousObserver = Object.getOwnPropertyDescriptor(globalThis, 'IntersectionObserver');
    const older = { provider: 'https://ruf.st', cursor: 'cursor-001' };
    const profileUrl = 'https://x.com/test';
    const item = (id) => ({ guid: `x:${id}`, title: `Post ${id}`, url: `${profileUrl}/status/${id}`, contentHtml: `<p>Post ${id}</p>`, publishedAt: '2026-11-04T00:00:00Z' });
    let nearBottom, finishPage, pages = 0;
    Object.defineProperty(globalThis, 'IntersectionObserver', { configurable: true, value: class {
      constructor(callback, { root }) { assert.ok(root.classList.contains('overflow-y-auto')); nearBottom = () => callback([{ isIntersecting: true }]); }
      observe() {}
      disconnect() { nearBottom = undefined; }
    } });
    globalThis.fetch = async (path, init) => {
      if (path === '/api/x/avatars') return Response.json({ avatars: {} });
      assert.equal(path, '/api/x-profile');
      const body = JSON.parse(init.body);
      if (!body.older) return Response.json({ feed: { title: 'Test', htmlUrl: profileUrl, faviconUrl: null }, articles: [item(3), item(2)], older });
      assert.deepEqual(body, { url: profileUrl, older });
      pages++;
      return new Promise((resolve) => { finishPage = resolve; });
    };
    try {
      media.matches = true;
      await act(async () => { root.render(React.createElement(XProfilePanel, { accountId: props.accountId, source: rows[0], target: { articleId: rows[0].id, url: profileUrl }, onBack() {}, isDark: false })); });
      const posts = () => [...document.querySelectorAll('.feedex-x-post')];
      const initial = posts();
      assert.equal(initial.length, 2);
      await act(async () => { nearBottom(); nearBottom(); });
      assert.equal(pages, 1);
      await act(async () => { finishPage(Response.json({ error: '잠시 뒤 다시 시도해 주세요.' }, { status: 429 })); });
      assert.deepEqual(posts(), initial);
      assert.equal(nearBottom, undefined);
      const retry = [...document.querySelectorAll('button')].find((button) => button.textContent === '다시 시도');
      await act(async () => { retry.click(); });
      await act(async () => { finishPage(Response.json({ articles: [item(2), item(1)], older: null })); });
      assert.equal(posts().length, 3);
      assert.deepEqual(posts().slice(0, 2), initial);
      assert.match(posts().at(-1).textContent, /Post 1/);
      assert.equal(nearBottom, undefined);
      assert.equal(pages, 2);
    } finally {
      media.matches = false;
      globalThis.fetch = originalFetch;
      if (previousObserver) Object.defineProperty(globalThis, 'IntersectionObserver', previousObserver);
      else delete globalThis.IntersectionObserver;
    }
  }
  console.log('PASS: real reader preview-to-ready frame replacement, cached A/B/A reopening, no duplicate copy requests, Slap X paragraphs and repeated avatars, and mobile X profile pagination with retry and deduplication.');
}finally{
  if(root)await act(async()=>root.unmount());
  window.close();
  for(const[key,descriptor]of originals)if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];
  await vite.close();
}
