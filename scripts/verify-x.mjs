import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createHash } from 'node:crypto';
import { parseHTML } from 'linkedom';
import { createServer } from 'vite';

const vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false }, appType: 'custom', logLevel: 'silent' });
const originalFetch = globalThis.fetch;
try {
  {
  // 스트리밍을 기본 지원하지 않는 브라우저도 재생기를 클릭한 뒤 기기에서 직접 붙인다.
  const events = {}, mediaEvents = {}, loaded = [];
  const button = { hidden: false, disabled: false, textContent: '', addEventListener: (name, handler) => { events[name] = handler; }, click: () => events.click() };
  const box = { dataset: {}, querySelector: () => button };
  let playCount = 0, attached = null, destroyed = false;
  const video = { dataset: { hlsSrc: 'https://video.twimg.com/vid/movie.m3u8' }, parentElement: box, controls: true, style: {}, canPlayType: () => '', play: async () => { playCount++; }, addEventListener: (name, handler) => { mediaEvents[name] = handler; } };
  class Hls {
    static Events = { ERROR: 'error', MANIFEST_PARSED: 'manifest' };
    static isSupported = () => true;
    on(name, handler) { mediaEvents[name] = handler; }
    loadSource(url) { loaded.push(url); }
    attachMedia(target) { attached = target; }
    destroy() { destroyed = true; }
  }
  const document = { documentElement: { lang: 'en' }, currentScript: { dataset: { hls: 'https://sfeed.test/assets/hls.js' } }, querySelectorAll: () => [video], createElement: () => ({}), head: { append: (script) => queueMicrotask(() => script.onload()) } };
  runInNewContext(readFileSync('src/client/xFramePlayer.js', 'utf8'), { document, window: { Hls }, addEventListener: (_, handler) => handler(), Promise, Error });
  assert.deepEqual(loaded, [], '재생을 누르기 전에는 영상 데이터를 미리 받지 않는다.');
  // 시작 전에는 기본 조작을 숨기고, 가운데 버튼이 아닌 영상 화면을 눌러도 한 번에 재생을 시작한다.
  assert.equal(video.controls, false, '시작 전에는 빈 영상의 기본 조작을 숨긴다.');
  let prevented = false; mediaEvents.click({ preventDefault() { prevented = true; } }); await new Promise(setImmediate);
  assert.equal(prevented, true); assert.equal(video.controls, true, '시작하면 기본 조작을 쓴다.');
  assert.equal(attached, video); assert.deepEqual(loaded, [video.dataset.hlsSrc]);
  mediaEvents.manifest(); await Promise.resolve(); assert.equal(playCount, 1); assert.equal(button.hidden, true);
  mediaEvents.error(null, { fatal: true }); assert.equal(destroyed, true); assert.equal(button.hidden, false); assert.equal(box.dataset.failed, '1');
  assert.equal(button.textContent, 'Retry video');
  assert.equal(video.controls, false, '실패하면 영상을 다시 눌러 재시도할 수 있다.');
  }

  {
    const previousLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
    try {
      Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: 'https://feedex.test' } });
      const { framedCopy } = await vite.ssrLoadModule('/src/client/mobile.ts');
      const { X_THREAD_MARK } = await vite.ssrLoadModule('/src/shared/xThreadStyle.ts');
      const cached = `<!doctype html><html><head>${X_THREAD_MARK}</head><body><video data-hls-src="https://video.twimg.com/vid/movie.m3u8"></video></body></html>`;
      const wrapped = framedCopy(cached);
      const policy = wrapped.indexOf('<meta name="referrer" content="no-referrer">');
      assert.ok(policy >= 0 && policy < wrapped.indexOf('data-hls='), '저장된 X 사본에도 재생기를 열기 전에 내부 요청의 Referrer 정책을 적용한다.');
      assert.doesNotMatch(cached, /name="referrer"/, '기존 저장 사본 자체는 다시 받지 않아도 된다.');
      assert.doesNotMatch(framedCopy('<p>일반 기사</p>'), /name="referrer"/, '원문 사이트의 정책은 바꾸지 않는다.');
    } finally {
      if (previousLocation) Object.defineProperty(globalThis, 'location', previousLocation); else delete globalThis.location;
    }
  }

  const { xProfile } = await vite.ssrLoadModule('/src/shared/xFeed.ts');
  const { normalizeFeedUrl } = await vite.ssrLoadModule('/src/shared/feedDiscovery.ts');
  for (const input of ['@NASA', 'https://x.com/NASA?lang=en', 'twitter.com/NASA/', 'https://mobile.twitter.com/NASA']) assert.equal(xProfile(input)?.url, 'https://x.com/nasa');
  for (const input of ['https://x.com/home', 'https://x.com/nasa/status/123', 'https://x.com.evil.test/NASA', 'https://secret@x.com/NASA', 'https://x.com:8443/NASA', 'https://x.com/../../settings', '@invalid-name', 'ftp://x.com/NASA']) assert.equal(xProfile(input), null, input);
  assert.equal(normalizeFeedUrl('@NASA'), 'https://x.com/nasa');

  const { xAuthorization, consumeXCallback } = await vite.ssrLoadModule('/src/client/xConnection.ts');
  const memory = new Map();
  const storage = { getItem: (key) => memory.get(key) ?? null, setItem: (key, value) => memory.set(key, value), removeItem: (key) => memory.delete(key) };
  const settings = { canUse: true, configured: true, clientId: 'client-id', redirectUri: 'https://sfeed.test/?x_callback=1' };
  await assert.rejects(xAuthorization({ ...settings, canUse: false }, 'sfeed-session', storage), /운영자/);
  assert.equal(memory.size, 0, '권한이 없으면 로그인 요청을 준비하지 않는다.');
  const authorize = new URL(await xAuthorization(settings, 'sfeed-session', storage));
  const pending = JSON.parse([...memory.values()][0]);
  assert.equal(authorize.origin, 'https://x.com');
  assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(authorize.searchParams.get('code_challenge'), createHash('sha256').update(pending.verifier).digest('base64url'));
  assert.equal(authorize.searchParams.get('scope'), 'tweet.read users.read follows.read');
  assert.ok(!authorize.href.includes(pending.verifier));
  const callback = `?x_callback=1&code=code&state=${pending.state}`;
  assert.deepEqual(await consumeXCallback(callback, 'sfeed-session', storage), { code: 'code', verifier: pending.verifier });
  assert.equal(memory.size, 0);
  await assert.rejects(consumeXCallback(callback, 'sfeed-session', storage));
  for (const [state, token, created] of [['wrong-state', 'sfeed-session', Date.now()], [pending.state, 'different-account', Date.now()], [pending.state, 'sfeed-session', Date.now() - 601_000]]) {
    memory.set('sfeed_x_oauth_pending', JSON.stringify({ ...pending, created }));
    await assert.rejects(consumeXCallback(`?x_callback=1&code=code&state=${state}`, token, storage));
    assert.equal(memory.size, 0);
  }
  memory.set('sfeed_x_oauth_pending', JSON.stringify(pending));
  await assert.rejects(consumeXCallback(`?x_callback=1&error=access_denied&state=${pending.state}`, 'sfeed-session', storage), /취소/);

  const { app } = await vite.ssrLoadModule('/src/server/app.ts');
  const { LocalD1Database } = await vite.ssrLoadModule('/src/server/localD1.ts');
  const db = new LocalD1Database(':memory:', 'migrations/0001_schema.sql');
  const env = { DB: db, ALLOW_QUICK_LOGIN: 'true', OWNER_EMAIL: 'x-import@example.test', X_CLIENT_ID: 'client-id', X_CLIENT_SECRET: 'server-only-secret' };
  const login = async (email) => (await (await app.request('/api/auth/google/quick', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) }, env)).json()).token;
  const token = await login('x-import@example.test'), other = await login('x-other@example.test');
  const request = (path, body, auth = token, bindings = env) => app.request(path, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${auth}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }, bindings);
  assert.equal((await app.request('/api/x/config', {}, env)).status, 401);
  const noConfig = { ...env, X_CLIENT_ID: undefined, X_CLIENT_SECRET: undefined };
  assert.equal((await (await request('/api/x/config', null, token, noConfig)).json()).configured, false);
  assert.equal((await request('/api/x/connect', { code: 'code', verifier: pending.verifier }, token, noConfig)).status, 503);
  const configResponse = await request('/api/x/config');
  assert.equal(configResponse.headers.get('Cache-Control'), 'no-store');
  const configText = await configResponse.text();
  assert.ok(!configText.includes('server-only-secret')); assert.equal(JSON.parse(configText).canUse, true);

  const setupEnv = { ...noConfig, OWNER_EMAIL: 'x-import@example.test', X_SETTINGS_SECRET: 'a-test-only-master-key-with-at-least-32-characters' };
  const putSettings = (body, auth = token, bindings = setupEnv) => app.request('/api/x/settings', { method: 'PUT', headers: { authorization: `Bearer ${auth}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, bindings);
  assert.equal((await app.request('/api/x/settings', { method: 'PUT', body: '{}' }, setupEnv)).status, 401);
  const ownerConfig = await (await request('/api/x/config', null, token, setupEnv)).json();
  assert.equal(ownerConfig.canManage, true); assert.equal(ownerConfig.configured, false);
  const otherConfig = await request('/api/x/config', null, other, setupEnv);
  assert.equal(otherConfig.status, 403); assert.equal((await otherConfig.json()).code, 'x_owner_required');
  assert.equal((await putSettings({ clientId: 'client-id', clientSecret: 'server-only-secret' }, other)).status, 403);
  assert.equal((await putSettings({ clientId: 'client-id', clientSecret: 'server-only-secret' }, token, { ...setupEnv, OWNER_EMAIL: undefined })).status, 403);
  assert.equal((await putSettings({ clientId: 'client-id', clientSecret: '' })).status, 400);
  assert.equal((await putSettings({ clientId: 'client-id', clientSecret: 'server-only-secret' }, token, { ...setupEnv, X_SETTINGS_SECRET: undefined })).status, 400);
  const saved = await putSettings({ clientId: 'client-id', clientSecret: 'server-only-secret' });
  assert.equal(saved.status, 200); assert.equal(saved.headers.get('Cache-Control'), 'no-store');
  const savedText = await saved.text(); assert.ok(!savedText.includes('server-only-secret')); assert.equal(JSON.parse(savedText).configured, true);
  const storedSettings = await db.prepare("SELECT encrypted_value FROM integration_settings WHERE name='x_oauth'").first();
  assert.ok(!storedSettings.encrypted_value.includes('server-only-secret')); assert.ok(!storedSettings.encrypted_value.includes('client-id'));
  assert.equal((await (await request('/api/x/config', null, token, { ...setupEnv })).json()).configured, true, '프로세스 메모리 밖에 저장돼 다음 요청에도 연결 설정을 읽는다.');
  await putSettings({ clientId: 'invalid id', clientSecret: 'new-server-secret' });
  assert.equal((await db.prepare("SELECT encrypted_value FROM integration_settings WHERE name='x_oauth'").first()).encrypted_value, storedSettings.encrypted_value);
  assert.equal((await putSettings({ clientId: 'client-id', clientSecret: 'server-only-secret' }, token, { ...env, OWNER_EMAIL: setupEnv.OWNER_EMAIL })).status, 400, '환경 변수로 관리하는 키를 화면에서 덮어쓰지 않는다.');

  let apiCalls = [], rssCalls = [], apiMode = 'ok', rssMode = 'ok', pageMode = 'ok', linkPageCalls = 0;
  // 공개 미러의 글 페이지: 본문, 인용, 사진, GIF, 댓글 묶음, 더 보기. 위험한 글자와 링크를 일부러 섞는다.
  const statusPage = (user) => `<!doctype html><html><head><title>Example | Mirror</title><script>alert(1)</script></head><body><nav><a href="/settings">Preferences</a></nav><div class="conversation"><div class="main-thread">
    <div id="m" class="main-tweet"><div class="timeline-item"><div class="tweet-body"><div><div class="tweet-header"><a class="tweet-avatar" href="/${user}"><img class="avatar round" src="/pic/profile_images%2F1%2Fme_bigger.jpg"></a><div class="tweet-name-row"><div class="fullname-and-username"><a class="fullname" href="/${user}">Main &lt;b&gt;Name</a><a class="username" href="/${user}">@${user}</a></div><span class="tweet-date"><a href="/${user}/status/2000000000000000001#m" title="Nov 2, 2026 · 6:42 PM UTC">1h</a></span></div></div></div>
      <div class="tweet-content media-body">Main text &lt;script&gt;x&lt;/script&gt;<br><a href="/search?q=%23tag">#tag</a> <a href="javascript:alert(1)">bad</a> <a href="https://example.test/a" onclick="x()">site</a></div>
      <div class="attachments"><div class="gallery-row"><div class="attachment image"><a class="still-image" href="/pic/orig/media%2Fphoto.jpg"><img src="/pic/media%2Fphoto.jpg%3Fname%3Dsmall" onerror="x()"></a></div></div></div>
      <div class="quote quote-big"><a class="quote-link" href="/quoted/status/1999#m"></a><div class="tweet-name-row"><div class="fullname-and-username"><img class="avatar round mini" src="/pic/profile_images%2Fq%2Fquoted_mini.jpg"><a class="fullname" href="/quoted">Quoted</a><a class="username" href="/quoted">@quoted</a></div><span class="tweet-date"><a href="/quoted/status/1999#m" title="Nov 1, 2026 · 9:00 AM UTC">Nov 1</a></span></div><div class="quote-text">Quoted text <a href="/HSBC">@HSBC</a>’s rest of quote</div><div class="quote-media-container"><video poster="/pic/amplify_video_thumb%2F99%2Fimg%2Fquote.jpg" data-url="/video/SIGNED/https%3A%2F%2Fvideo.twimg.com%2Famplify_video%2F99%2Fpl%2Fmovie.m3u8%3Ftag%3D1"></video></div></div>
      <p class="tweet-published">Nov 2, 2026 · 6:42 PM UTC</p><div class="tweet-stats"><span class="tweet-stat"><div class="icon-container"><span class="icon-comment"></span> 2</div></span><span class="tweet-stat"><div class="icon-container"><span class="icon-heart"></span> 1,099</div></span></div></div></div></div></div>
    <div id="r" class="replies"><div class="reply thread thread-line"><div class="timeline-item"><div class="tweet-body"><div><div class="tweet-header"><a class="tweet-avatar" href="/fan"><img class="avatar round" src="/pic/abs.twimg.com%2Fsticky%2Fdefault.png"></a><div class="tweet-name-row"><div class="fullname-and-username"><a class="fullname" href="/fan">Fan</a><a class="username" href="/fan">@fan</a></div><span class="tweet-date"><a href="/fan/status/2000000000000000002#m" title="t">5m</a></span></div></div></div><div class="replying-to">Replying to <a href="/${user}">@${user}</a></div><div class="tweet-content media-body">First reply</div><div class="attachments media-gif"><div class="attachment"><video class="gif" poster="/pic/tweet_video_thumb%2Fgif.jpg"><source src="/pic/video.twimg.com%2Ftweet_video%2Fgif.mp4" type="video/mp4"></video></div></div></div></div>
      <div class="timeline-item"><div class="tweet-body"><div><div class="tweet-header"><div class="tweet-name-row"><div class="fullname-and-username"><a class="fullname" href="/other">Other</a><a class="username" href="/other">@other</a></div><span class="tweet-date"><a href="/other/status/2000000000000000003#m">4m</a></span></div></div></div><div class="tweet-content media-body">Nested reply</div></div></div></div>
      <div class="show-more"><a href="?cursor=abc#r">Load more</a></div></div></div></body></html>`;
  const replyPage = (withParent) => statusPage('nasa')
    .replace('<div id="m" class="main-tweet">', () => (withParent ? '<div class="before-tweet thread-line"><div class="timeline-item more-replies earlier-replies"><a class="more-replies-text" href="/parent/status/1">earlier replies</a></div><div class="timeline-item"><div class="tweet-body"><div><div class="tweet-header"><div class="tweet-name-row"><div class="fullname-and-username"><a class="fullname" href="/parent">Parent</a><a class="username" href="/parent">@parent</a></div><span class="tweet-date"><a href="/parent/status/1999999999999999990#m" title="Nov 2, 2026 · 5:00 PM UTC">1h</a></span></div></div></div><div class="tweet-content media-body">Parent text</div></div></div></div>' : '') + '<div id="m" class="main-tweet">')
    .replace('<div class="tweet-content media-body">Main text', '<div class="replying-to">Replying to <a href="/parent">@parent</a></div><div class="tweet-content media-body">Main text');
  const xml = (provider, username) => `<?xml version="1.0"?><rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>Example / @${username}</title><link>${provider}/${username}</link><image><url>${provider}/pic/https%3A%2F%2Fpbs.twimg.com%2Fprofile_images%2F123%2Favatar.jpg</url></image><item><guid>2000000000000000001</guid><title>A real post</title><link>${provider}/${username}/status/2000000000000000001#m</link><dc:creator>@${username}</dc:creator><pubDate>Mon, 02 Nov 2026 10:00:00 GMT</pubDate><description><![CDATA[<p>Real post body</p><img src="${provider}/pic/media%2Fphoto.jpg"/><a href="https://example.test/?a=1&amp;b=2">link</a><cite><a href="${provider}/quoted/status/1999#m">${provider}/quoted/status/1999#m</a></cite>]]></description></item><item><title>Unsafe post</title><link>https://evil.test/a</link></item></channel></rss>`;
  // 쪽으로 나뉜 미러 RSS: 한 쪽에 20개, Min-Id 헤더가 다음(더 옛날) 쪽의 위치다. 글 번호가 클수록 최근 글이다.
  let historyNewest = 45, pagedLimited = false;
  const pagedResponse = (url) => {
    const cursor = url.searchParams.get('cursor');
    if (cursor && pagedLimited) return new Response('', { status: 429 });
    const top = cursor ? Number(/^cursor-(\d+)$/.exec(cursor)?.[1] || 0) : historyNewest;
    const ids = Array.from({ length: Math.max(0, Math.min(20, top)) }, (_, i) => top - i);
    const items = ids.map((n) => `<item><title>History ${n}</title><link>${url.origin}/history/status/3000000000000000${String(n).padStart(3, '0')}#m</link><pubDate>${new Date(Date.now() - (100 - n) * 3600_000).toUTCString()}</pubDate><description><![CDATA[<p>History ${n}</p>]]></description></item>`).join('');
    const next = ids.length ? `cursor-${ids.at(-1) - 1}` : cursor;
    return new Response(`<?xml version="1.0"?><rss version="2.0"><channel><title>History / @history</title><link>${url.origin}/history</link>${items}</channel></rss>`, { headers: { 'Min-Id': next || 'cursor-0' } });
  };
  const profileCalls = [];
  const profilePage = (user) => `<html><body><div class="profile-banner"><a href="/pic/profile_banners%2F1%2F1500x500"><img src="/pic/profile_banners%2F1%2F1500x500"></a></div>
    <div class="profile-card"><a class="profile-card-avatar" href="/pic/profile_images%2F1%2Fme.jpg"><img src="/pic/profile_images%2F1%2Fme_400x400.jpg"></a>
    <div class="profile-card-tabs-name"><a class="profile-card-fullname" href="/${user}">NASA<div class="verified-icon"></div></a><a class="profile-card-username" href="/${user}">@${user}</a></div>
    <div class="profile-card-extra"><div class="profile-bio"><p>Exploring the universe.<br>Follow @NASA_Astronauts https://nasa.gov</p></div>
    <div class="profile-location"><span class="icon-location"></span><span>Pale Blue Dot</span></div>
    <div class="profile-website"><span class="icon-link"></span><a href="https://www.nasa.gov/">nasa.gov</a></div>
    <div class="profile-joindate"><span class="icon-calendar"></span><span title="4:21 AM - 8 Dec 2007">Joined December 2007</span></div></div>
    <div class="profile-card-extra-links"><ul class="profile-statlist"><li class="posts"><span class="profile-stat-header">Tweets</span><span class="profile-stat-num">72,301</span></li>
    <li class="following"><span class="profile-stat-header">Following</span><span class="profile-stat-num">176</span></li><li class="followers"><span class="profile-stat-header">Followers</span><span class="profile-stat-num">89,123,456</span></li>
    <li class="likes"><span class="profile-stat-header">Likes</span><span class="profile-stat-num">16,000</span></li></ul></div></div></body></html>`;
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input);
    if (url.hostname === 'api.x.com') {
      apiCalls.push({ url, options });
      assert.equal(options.redirect, 'manual', '운영 Workers 엔진이 허용하는 옵션만 사용하고 인증정보를 다른 주소로 보내지 않는다.');
      if (apiMode === 'limited') return new Response('', { status: 429 });
      if (apiMode === 'billing') return new Response('', { status: 402 });
      if (apiMode === 'forbidden') return Response.json({ type: 'https://api.x.com/2/problems/client-forbidden', detail: 'private-account-diagnostic' }, { status: 403 });
      if (url.pathname === '/2/oauth2/token') {
        const form = new URLSearchParams(options.body);
        assert.equal(form.get('redirect_uri'), 'http://localhost/?x_callback=1');
        assert.equal(form.get('code_verifier'), pending.verifier);
        assert.equal(new Headers(options.headers).get('Authorization'), 'Basic ' + Buffer.from('client-id:server-only-secret').toString('base64'));
        return Response.json({ access_token: 'private-x-oauth-token', expires_in: 7200, scope: apiMode === 'missing-scope' ? 'users.read' : 'tweet.read users.read follows.read' });
      }
      assert.equal(new Headers(options.headers).get('Authorization'), 'Bearer private-x-oauth-token');
      if (url.pathname === '/2/users/me') return Response.json({ data: { id: '1234567890123456789', username: 'myaccount' } });
      assert.equal(url.pathname, '/2/users/1234567890123456789/following');
      assert.equal(url.searchParams.get('max_results'), '1000');
      if (url.searchParams.has('pagination_token')) return Response.json({ data: [{ id: '3', username: 'third', name: 'Third' }], meta: { result_count: 1 } });
      return Response.json({ data: [{ id: '1', username: 'NASA', name: 'NASA', protected: false, profile_image_url: 'https://pbs.twimg.com/a.jpg' }, { id: '2', username: 'private', name: 'Private', protected: true }], meta: { next_token: '0123456789abcdef' } });
    }
    // 카드를 빼먹는 미러로 받은 글의 링크 페이지(대표 정보로 카드를 만든다).
    if (url.hostname === 'bonsai.example.test') { linkPageCalls++; return new Response(`<html><head><meta property="og:title" content="Bonsai: A post-quantum signature"><meta content="Zakura's SPHINCS &amp; SHA-2 signatures." property="og:description"><meta property="og:image" content="/social.png"></head><body></body></html>`, { headers: { 'Content-Type': 'text/html' } }); }
    // nitterts는 글 페이지만 받는다(RSS를 끈 미러).
    assert.ok(['nitter.mie.foundation', 'ruf.st', 'nitterts.pages.dev'].includes(url.hostname));
    if (url.hostname === 'nitterts.pages.dev') assert.ok(/\/(status|article)\//.test(url.pathname), 'nitterts에는 글 페이지만 묻는다.');
    // 계정 페이지(프로필 칸). 공개 피드와 따로 센다.
    if (/^\/[a-z\d_]{1,15}$/i.test(url.pathname)) {
      profileCalls.push(url.href);
      assert.equal(options.credentials, 'omit'); assert.equal(options.redirect, 'manual');
      return new Response(profilePage(url.pathname.slice(1)));
    }
    rssCalls.push({ url, options });
    assert.equal(options.credentials, 'omit'); assert.equal(options.redirect, 'manual');
    assert.ok(!new Headers(options.headers).has('Authorization'));
    // X 아티클 페이지(미러의 /i/article/글 번호).
    if (url.pathname.startsWith('/i/article/')) return new Response(`<html><body><div class="article-page"><a href="/pic/orig/pbs.twimg.com%2Fmedia%2Fcover.jpg"><img class="article-cover" src="/pic/pbs.twimg.com%2Fmedia%2Fcover.jpg%3Fname%3Dsmall"></a>
      <article class="article-body"><h1 class="article-title">Choose Your Fighter</h1><div class="article-author"><a class="fullname" href="/writer">Writer</a></div><div class="tweet-stats"><span class="tweet-stat">4</span></div>
      <p><em>Preview</em> of the report with <a href="https://delphidigital.io/">a link</a> <script>alert(1)</script></p><h2 onclick="x()">Section</h2><ol><li>One</li><li>Two</li></ol>
      <div class="article-media"><a href="/pic/orig/pbs.twimg.com%2Fmedia%2Fchart.jpg"><img src="/pic/pbs.twimg.com%2Fmedia%2Fchart.jpg%3Fname%3Dsmall%26format%3Dwebp"></a></div><blockquote>Quoted line</blockquote></article></div></body></html>`);
    if (url.pathname.includes('/status/')) {
      if (pageMode === 'article') return new Response(statusPage(url.pathname.split('/')[1]).replace(/<div class="quote quote-big">[\s\S]*?<\/video><\/div><\/div>/, '').replace('<p class="tweet-published">', `<div class="article-card card large"><a class="card-container" href="/i/article/${url.pathname.split('/').pop()}"><div class="card-image"><img src="/pic/media%2Fcover.jpg"></div><h2 class="card-title">Choose Your Fighter</h2></a></div><p class="tweet-published">`));
      if (pageMode === 'challenge' && url.hostname === 'nitter.mie.foundation') return new Response("<html><head><title>Making sure you're not a bot!</title></head><body><script>work()</script></body></html>");
      if (pageMode === 'missing') return new Response('<html><body><div class="error-panel"><span>Tweet not found</span></div></body></html>');
      if (pageMode === 'down') return new Response('', { status: 503 });
      if (pageMode === 'mie-down' && url.hostname === 'nitter.mie.foundation') return new Response('', { status: 503 });
      // 답글 글 페이지: orphan은 두 미러 모두 원글을 못 불러오고, orphan-one은 첫 미러만 못 불러온다.
      if (pageMode === 'orphan' || pageMode === 'orphan-one') return new Response(replyPage(pageMode === 'orphan-one' && url.hostname !== 'nitter.mie.foundation'));
      if (pageMode === 'unavailable-parent') return new Response(replyPage(false).replace('<div id="m" class="main-tweet">', '<div class="before-tweet"><div class="timeline-item unavailable"><a class="unavailable-box" href="/parent/status/100">Unavailable</a></div></div><div id="m" class="main-tweet">'));
      if (pageMode === 'profile-mention') return new Response(replyPage(false).replace('href="/parent">@parent</a></div><div class="tweet-content media-body">', 'href="/Gemini">@Gemini</a></div><div class="tweet-content media-body"><a href="/Gemini">@Gemini</a> '));
      if (pageMode === 'quote-article') return new Response(statusPage(url.pathname.split('/')[1]).replace(/<div class="quote-text">[\s\S]*?<\/div>/, ''));
      // 미러 순서를 바꾸지 않도록 첫 미러는 '글 없음' 안내로 넘긴다.
      if (pageMode === 'mie-down-cardless' && url.hostname === 'nitter.mie.foundation') return new Response('<html><body><div class="error-panel"><span>Tweet not found</span></div></body></html>');
      if (pageMode === 'cardless-link' || pageMode === 'mie-down-cardless') return new Response(statusPage(url.pathname.split('/')[1]).replace('<a href="https://example.test/a" onclick="x()">site</a>', '<a href="https://bonsai.example.test/">bonsai.example.test</a>'));
      if (pageMode === 'quote-no-media') return new Response(statusPage(url.pathname.split('/')[1]).replace(/<div class="quote-media-container">[\s\S]*?<\/div>/, ''));
      if (pageMode === 'card-refresh') return new Response(statusPage(url.pathname.split('/')[1]).replace('<p class="tweet-published">', '<div class="card large"><a class="card-container" href="https://hark.com/"><div class="card-image-container"><div class="card-image"><img src="/pic/card_img%2F2117762426506768385%2FJUwJy2wG%3Fformat%3Djpg%26name%3D800x419"></div></div></a></div><p class="tweet-published">'));
      return new Response(statusPage(url.pathname.split('/')[1]));
    }
    if (rssMode === 'paged') return pagedResponse(url);
    if (rssMode === 'limited') return new Response('', { status: 429, headers: { 'Retry-After': '60' } });
    if (rssMode === 'fallback' && url.hostname === 'nitter.mie.foundation') return new Response('', { status: 503 });
    if (rssMode === 'one-limited' && url.hostname === 'nitter.mie.foundation') return new Response('<html>Instance has been rate limited</html>', { status: 429 });
    if (rssMode === 'alias') return new Response(xml('http://nitter.alias.test', url.pathname.split('/')[1]));
    if (rssMode === 'challenge') return new Response('<html><title>Verify your browser</title></html>');
    if (rssMode === 'redirect') return new Response('', { status: 302, headers: { location: 'http://127.0.0.1/private' } });
    const username = url.pathname.split('/')[1];
    if (rssMode === 'no-image') return new Response(xml(url.origin, username).replace(/<image>[\s\S]*?<\/image>/, ''));
    if (rssMode === 'default-photo') return new Response(xml(url.origin, username).replace(/<image>[\s\S]*?<\/image>/, `<image><url>${url.origin}/pic/https%3A%2F%2Fabs.twimg.com%2Fsticky%2Fdefault_profile_images%2Fdefault_profile_400x400.png</url></image>`));
    return new Response(xml(url.origin, rssMode === 'wrong-profile' ? 'different' : username));
  };
  for (const bindings of [env, setupEnv, { ...env, OWNER_EMAIL: undefined }]) {
    for (const [path, body] of [
      ['/api/x/config', null],
      ['/api/x/connect', { code: 'code', verifier: pending.verifier }],
      ['/api/x/following', { connection: 'old-connection' }],
    ]) {
      const denied = await request(path, body, other, bindings);
      assert.equal(denied.status, 403); assert.equal(denied.headers.get('Cache-Control'), 'no-store');
      const deniedText = await denied.text();
      assert.equal(JSON.parse(deniedText).code, 'x_owner_required');
      assert.doesNotMatch(deniedText, /client-id|server-only-secret/);
    }
  }
  assert.equal((await request('/api/x/connect', { code: 'code', verifier: pending.verifier }, token, { ...env, OWNER_EMAIL: undefined })).status, 403, '운영자 설정이 없으면 누구에게도 X 연결을 허용하지 않는다.');
  assert.equal(apiCalls.length, 0, '다른 회원의 요청은 과금 가능한 X API를 호출하기 전에 차단한다.');
  assert.equal((await request('/api/x/connect', { code: '', verifier: pending.verifier })).status, 400);
  assert.equal(apiCalls.length, 0);
  const connected = await request('/api/x/connect', { code: 'code', verifier: pending.verifier }, token, setupEnv);
  assert.equal(connected.status, 200);
  const connector = await connected.json();
  assert.equal(connector.username, 'myaccount');
  assert.ok(!JSON.stringify(connector).includes('private-x-oauth-token'));
  const before = apiCalls.length;
  assert.equal((await request('/api/x/following', { connection: connector.connection }, other)).status, 403);
  assert.equal((await request('/api/x/following', { connection: connector.connection }, token, { ...env, OWNER_EMAIL: 'x-other@example.test' })).status, 403, '이미 연결한 사용자라도 운영자 권한이 없어지면 차단한다.');
  assert.equal((await request('/api/x/following', { connection: connector.connection + 'tampered' })).status, 401);
  assert.equal((await request('/api/x/following', { connection: connector.connection, cursor: '../bad' })).status, 400);
  assert.equal(apiCalls.length, before);
  const originalNow = Date.now;
  try {
    Date.now = () => originalNow() + 7201_000;
    assert.equal((await request('/api/x/following', { connection: connector.connection })).status, 401);
    assert.equal(apiCalls.length, before, '만료된 연결로 외부 API를 호출하지 않는다.');
  } finally { Date.now = originalNow; }
  const first = await (await request('/api/x/following', { connection: connector.connection })).json();
  assert.equal(first.accounts.length, 2); assert.equal(first.accounts[1].protected, true);
  const second = await (await request('/api/x/following', { connection: connector.connection, cursor: first.nextCursor })).json();
  assert.equal(second.accounts[0].username, 'third'); assert.equal(second.nextCursor, null);
  apiMode = 'limited';
  assert.equal((await request('/api/x/following', { connection: connector.connection })).status, 429);
  apiMode = 'billing';
  const billing = await request('/api/x/following', { connection: connector.connection });
  assert.equal(billing.status, 402);
  const billingError = await billing.json();
  assert.equal(billingError.code, 'x_credits_required'); assert.equal(billingError.upstreamStatus, 402);
  assert.match(billingError.error, /크레딧/);
  apiMode = 'forbidden';
  const forbidden = await request('/api/x/following', { connection: connector.connection });
  assert.equal(forbidden.status, 403);
  const forbiddenError = await forbidden.json();
  assert.equal(forbiddenError.code, 'x_access_forbidden'); assert.equal(forbiddenError.upstreamStatus, 403);
  assert.match(forbiddenError.error, /이용 권한/); assert.doesNotMatch(JSON.stringify(forbiddenError), /크레딧|잔액|private-account-diagnostic/);
  apiMode = 'missing-scope';
  assert.equal((await request('/api/x/connect', { code: 'code', verifier: pending.verifier })).status, 403);
  apiMode = 'ok';
  for (const table of ['feeds', 'articles', 'subscriptions', 'folders']) assert.equal((await db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first()).n, 0, '팔로우 조회만으로 구독하지 않는다.');

  const preview = await (await request('/api/discover/preview', { url: '@NASA' })).json();
  assert.equal(preview.feed.xmlUrl, 'https://x.com/nasa');
  assert.equal(preview.articles[0].url, 'https://x.com/nasa/status/2000000000000000001');
  assert.equal(preview.articles.length, 1);
  assert.equal(preview.articles[0].publishedAt, '2026-11-02T10:00:00.000Z');
  assert.equal(rssCalls.length, 1);
  // X 글 화면에서 누른 프로필: 그 계정 최근 글을 본문과 함께 돌려주고, 아무것도 구독하지 않는다.
  const profile = await (await request('/api/x-profile', { url: 'https://x.com/NASA' })).json();
  assert.equal(profile.feed.htmlUrl, 'https://x.com/nasa');
  assert.equal(profile.articles[0].url, 'https://x.com/nasa/status/2000000000000000001');
  assert.equal(typeof profile.articles[0].contentHtml, 'string');
  assert.equal(rssCalls.length, 1, '프로필 화면은 미리보기와 같은 공개 피드 캐시를 쓴다.');
  // 프로필 머리: 미러 계정 페이지의 배경·사진·소개·위치·웹사이트·가입일·숫자를 X 주소로 바꿔 돌려준다.
  assert.deepEqual(profile.profile, {
    name: 'NASA', username: 'nasa', verified: true,
    avatar: 'https://pbs.twimg.com/profile_images/1/me_400x400.jpg', banner: 'https://pbs.twimg.com/profile_banners/1/1500x500',
    bio: 'Exploring the universe.\nFollow @NASA_Astronauts https://nasa.gov', location: 'Pale Blue Dot',
    website: { href: 'https://www.nasa.gov/', label: 'nasa.gov' }, joinedAt: '2007-12-08T00:00:00.000Z',
    stats: { posts: 72301, following: 176, followers: 89123456, likes: 16000 },
  });
  assert.equal(profileCalls.length, 1);
  await request('/api/x-profile', { url: 'https://x.com/nasa' });
  assert.equal(profileCalls.length, 1, '프로필 칸은 잠시 기억해 미러를 다시 부르지 않는다.');
  assert.equal((await request('/api/x-profile', { url: 'https://example.com/NASA' })).status, 400);
  for (const table of ['feeds', 'articles', 'subscriptions']) assert.equal((await db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first()).n, 0, '프로필을 보기만 해서는 구독하지 않는다.');
  const selectedItem = { title: 'NASA (@NASA)', xmlUrl: 'https://twitter.com/NASA', htmlUrl: 'https://x.com/NASA', folderName: 'X' };
  assert.equal((await (await request('/api/opml/import', { item: selectedItem })).json()).status, 'imported');
  assert.equal((await (await request('/api/opml/import', { item: selectedItem })).json()).status, 'existing');
  assert.equal(rssCalls.length, 1, '미리보기와 구독은 짧은 공개 피드 캐시를 공유한다.');
  const row = await db.prepare('SELECT guid,url,content_html,thumbnail_url,published_at FROM articles LIMIT 1').first();
  assert.equal(row.guid, 'x:2000000000000000001');
  assert.equal(row.thumbnail_url, 'https://pbs.twimg.com/media/photo.jpg');
  assert.ok(!row.content_html.includes('nitter'), '속성뿐 아니라 글자로 적힌 미러 주소도 X 주소로 바꾼다.');
  assert.ok(row.content_html.includes('>https://x.com/quoted/status/1999<'));
  assert.equal((await db.prepare("SELECT favicon_url FROM feeds WHERE xml_url='https://x.com/nasa'").first()).favicon_url, 'https://pbs.twimg.com/profile_images/123/avatar.jpg', 'X 계정 아이콘은 프로필 사진이다.');
  assert.ok(!row.content_html.includes('&amp;amp;'));
  const { loadStoredFeed } = await vite.ssrLoadModule('/src/server/feedLoader.ts');
  const feed = await db.prepare('SELECT id,xml_url FROM feeds LIMIT 1').first();
  assert.equal((await loadStoredFeed(env, feed)).articles.length, 1);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM subscriptions').first()).n, 1);

  // X 계정들은 본문 보기를 함께 쓴다. X가 아닌 피드와 다른 회원의 선택은 건드리지 않는다.
  const xImport = async (name) => (await (await request('/api/opml/import', { item: { title: name, xmlUrl: `https://x.com/${name}`, htmlUrl: null, folderName: 'X' } })).json()).status;
  assert.equal(await xImport('second'), 'imported');
  const { upsertFeedAndArticles } = await vite.ssrLoadModule('/src/server/seedService.ts');
  const plain = (await upsertFeedAndArticles(db, { title: 'Plain', xmlUrl: 'https://plain.example.test/feed', htmlUrl: 'https://plain.example.test', description: '', faviconUrl: null, articles: [] })).feedId;
  const ownerId = (await db.prepare("SELECT id FROM users WHERE email='x-import@example.test'").first()).id;
  const otherId = (await db.prepare("SELECT id FROM users WHERE email='x-other@example.test'").first()).id;
  const subscribe = (userId, feedId) => db.prepare('INSERT INTO subscriptions(id,user_id,feed_id,folder_id,created_at) VALUES(?,?,?,?,?)').bind(`sub-${userId}-${feedId}`, userId, feedId, null, new Date().toISOString()).run();
  await subscribe(ownerId, plain); await subscribe(otherId, feed.id);
  const views = async (auth = token) => Object.fromEntries((await (await request('/api/bootstrap', null, auth)).json()).subscriptions.map((sub) => [sub.xml_url, sub.view_mode ?? null]));
  const putView = async (feedId, body, auth = token) => (await app.request(`/api/feeds/${feedId}/view-mode`, { method: 'PUT', headers: { authorization: `Bearer ${auth}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, env)).json();
  const secondFeed = (await db.prepare("SELECT id FROM feeds WHERE xml_url='https://x.com/second'").first()).id;
  const xChange = await putView(feed.id, { viewMode: 'web' });
  assert.deepEqual([xChange.viewMode, [...xChange.feedIds].sort()], ['web', [feed.id, secondFeed].sort()]);
  assert.deepEqual(await views(), { 'https://x.com/nasa': 'web', 'https://x.com/second': 'web', 'https://plain.example.test/feed': null }, '한 X 계정의 보기가 모든 X 계정에 적용되고 다른 피드는 그대로다.');
  assert.deepEqual(await views(other), { 'https://x.com/nasa': null }, '다른 회원의 보기는 바뀌지 않는다.');
  assert.equal((await putView(plain, { viewMode: 'reader' })).feedIds, undefined);
  assert.equal((await views())['https://x.com/second'], 'web', 'X가 아닌 피드의 보기는 그 피드에만 적용된다.');
  assert.equal(await xImport('third'), 'imported');
  assert.equal((await views())['https://x.com/third'], 'web', '새로 구독한 X 계정은 X 계정에 고른 보기를 이어받는다.');
  await putView(secondFeed, { viewMode: 'reader' });
  assert.deepEqual(new Set(Object.entries(await views()).filter(([url]) => url.startsWith('https://x.com/')).map(([, view]) => view)), new Set(['reader']));
  await db.prepare("DELETE FROM feed_view_modes WHERE feed_id=?").bind(secondFeed).run();
  assert.equal((await putView(secondFeed, { viewMode: 'feed', onlyIfUnset: true })).feedIds, undefined);
  assert.deepEqual([(await views())['https://x.com/second'], (await views())['https://x.com/nasa']], ['feed', 'reader'], '빈 보기를 채우는 저장은 그 계정에만 적용된다.');
  await db.prepare("DELETE FROM subscriptions WHERE feed_id IN (?,?) OR user_id=?").bind(secondFeed, plain, otherId).run();
  await db.prepare("DELETE FROM subscriptions WHERE feed_id=(SELECT id FROM feeds WHERE xml_url='https://x.com/third')").run();
  // X 글의 웹 보기: 공개 미러의 글 페이지로 글과 댓글을 담은 안전한 사본을 만든다.
  const articleId = (await db.prepare("SELECT id FROM articles WHERE url='https://x.com/nasa/status/2000000000000000001'").first()).id;
  const pageCalls = () => rssCalls.filter(({ url }) => url.pathname.includes('/status/')).length;
  const threadCopy = await (await request(`/api/articles/${articleId}/web-copy`)).json();
  assert.equal(threadCopy.thread, true); assert.equal(threadCopy.url, 'https://x.com/nasa/status/2000000000000000001');
  const copyHtml = threadCopy.html;
  for (const text of ['Main &lt;b&gt;Name', 'Main text &lt;script&gt;x&lt;/script&gt;', 'Quoted text', 'First reply', 'Nested reply', '댓글 2', '좋아요 1,099', '댓글 더 보기', 'X에서 열기']) assert.ok(copyHtml.includes(text), text);
  for (const url of ['https://pbs.twimg.com/profile_images/1/me_bigger.jpg', 'https://pbs.twimg.com/media/photo.jpg', 'https://pbs.twimg.com/media/photo.jpg?name=small', 'https://abs.twimg.com/sticky/default.png', 'https://video.twimg.com/tweet_video/gif.mp4', 'https://pbs.twimg.com/tweet_video_thumb/gif.jpg', 'https://x.com/search?q=%23tag', 'https://x.com/quoted/status/1999', 'https://x.com/fan/status/2000000000000000002', 'https://example.test/a']) assert.ok(copyHtml.includes(`"${url}"`), url);
  assert.doesNotMatch(copyHtml, /<script|onclick|onerror|javascript:|\/pic\/|nitter|Preferences|#m"/i, '스크립트·이벤트·미러 주소·미러 화면 요소를 남기지 않는다.');
  assert.match(copyHtml, /<base href="https:\/\/x\.com\/nasa\/status\/2000000000000000001" target="_blank">/);
  assert.equal(copyHtml.match(/class="post reply"/g).length, 2);
  // 처음 화면(원글)의 그림은 바로 받고 댓글 그림만 늦게 받는다. 늦게 받는 그림은 문서의 load를 기다리지 않아,
  // 미리보기를 걷어 낸 뒤 아바타와 사진이 비었다가 채워지며 깜빡였다.
  const mainPart = copyHtml.slice(copyHtml.indexOf('<article class="post main">'), copyHtml.indexOf('<section class="replies">'));
  assert.match(mainPart, /<img class="avatar" src="[^"]+" alt="">/); assert.match(mainPart, /<a class="photo" [^>]+><img src="[^"]+" alt="">/);
  assert.doesNotMatch(mainPart, /loading="lazy"/, 'the first screen does not wait to load its pictures');
  const { document: thread } = parseHTML(copyHtml);
  for (const [selector, handle] of [['.post.main > .avatar-link', 'nasa'], ['.post.main .who > a:first-child', 'nasa'], ['.post.reply > .avatar-link', 'fan'], ['.post.reply .who > a:first-child', 'fan'], ['.quote .who a', 'quoted']]) {
    const profile = thread.querySelector(selector);
    assert.equal(profile?.getAttribute('href'), `https://x.com/${handle}`);
    assert.equal(profile?.getAttribute('target'), '_blank');
    assert.equal(profile?.getAttribute('rel'), 'noopener noreferrer');
  }
  assert.equal(thread.querySelector('.post.reply .avatar')?.getAttribute('loading'), 'lazy');
  // 인용 글 본문의 링크는 글자로 둬서 프로필 링크와 글 링크가 겹치지 않게 한다.
  assert.match(copyHtml, /<a class="quote-post" href="https:\/\/x\.com\/quoted\/status\/1999">(?:(?!<a |<\/a>)[\s\S])*<span class="link">@HSBC<\/span>’s rest of quote<\/span><\/a><div class="media">/);
  assert.ok(copyHtml.includes('data-hls-src="https://video.twimg.com/amplify_video/99/pl/movie.m3u8?tag=1"'));
  assert.ok(copyHtml.includes('controls preload="none" playsinline'));
  assert.ok(copyHtml.includes((await vite.ssrLoadModule('/src/shared/xThreadStyle.ts')).X_THREAD_MARK), '지금 방식의 사본이라는 표시를 단다.');
  const quotedPath = `/api/articles/${articleId}/x-post?url=${encodeURIComponent('https://x.com/quoted/status/1999')}`;
  assert.equal((await request(quotedPath)).status, 200);
  assert.equal((await request(quotedPath, null, other)).status, 404);
  assert.equal((await request(`/api/articles/${articleId}/x-post?url=${encodeURIComponent('http://127.0.0.1/private')}`)).status, 400);
  const { xVideoSource, xVideoHtml } = await vite.ssrLoadModule('/src/shared/xMedia.ts');
  for (const unsafe of ['http://video.twimg.com/a.mp4', 'https://evil.test/a.mp4', 'https://video.twimg.com@evil.test/a.mp4', 'https://video.twimg.com:444/a.mp4', 'https://video.twimg.com/a.html', 'javascript:alert(1)']) assert.equal(xVideoSource(unsafe), null);
  assert.match(xVideoHtml('https://video.twimg.com/vid/a.mp4', null, 'https://x.com/a/status/1'), /controls preload="none" playsinline/);

  // 글 페이지에 봇 확인을 거는 경로는 우회하지 않고 다른 경로를 쓴 뒤 한동안 부르지 않는다.
  pageMode = 'challenge';
  const { fetchXThread } = await vite.ssrLoadModule('/src/server/xThread.ts');
  let pagesBefore = pageCalls();
  assert.equal((await fetchXThread('https://x.com/nasa/status/2000000000000000004')).thread, true);
  assert.equal(pageCalls(), pagesBefore + 2);
  pagesBefore = pageCalls();
  await fetchXThread('https://x.com/nasa/status/2000000000000000005');
  assert.deepEqual(rssCalls.slice(-1).map(({ url }) => url.hostname), ['nitterts.pages.dev']);
  assert.equal(pageCalls(), pagesBefore + 1, '봇 확인을 건 경로의 글 페이지는 다시 부르지 않는다.');
  pageMode = 'missing';
  // 받지 못하면 미러마다 이유를 Workers 로그에 남긴다.
  const warned = [], quietWarn = console.warn; console.warn = (message) => warned.push(String(message));
  try { await assert.rejects(fetchXThread('https://x.com/nasa/status/2000000000000000006')); } finally { console.warn = quietWarn; }
  assert.deepEqual(warned, ['X 글 페이지 실패: nasa/2000000000000000006 — nitterts.pages.dev 글 없음 안내, ruf.st 글 없음 안내, nitter.mie.foundation 봇 확인으로 건너뜀']);
  pageMode = 'ok'; pagesBefore = pageCalls();
  await fetchXThread('https://x.com/nasa/status/2000000000000000007');
  assert.equal(pageCalls(), pagesBefore + 1, '지워진 글 안내는 그 경로를 쉬게 하지 않는다.');
  // 봇 확인 화면을 준 경로도 10분 뒤에는 다시 본다. 이 기억은 Worker 인스턴스마다 따로라 오래 두면 인스턴스마다 결과가 갈린다.
  const pagelessNow = Date.now; Date.now = () => pagelessNow() + 11 * 60_000;
  try {
    pagesBefore = pageCalls();
    await fetchXThread('https://x.com/nasa/status/2000000000000000012');
    assert.equal(pageCalls(), pagesBefore + 1); assert.deepEqual(rssCalls.slice(-1).map(({ url }) => url.hostname), ['nitter.mie.foundation'], 'the mirror is tried first again after ten minutes');
  } finally { Date.now = pagelessNow; }
  await assert.rejects(fetchXThread('https://x.com/nasa'), /X 글 주소/);
  // 인용한 글의 글쓴이 사진도 넣는다.
  assert.equal(thread.querySelector('.quote .who a img.mini')?.getAttribute('src'), 'https://pbs.twimg.com/profile_images/q/quoted_mini.jpg');
  // 인용 글에도 날짜를 둔다(사용자 요청).
  assert.equal(thread.querySelector('.quote .who time')?.textContent, 'Nov 1');
  assert.equal(thread.querySelector('.quote .who time')?.getAttribute('title'), 'Nov 1, 2026 · 9:00 AM UTC');
  // 답글인데 미러가 원글을 못 불러오면 다른 미러를 보고, 그래도 없으면 안내를 단 사본을 저장하지 말라고 알린다.
  const parentNow = Date.now; Date.now = () => parentNow() + 2 * 3600_000;
  try {
    pageMode = 'orphan-one'; pagesBefore = pageCalls();
    const whole = await fetchXThread('https://x.com/nasa/status/2000000000000000008', null, undefined, 'R to @parent: A reply');
    assert.equal(whole.partial, undefined); assert.equal(pageCalls(), pagesBefore + 2, '원글이 빠지면 다른 미러를 한 번 더 본다.');
    assert.match(whole.html, /<article class="post before">[\s\S]*Parent text[\s\S]*<article class="post main">/); assert.doesNotMatch(whole.html, /earlier replies/);
    pageMode = 'orphan';
    const orphan = await fetchXThread('https://x.com/nasa/status/2000000000000000009', null, undefined, 'R to @parent: A reply');
    assert.equal(orphan.partial, true); assert.match(orphan.html, /parent-missing/); assert.doesNotMatch(orphan.html, /class="post before"/);
    pageMode = 'unavailable-parent';
    const linkedReply = await fetchXThread('https://x.com/nasa/status/2000000000000000009');
    assert.equal(linkedReply.partial, true, 'RSS 제목이 없는 인용글 화면에서도 앞 글이 보이지 않는다는 표시를 읽는다.');
    pageMode = 'profile-mention'; pagesBefore = pageCalls();
    const mention = await fetchXThread('https://x.com/tonymargarit/status/2125328654737805646', null, undefined, '@Gemini once again leading the charge');
    const mentionDocument = parseHTML(mention.html).document;
    assert.equal(mention.partial, undefined);
    assert.equal(pageCalls(), pagesBefore + 1, '계정 멘션만 있으면 다른 미러를 기다리지 않는다.');
    assert.equal(mentionDocument.querySelector('.post.main .replying, .parent-missing'), null);
    assert.equal(mentionDocument.querySelector('.post.main .text a')?.getAttribute('href'), 'https://x.com/Gemini');
    assert.ok(mentionDocument.querySelector('.post.main .quote-post'));
    // nitterts는 글의 링크 카드를 빼고 보낸다. 그 미러로 받은 글은 링크 페이지의 대표 정보로 카드를 만든다. 카드를 주는 미러에서는 링크 페이지를 받지 않는다.
    pageMode = 'cardless-link';
    const withCard = parseHTML((await fetchXThread('https://x.com/ZakuraZcash/status/2128393029845450819')).html).document;
    assert.equal(linkPageCalls, 0, '카드를 주는 미러의 글은 링크 페이지를 받지 않는다');
    assert.equal(withCard.querySelector('.post.main .card'), null);
    pageMode = 'mie-down-cardless';
    const filled = parseHTML((await fetchXThread('https://x.com/ZakuraZcash/status/2128393029845450819')).html).document.querySelector('.post.main a.card');
    assert.equal(linkPageCalls, 1);
    assert.deepEqual([filled?.getAttribute('href'), filled?.querySelector('img')?.getAttribute('src'), filled?.querySelector('strong')?.textContent, filled?.querySelector('small')?.textContent, filled?.querySelector('em')?.textContent],
      ['https://bonsai.example.test/', 'https://bonsai.example.test/social.png', 'Bonsai: A post-quantum signature', "Zakura's SPHINCS & SHA-2 signatures.", 'bonsai.example.test']);
    pageMode = 'quote-no-media';
    const withQuoteCard = await fetchXThread('https://x.com/sama/status/2111130577789493706', '<p>Very happy to see this from Nick!</p><hr/><blockquote><b>Nick (@nickcammarata)</b><p><a href="https://already-clean.goodfire.com/"><img src="https://pbs.twimg.com/card_img/2115826775871668224/FxVmcikG?format=jpg&amp;name=800x419" /></a></p></blockquote>');
    assert.match(withQuoteCard.html, /<div class="quote">[\s\S]*<a class="photo" href="https:\/\/pbs\.twimg\.com\/card_img\/2115826775871668224\/FxVmcikG\?format=jpg&amp;name=800x419"><img src="https:\/\/pbs\.twimg\.com\/card_img\/2115826775871668224\/FxVmcikG\?format=jpg&amp;name=800x419"/, '미러 글 페이지에서 빠진 인용 글 카드 이미지는 RSS 본문에서 채운다.');
    // 인용한 글이 X 아티클이면 미러 글 페이지의 인용 상자에 본문이 없다. "인용 글 열기" 대신 RSS 본문의 인용 글을 보여 준다.
    pageMode = 'quote-article';
    const articleFeed = '<p>main</p><hr/><blockquote><b>Quoted (@quoted)</b><p>This is a preview of the Year Ahead.<br/><br/>Are quantum fears <i>overrated</i>?</p><footer>— <cite><a href="https://x.com/quoted/status/1999">https://x.com/quoted/status/1999</a></cite></footer></blockquote>';
    const articleQuote = parseHTML((await fetchXThread('https://x.com/sama/status/2111130577789493707', articleFeed)).html).document.querySelector('.post.main .quote .text');
    assert.equal(articleQuote?.innerHTML, 'This is a preview of the Year Ahead.<br><br>Are quantum fears overrated?');
    const otherQuote = parseHTML((await fetchXThread('https://x.com/sama/status/2111130577789493708', articleFeed.replace('quoted/status/1999', 'someone/status/42'))).html).document.querySelector('.post.main .quote .text');
    assert.equal(otherQuote?.textContent, '인용 글 열기', '다른 글을 인용한 RSS 본문은 쓰지 않는다.');
    // 다른 글을 열 때 계정 RSS는 인용 상자가 빌 때만 받는다(미러 요청 한도를 아낀다).
    let loads = 0;
    const loader = async () => { loads++; return articleFeed; };
    const loaded = parseHTML((await fetchXThread('https://x.com/sama/status/2111130577789493711', null, undefined, undefined, loader)).html).document.querySelector('.post.main .quote .text');
    assert.equal(loaded?.innerHTML, 'This is a preview of the Year Ahead.<br><br>Are quantum fears overrated?');
    assert.equal(loads, 1);
    pageMode = 'ok';
    await fetchXThread('https://x.com/sama/status/2111130577789493712', null, undefined, undefined, loader);
    assert.equal(loads, 1, '인용 본문이 있으면 RSS를 받지 않는다.');
    pageMode = 'quote-article';
    // 이 글이 X 아티클이면 카드 대신 미러 아티클 페이지의 본문을 펼친다(앱 안에서 아티클을 읽는다).
    pageMode = 'article';
    const articleCopy = await fetchXThread('https://x.com/writer/status/2111130577789493709');
    const articleDoc = parseHTML(articleCopy.html).document;
    // 요약은 펼친 아티클 본문도 읽는다(글 칸이 비어 "요약할 X 대화를 가져오지 못했어요"가 났다).
    const { xThreadSummaryPosts } = await vite.ssrLoadModule('/src/server/xThread.ts');
    const { summaryText } = await vite.ssrLoadModule('/src/server/aiSummarizer.ts');
    const summaryBody = summaryText(xThreadSummaryPosts(articleCopy.html).find((item) => item.kind === 'selected').body);
    assert.match(summaryBody, /\nChoose Your Fighter\nPreview of the report with a link\nSection\nOne\nTwo\nQuoted line$/);
    const xArticle = articleDoc.querySelector('.post.main .x-article');
    assert.ok(xArticle, 'X 아티클 본문을 펼친다.');
    assert.equal(articleDoc.querySelector('.post.main .card'), null, '펼쳤으면 카드는 두지 않는다.');
    assert.equal(xArticle.querySelector('h2')?.textContent, 'Choose Your Fighter');
    assert.equal(xArticle.querySelector('h3')?.textContent, 'Section');
    assert.deepEqual([...xArticle.querySelectorAll('ol li')].map((item) => item.textContent), ['One', 'Two']);
    assert.equal(xArticle.querySelector('p a')?.getAttribute('href'), 'https://delphidigital.io/');
    assert.equal(xArticle.querySelector('blockquote')?.textContent, 'Quoted line');
    assert.deepEqual([...xArticle.querySelectorAll('.photo img')].map((image) => image.getAttribute('src')), ['https://pbs.twimg.com/media/cover.jpg?name=medium', 'https://pbs.twimg.com/media/chart.jpg?name=medium&format=webp']);
    assert.doesNotMatch(xArticle.outerHTML, /script|onclick|Writer|tweet-stat/, '스크립트·이벤트 속성·글쓴이 칸·숫자는 넣지 않는다.');
    pageMode = 'quote-no-media';
    const { fullXPhotoUrl } = await vite.ssrLoadModule('/src/client/xPostFrame.ts');
    // 작성자·멘션 프로필을 누르면 프레임이 직접 열지 않고 앱에 알린다(앱이 그린 프로필 화면으로 연다).
    {
      const { xFrameTools } = await vite.ssrLoadModule('/src/client/xPostFrame.ts');
      const { X_THREAD_MARK: mark } = await vite.ssrLoadModule('/src/shared/xThreadStyle.ts');
      const hadLocation = 'location' in globalThis; const savedLocation = globalThis.location;
      globalThis.location = { origin: 'https://feedex.test' };
      const tools = xFrameTools(`${mark}<main></main>`);
      if (hadLocation) globalThis.location = savedLocation; else delete globalThis.location;
      const clickScript = [...tools.matchAll(/<script nonce="sfeed-scroll">([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((code) => code.includes("addEventListener('click'"));
      assert.ok(clickScript, '프레임 클릭 스크립트가 있다.');
      const click = (href, extra = {}) => {
        const handlers = {}; const sent = []; let prevented = false;
        new Function('addEventListener', 'parent', clickScript)((type, fn) => { handlers[type] = fn; }, { postMessage: (data) => sent.push(data) });
        const anchor = { href, hasAttribute: (name) => Boolean(extra[name]), matches: () => false, closest: (sel) => sel === 'a[href]' ? anchor : null };
        handlers.click({ button: 0, target: { closest: (sel) => sel === 'a[href]' ? anchor : null }, preventDefault: () => { prevented = true; } });
        return { sent, prevented };
      };
      const avatar = click('https://x.com/eastdakota');
      assert.equal(avatar.prevented, true, '프로필 링크는 x.com으로 가지 않는다.');
      assert.deepEqual(avatar.sent, [{ sfeedXProfile: 'https://x.com/eastdakota' }]);
      assert.deepEqual(click('https://twitter.com/Gemini/').sent, [{ sfeedXProfile: 'https://twitter.com/Gemini/' }]);
      const post = click('https://x.com/eastdakota/status/123');
      assert.equal(post.sent[0]?.sfeedXPost, 'https://x.com/eastdakota/status/123', '글 링크는 그대로 글을 연다.');
      assert.deepEqual(click('https://x.com/eastdakota', { 'data-x-external': true }).sent, [], 'X에서 열기 링크는 가로채지 않는다.');
      assert.deepEqual(click('https://example.com/eastdakota').sent, [], '다른 사이트 링크는 가로채지 않는다.');
      // 댓글은 링크가 아닌 곳(본문·빈 곳)을 눌러도 그 댓글을 연다. 본문 글은 불러오는 동안 미리 보여 줄 글자로 넘긴다.
      {
        const tap = ({ selected = '', inMedia = false, main = false } = {}) => {
          const handlers = {}; const sent = [];
          const savedSelection = globalThis.getSelection; globalThis.getSelection = () => selected;
          new Function('addEventListener', 'parent', clickScript)((type, fn) => { handlers[type] = fn; }, { postMessage: (data) => sent.push(data) });
          const node = (text) => ({ innerText: text });
          const who = { querySelector: (sel) => sel === 'b' ? node('Agent J') : sel === 'span' ? node('@mib_jay') : null };
          const reply = { querySelectorAll: (sel) => sel === '.body > .who a[href]' ? [{ href: 'https://x.com/mib_jay' }, { href: 'https://x.com/mib_jay/status/555#m' }] : [], querySelector: (sel) => sel === '.body > .who' ? who : sel === '.body > .text' ? node('The exchanges are manipulating') : null };
          handlers.click({ button: 0, target: { closest: (sel) => sel === 'article.post:not(.main)' ? (main ? null : reply) : sel === 'video,audio,button,.media,.quote' && inMedia ? {} : null }, preventDefault: () => {} });
          globalThis.getSelection = savedSelection;
          return sent;
        };
        assert.deepEqual(tap(), [{ sfeedXPost: 'https://x.com/mib_jay/status/555', quoteText: 'The exchanges are manipulating', quoteName: 'Agent J', quoteHandle: 'mib_jay' }], '댓글 본문을 누르면 그 댓글을 연다.');
        assert.deepEqual(tap({ selected: 'manipulating' }), [], '글자를 고르는 중이면 열지 않는다.');
        assert.deepEqual(tap({ inMedia: true }), [], '영상·사진·인용 칸은 그 칸의 동작을 따른다.');
        assert.deepEqual(tap({ main: true }), [], '보고 있는 글은 다시 열지 않는다.');
      }
      // 아티클 카드는 카드를 단 글의 글쓴이를 함께 넘긴다(불러오는 동안 "@i"가 아니라 글쓴이를 보여 준다).
      {
        const handlers = {}; const sent = [];
        new Function('addEventListener', 'parent', clickScript)((type, fn) => { handlers[type] = fn; }, { postMessage: (data) => sent.push(data) });
        const node = (text) => ({ innerText: text });
        const who = { querySelector: (sel) => sel === 'b' ? node('ceteris') : sel === 'span' ? node('@ceterispar1bus') : null };
        const post = { querySelector: (sel) => sel === '.body > .who' ? who : null };
        const anchor = { href: 'https://x.com/i/article/2128643585834729945', hasAttribute: () => false, matches: (sel) => sel === 'a.card', querySelector: (sel) => sel === 'strong' ? node('Choose Your Fighter') : null, closest: (sel) => sel === 'a[href]' ? anchor : sel === 'article.post' ? post : null };
        handlers.click({ button: 0, target: { closest: (sel) => sel === 'a[href]' ? anchor : null }, preventDefault() {} });
        assert.deepEqual(sent, [{ sfeedXArticle: 'https://x.com/i/article/2128643585834729945', card: true, quoteText: 'Choose Your Fighter', quoteName: 'ceteris', quoteHandle: 'ceterispar1bus' }]);
      }
    }
    assert.equal(fullXPhotoUrl('https://pbs.twimg.com/media/photo.jpg?name=small'), 'https://pbs.twimg.com/media/photo.jpg?name=large');
    assert.equal(fullXPhotoUrl('https://pbs.twimg.com/card_img/2115/FxV?format=jpg&name=800x419'), 'https://pbs.twimg.com/card_img/2115/FxV?format=jpg&name=800x419');
    pageMode = 'card-refresh';
    await db.prepare('UPDATE articles SET content_html = ?, thumbnail_url = ? WHERE id = ?').bind('<p>hark.com</p><hr/><b>Link</b><br><a href="https://hark.com/"><img src="https://pbs.twimg.com/card_img/2115225694108307456/0Ao18i-d?format=jpg&amp;name=800x419" /><br><b>Hark</b></a>', 'https://pbs.twimg.com/card_img/2115225694108307456/0Ao18i-d?format=jpg&name=800x419', articleId).run();
    const refreshedThumb = await (await request(`/api/articles/${articleId}/thumbnail`, { refresh: true })).json();
    assert.equal(refreshedThumb.thumbnailUrl, 'https://pbs.twimg.com/card_img/2117762426506768385/JUwJy2wG?format=jpg&name=800x419');
    assert.match(refreshedThumb.contentHtml, /https:\/\/pbs\.twimg\.com\/card_img\/2117762426506768385\/JUwJy2wG\?format=jpg&amp;name=800x419/);
    // 글 페이지를 주지 못한 미러는 잠시 뒤로 미뤄, 다음 글은 되는 미러에서 바로 받는다(느린 미러에 8초를 쓰지 않는다).
    pageMode = 'mie-down'; pagesBefore = pageCalls();
    assert.equal((await fetchXThread('https://x.com/nasa/status/2000000000000000013')).thread, true);
    assert.equal(pageCalls(), pagesBefore + 2);
    pagesBefore = pageCalls();
    await fetchXThread('https://x.com/nasa/status/2000000000000000014');
    assert.equal(pageCalls(), pagesBefore + 1, 'the mirror that just failed is not asked first');
    assert.deepEqual(rssCalls.slice(-1).map(({ url }) => url.hostname), ['nitterts.pages.dev']);
    const missNow = Date.now; Date.now = () => missNow() + 11 * 60_000;
    try {
      pageMode = 'ok'; pagesBefore = pageCalls();
      await fetchXThread('https://x.com/nasa/status/2000000000000000015');
      assert.deepEqual(rssCalls.slice(-1).map(({ url }) => url.hostname), ['nitter.mie.foundation'], 'the usual order returns after ten minutes');
    } finally { Date.now = missNow; }
  } finally { Date.now = parentNow; pageMode = 'ok'; }
  // X 대화를 처음에 받지 못하면 한 번만 다시 보고 포기하지 않는다(그러면 '다시 시도'를 눌러야 열렸다).
  const drawerSource = readFileSync('src/components/ArticleDrawer.tsx', 'utf8');
  assert.match(drawerSource, /const X_RETRY_DELAYS = \[1500, 4000, 8000\];/);
  assert.match(drawerSource, /const delay = X_RETRY_DELAYS\[attempt\];[\s\S]{0,400}if \(delay !== undefined\) xRetry = setTimeout\(\(\) => void loadThread\(attempt \+ 1\), delay\);[\s\S]{0,40}await loadThread\(0\);/, 'the thread is asked again several times while the preview stays');
  // X 타임라인: X 폴더 판단, 실제 미러 RSS 모양의 글 해석, 목록 그리기.
  const { DOMParser } = await import('linkedom');
  const { xFolderIds, parseXPost, xFeedAccount, xTime } = await vite.ssrLoadModule('/src/client/xTimeline.ts');
  const subs = [['x1', 'fx', 'https://x.com/nasa'], ['x2', 'fx', 'https://x.com/coindesk'], ['m1', 'mixed', 'https://x.com/a'], ['m2', 'mixed', 'https://news.example.test/feed'], ['n1', null, 'https://x.com/b']].map(([id, folder_id, xml_url]) => ({ id, feed_id: id, folder_id, xml_url }));
  assert.deepEqual([...xFolderIds([{ id: 'fx' }, { id: 'mixed' }, { id: 'empty' }], subs)], ['fx'], '모든 피드가 X 계정인 폴더만 X 폴더다.');
  assert.deepEqual(xFeedAccount({ feed_title: 'Nous Research (@NousResearch)', feed_html_url: null }), { name: 'Nous Research', handle: 'NousResearch' });
  assert.deepEqual(xFeedAccount({ feed_title: 'NASA / @NASA', feed_html_url: 'https://x.com/nasa' }), { name: 'NASA', handle: 'NASA' });
  const base = { id: 'a', feed_id: 'f', feed_title: 'Nous Research (@NousResearch)', feed_favicon: 'https://pbs.twimg.com/profile_images/1/me.jpg', feed_html_url: 'https://x.com/nousresearch', published_at: '2026-11-02T18:42:00Z', is_read: false, is_saved: false };
  const parse = (fields) => parseXPost({ ...base, ...fields }, DOMParser);
  const quoted = parse({ title: '> hermes migrate grok-bot', url: 'https://x.com/NousResearch/status/2117326444669857941', content_html: '<p>&gt; hermes migrate grok-bot</p>\n<hr/>\n<blockquote>\n<b>Elon Musk (@elonmusk)</b>\n<p>\n<p>The cost of serving Grok Bot was unsustainably high relative to revenue</p>\n\n</p>\n<footer>\n— <cite><a href="https://x.com/elonmusk/status/2116992258520064397">https://x.com/elonmusk/status/2116992258520064397</a>\n</footer>\n</blockquote>' });
  assert.deepEqual([quoted.name, quoted.handle, quoted.avatar, quoted.text, quoted.repostedBy, quoted.media.length, quoted.card], ['Nous Research', 'NousResearch', 'https://pbs.twimg.com/profile_images/1/me.jpg', '> hermes migrate grok-bot', null, 0, null]);
  assert.deepEqual(quoted.quote, { name: 'Elon Musk', handle: 'elonmusk', text: 'The cost of serving Grok Bot was unsustainably high relative to revenue', href: 'https://x.com/elonmusk/status/2116992258520064397', media: [] });
  // 인용 글에 링크 카드가 있으면 미러가 '<b>Link</b>' 뒤에 카드 설명을 <p>로 붙인다. 그 설명은 인용 글 본문이 아니다.
  const quotedCard = parse({ title: 'Moving fast.', url: 'https://x.com/someone/status/2128400000000000000', content_html: '<p>Moving fast.</p>\n<hr/>\n<blockquote>\n<b>Zakura (@ZakuraZcash)</b>\n<p>\n<p>Zcash is rapidly transitioning to post-quantum.<br>\n<br>\n<a href="https://bonsai.zakura.com/">bonsai.zakura.com/</a></p>\n<hr/>\n<b>Link</b><br>\n<a href="https://bonsai.zakura.com/"><img src="https://pbs.twimg.com/card_img/1/a?format=png" /><br><b>Bonsai: A post-quantum signature</b></a>\n<p>Bonsai (ZPQ-SHA2-160): why a post-quantum signature for Zcash uses SHA-2.</p>\n</p>\n<footer>\n— <cite><a href="https://x.com/ZakuraZcash/status/2128393029845450819">x</a></cite>\n</footer>\n</blockquote>' });
  assert.equal(quotedCard.quote.text, 'Zcash is rapidly transitioning to post-quantum.\n\nbonsai.zakura.com/', '카드 설명은 인용 글 본문에 넣지 않는다');
  // 실제 미러 RSS 모양(2026-11-26): 글 없이 GIF만 올린 글은 제목이 'Gif'이고 GIF는 <video poster><source mp4>로 온다.
  const gifOnly = parse({ title: 'Gif', url: 'https://x.com/LynAldenContact/status/2125000000000000001', content_html: '<video poster="https://pbs.twimg.com/tweet_video_thumb/HX2Rp6jWsAA2jAc.jpg" controls=""><source src="https://video.twimg.com/tweet_video/HX2Rp6jWsAA2jAc.mp4" type="video/mp4"></video>\n<hr/>\n<blockquote>\n<b>Will (@WClemente)</b>\n<p>\n<p>Nice 👍</p>\n<img src="https://pbs.twimg.com/media/HX1j18QWoAAx65I.jpg" />\n</p>\n<footer>\n— <cite><a href="https://x.com/WClemente/status/2124964381335105894">x</a></cite>\n</footer>\n</blockquote>' });
  assert.deepEqual(gifOnly.media, [{ src: 'https://pbs.twimg.com/tweet_video_thumb/HX2Rp6jWsAA2jAc.jpg', video: false, gif: 'https://video.twimg.com/tweet_video/HX2Rp6jWsAA2jAc.mp4' }], 'GIF는 목록에서 재생할 mp4와 미리보기로 읽는다.');
  assert.equal(gifOnly.text, '', "글 없이 GIF만 올린 글은 'Gif' 낱말을 글로 보이지 않는다.");
  assert.deepEqual(gifOnly.quote.media.map((item) => item.src), ['https://pbs.twimg.com/media/HX1j18QWoAAx65I.jpg']);
  // 미러가 제목·본문을 비워 보낸 인용 글(원래 X 아티클 링크만 있던 글)은 기본 제목 'Untitled Article'을 글로 보이지 않는다.
  const untitled = parse({ title: 'Untitled Article', url: 'https://x.com/2xdog/status/2125021470275645757', content_html: '<hr/>\n<blockquote>\n<b>2xdog (@2xdog)</b>\n<p>\n<p>Another day another EA ruining the world</p>\n</p>\n<footer>\n— <cite><a href="https://x.com/2xdog/status/2123604010594894282">x</a></cite>\n</footer>\n</blockquote>' });
  assert.deepEqual([untitled.text, untitled.quote.text], ['', 'Another day another EA ruining the world']);
  assert.equal(parse({ title: 'Untitled Article', content_html: '' }).text, '');
  const withText = parse({ title: 'Gold and Bitcoin having an awful year together.', url: 'https://x.com/LynAldenContact/status/2125000000000000002', content_html: '<p>Gold and Bitcoin having an awful year together.</p>\n<video poster="https://pbs.twimg.com/tweet_video_thumb/HX2QSubXIAAuE6Y.jpg"><source src="https://video.twimg.com/tweet_video/HX2QSubXIAAuE6Y.mp4" type="video/mp4"></video>' });
  assert.deepEqual([withText.text, withText.media.length, Boolean(withText.media[0].gif)], ['Gold and Bitcoin having an awful year together.', 1, true]);
  // 실제 미러 RSS 모양: 인용한 글에 동영상이 붙어 있다.
  const quotedVideo = parse({ title: 'Agents can now shop for domain names.', url: 'https://x.com/brian_armstrong/status/2115224970188185624', content_html: '<p>Agents can now shop for domain names.</p>\n<hr/>\n<blockquote>\n<b>Coinbase Business (@CoinbaseBiz)</b>\n<p>\n<p>Agents can now buy domains on <a href="https://x.com/atomHQ" title="Atom.com">@atomHQ</a>. Powered by Coinbase Business.<br>\n<br>\nHere’s how ↓</p>\n<a href="https://x.com/CoinbaseBiz/status/2115114597850206608">\n<br>Video<br>\n  <img src="https://pbs.twimg.com/amplify_video_thumb/2115114341553086464/img/LLIHL6EoiajyxGwV.jpg" style="max-width:250px;" />\n</a>\n\n\n</p>\n<footer>\n— <cite><a href="https://x.com/CoinbaseBiz/status/2115114597850206608">https://x.com/CoinbaseBiz/status/2115114597850206608</a>\n</footer>\n</blockquote>' });
  assert.deepEqual([quotedVideo.media.length, quotedVideo.quote.handle, quotedVideo.quote.text, quotedVideo.quote.media], [0, 'CoinbaseBiz', 'Agents can now buy domains on @atomHQ. Powered by Coinbase Business.\n\nHere’s how ↓', [{ src: 'https://pbs.twimg.com/amplify_video_thumb/2115114341553086464/img/LLIHL6EoiajyxGwV.jpg', video: true }]], '인용한 글의 동영상은 인용 글 안에 둔다.');
  const repost = parse({ feed_title: 'NASA (@NASA)', title: 'RT by @NASA: If you are under 26', url: 'https://x.com/NASAAdmin/status/2117320385792475643', content_html: '<p>If you are under 26.<br>\n<br>\nHumanity has had a home in space. Video of it</p>\n<img src="https://pbs.twimg.com/media/HWI7q25XMAAJUFk.jpg" style="max-width:250px;" />' });
  assert.deepEqual([repost.name, repost.handle, repost.avatar, repost.repostedBy, repost.text], ['NASAAdmin', 'NASAAdmin', null, 'NASA', 'If you are under 26.\n\nHumanity has had a home in space. Video of it'], '재게시는 원래 글쓴이로 보이고, 원본 HTML의 줄바꿈 글자는 줄을 더하지 않는다.');
  assert.deepEqual(repost.media, [{ src: 'https://pbs.twimg.com/media/HWI7q25XMAAJUFk.jpg', video: false }], '글에 Video라는 낱말이 있어도 사진은 사진이다.');
  const video = parse({ title: 'Happy Halloween!', url: 'https://x.com/NousResearch/status/1', content_html: '<p>Happy Halloween!</p>\n<a href="https://x.com/NousResearch/status/1">\n<br>Video<br>\n  <img src="https://pbs.twimg.com/media/thumb.jpg" style="max-width:250px;" />\n</a>' });
  assert.deepEqual(video.media, [{ src: 'https://pbs.twimg.com/media/thumb.jpg', video: true }]);
  const reply = parse({ title: 'R to @NousResearch: github.com/NousResearch/herm…', url: 'https://x.com/NousResearch/status/2', content_html: '<p><a href="https://github.com/NousResearch/hermes-agent/pull/147724">github.com/NousResearch/herm…</a></p>\n<hr/>\n<b>Link</b><br>\n<a href="https://github.com/NousResearch/hermes-agent/pull/147724">\n<img src="https://pbs.twimg.com/card_img/2117/aC3?format=jpg&amp;name=800x419" style="max-width:250px;" />\n<br>\n<b>Grok Bot and OpenBot users can move to Hermes</b>\n</a>\n<p>People leaving Grok Bot</p>' });
  assert.deepEqual([reply.replyTo, reply.text, reply.media.length], ['NousResearch', 'github.com/NousResearch/herm…', 0]);
  assert.deepEqual(reply.card, { href: 'https://github.com/NousResearch/hermes-agent/pull/147724', image: 'https://pbs.twimg.com/card_img/2117/aC3?format=jpg&name=800x419', title: 'Grok Bot and OpenBot users can move to Hermes' });
  assert.equal(parse({ title: 'R to @someone: only the title', url: 'https://x.com/NousResearch/status/3', content_html: null }).text, 'only the title');
  // 사본을 받는 동안 그리는 미리보기: 사본과 같은 모양, 글자는 모두 이스케이프, 댓글 자리는 불러오는 중.
  const { xThreadPreview } = await vite.ssrLoadModule('/src/client/xThreadPreview.ts');
  const draft = xThreadPreview({ ...base, title: 'Agents can now shop for domain names.', url: 'https://x.com/brian_armstrong/status/2115224970188185624', content_html: '<p>&lt;img src=x onerror=alert(1)&gt; see https://example.test/a?b=1&amp;c=2</p>\n<a href="https://x.com/brian_armstrong/status/2115224970188185624">\n<br>Video<br>\n  <img src="https://pbs.twimg.com/amplify_video_thumb/1/img/a.jpg" />\n</a>' }, false, DOMParser);
  for (const text of ['class="post main"', '<base href="https://x.com/brian_armstrong/status/2115224970188185624" target="_blank">', '&lt;img src=x onerror=alert(1)&gt;', '<a href="https://example.test/a?b=1&amp;c=2">', 'class="photo video"', 'amplify_video_thumb/1/img/a.jpg', 'class="empty loading"', 'X에서 열기', 'Nov 2, 2026 · 6:42 PM UTC']) assert.ok(draft.includes(text), text);
  assert.doesNotMatch(draft, /<img src=x/);
  assert.match(xThreadPreview({ ...base, title: 'x', url: 'https://x.com/a/status/1', content_html: null }, true, DOMParser), /댓글을 불러오지 못했어요/);
  const now = Date.parse('2026-11-03T12:00:00Z');
  assert.deepEqual(['2026-11-03T11:59:30Z', '2026-11-03T11:15:00Z', '2026-11-03T02:00:00Z', '2026-10-02T12:00:00Z', '2025-12-31T12:00:00Z'].map((value) => xTime(value, now)), ['방금', '45분', '10시간', '10월 2일', '2025년 12월 31일']);
  const React = (await import('react')).default;
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { XTimeline, XPostRow } = await vite.ssrLoadModule('/src/components/XTimeline.tsx');
  const previous = globalThis.DOMParser; globalThis.DOMParser = DOMParser;
  try {
    // 읽음 기록이 없는 프로필 목록 줄은 is_read여도 읽은 글처럼 흐리게 그리지 않는다.
    {
      const { parseXPost } = await vite.ssrLoadModule('/src/client/xTimeline.ts');
      const profileArticle = { ...base, id: 'p1', title: 'gm', url: 'https://x.com/NousResearch/status/3', content_html: '<p>gm</p>', is_read: true };
      const row = (tracksRead) => renderToStaticMarkup(React.createElement(XPostRow, { article: profileArticle, post: parseXPost(profileArticle), avatarOf: () => undefined, selected: false, blocked: false, onSelectArticle() {}, isDark: false, tracksRead }));
      assert.match(row(true), /text-slate-500"[^>]*>gm/);
      assert.match(row(false), /text-slate-900"[^>]*>gm/);
      assert.doesNotMatch(row(false), /data-article-read/);
    }
    const html = renderToStaticMarkup(React.createElement(XTimeline, { articles: [{ ...base, id: 'r1', title: 'RT by @NASA: x', feed_title: 'NASA (@NASA)', url: 'https://x.com/NASAAdmin/status/1', content_html: '<p>&lt;script&gt;alert(1)&lt;/script&gt; hello</p>' }], selectedArticleId: null, onSelectArticle() {}, isDark: true, listRef: { current: null } }));
    for (const text of ['feedex-list-items feedex-x-timeline', 'data-article-id="r1"', 'NASA 님이 재게시함', '@NASAAdmin', '&lt;script&gt;alert(1)&lt;/script&gt; hello']) assert.ok(html.includes(text), text);
    assert.doesNotMatch(html, /<script|<button\b|aria-label="X에서 열기"/);
    // 목록의 인용 글 상자는 링크가 아니다. 누르면 글 줄을 눌렀을 때처럼 이 글이 먼저 열린다. 인용한 글쓴이 사진 자리가 있다.
    const quotedRow = renderToStaticMarkup(React.createElement(XTimeline, { articles: [{ ...base, id: 'q1', title: '> hermes migrate grok-bot', url: 'https://x.com/NousResearch/status/2117326444669857941', content_html: '<p>hermes</p><hr/><blockquote><b>Elon Musk (@elonmusk)</b><p><p>The cost of serving Grok Bot</p></p><footer>— <cite><a href="https://x.com/elonmusk/status/2116992258520064397">https://x.com/elonmusk/status/2116992258520064397</a></cite></footer></blockquote>' }], selectedArticleId: null, onSelectArticle() {}, isDark: false, listRef: { current: null } }));
    assert.doesNotMatch(quotedRow, /href="https:\/\/x\.com\/elonmusk\/status\/2116992258520064397"/);
    // 데스크톱처럼 X 글 열기를 넘겨도, 목록의 인용 상자는 인용된 글로 바로 가지 않고 이 글을 연다(사용자 요청).
    const desktopQuotedRow = renderToStaticMarkup(React.createElement(XTimeline, { articles: [{ ...base, id: 'q1', title: '> hermes migrate grok-bot', url: 'https://x.com/NousResearch/status/2117326444669857941', content_html: '<p>hermes</p><hr/><blockquote><b>Elon Musk (@elonmusk)</b><p><p>The cost of serving Grok Bot</p></p><footer>— <cite><a href="https://x.com/elonmusk/status/2116992258520064397">https://x.com/elonmusk/status/2116992258520064397</a></cite></footer></blockquote>' }], selectedArticleId: null, onSelectArticle() {}, onOpenXPost() {}, isDark: false, listRef: { current: null } }));
    assert.doesNotMatch(desktopQuotedRow, /href="https:\/\/x\.com\/elonmusk\/status\/2116992258520064397"/, 'a quote in the list opens the post first, not the quoted post');
    assert.match(quotedRow, /h-5 w-5[^"]*"[^>]*>E<\/span><span class="truncate font-bold[^"]*">Elon Musk/);
    // 미러 RSS의 인용 글에는 날짜가 없어 글 번호에서 읽어 보여 준다.
    assert.match(quotedRow, /@elonmusk<\/span><span class="shrink-0 text-slate-500">· [^<]+<\/span>/);
    // X 아티클 카드의 /i/article/번호는 글 번호다. X도 못 여는 그 주소 대신 그 글 주소를 건다.
    const articleCardRow = renderToStaticMarkup(React.createElement(XTimeline, { articles: [{ ...base, id: 'a1', title: 'RT by @Delphi: Bitcoin, Choose Your Fighter', feed_title: 'Delphi Digital (@Delphi)', url: 'https://x.com/ceterispar1bus/status/2128643585834729945', content_html: '<p>Bitcoin, Choose Your Fighter</p><hr/><a href="https://x.com/i/article/2128643585834729945"><img src="https://pbs.twimg.com/media/card.jpg"><br><b>Bitcoin, Choose Your Fighter</b></a>' }], selectedArticleId: null, onSelectArticle() {}, onOpenXPost() {}, isDark: false, listRef: { current: null } }));
    assert.match(articleCardRow, /href="https:\/\/x\.com\/i\/status\/2128643585834729945"/);
    assert.doesNotMatch(articleCardRow, /i\/article\//);
  } finally { globalThis.DOMParser = previous; }
  const { fetchAndParseFeed } = await vite.ssrLoadModule('/src/server/rssParser.ts');
  rssMode = 'fallback';
  const fallback = await fetchAndParseFeed('@fallback');
  assert.equal(fallback.xmlUrl, 'https://x.com/fallback');
  for (const mode of ['wrong-profile', 'challenge', 'redirect']) {
    rssMode = mode;
    await assert.rejects(fetchAndParseFeed(`@${mode.replace('-', '')}`));
  }
  const invalidCount = rssCalls.length;
  await assert.rejects(fetchAndParseFeed('https://x.com/home'));
  assert.equal(rssCalls.length, invalidCount);
  // 다른 공개 주소 이름으로 피드를 만드는 경로도 같은 계정이면 받고, 링크는 모두 X 주소로 돌린다.
  rssMode = 'alias';
  const alias = await fetchAndParseFeed('@aliased');
  assert.equal(alias.htmlUrl, 'https://x.com/aliased');
  assert.equal(alias.articles[0].url, 'https://x.com/aliased/status/2000000000000000001');
  assert.equal(alias.articles[0].thumbnailUrl, 'https://pbs.twimg.com/media/photo.jpg');
  assert.ok(!alias.articles[0].contentHtml.includes('nitter.alias.test'));

  // 한 경로가 한도에 걸려도 다른 경로로 받고, 걸린 경로는 쉬는 동안 다시 부르지 않는다.
  rssMode = 'one-limited';
  for (const name of ['@onelimited', '@nextone', '@thirdone']) {
    const from = rssCalls.length;
    assert.equal((await fetchAndParseFeed(name)).xmlUrl, `https://x.com/${name.slice(1)}`);
    assert.ok(rssCalls.slice(from).every(({ url }, index, calls) => url.hostname === 'ruf.st' || index < calls.length - 1));
  }
  assert.equal(rssCalls.filter(({ url }) => url.hostname === 'nitter.mie.foundation' && /onelimited|nextone|thirdone/.test(url.pathname)).length, 1, '한도를 알린 경로는 쉬는 동안 부르지 않는다.');

  // 한도가 풀린 뒤 두 경로가 모두 한도를 알리면 각 경로를 한 번씩만 부르고, 다시 시도할 시간을 알려 준다.
  const limitNow = Date.now;
  Date.now = () => limitNow() + 31_000;
  try {
    rssMode = 'limited';
    const limitCount = rssCalls.length;
    const limitedError = await fetchAndParseFeed('@limited').catch((error) => error);
    assert.match(limitedError.message, /요청 한도/);
    assert.ok(limitedError.retryAfter > 50 && limitedError.retryAfter <= 60, '경로가 알려 준 대기 시간을 전달한다.');
    assert.equal(rssCalls.length, limitCount + 2, '한도에 걸리면 다른 경로를 한 번만 시도한다.');
    await assert.rejects(fetchAndParseFeed('@cooldown'), /요청 한도/);
    assert.equal(rssCalls.length, limitCount + 2, '모든 경로가 쉬는 동안에는 외부에 요청하지 않는다.');
    const limitedImport = await (await request('/api/opml/import', { item: { title: 'Limited', xmlUrl: 'https://x.com/limitedimport', htmlUrl: null, folderName: 'X' } })).json();
    assert.equal(limitedImport.status, 'failed'); assert.equal(limitedImport.failureSaved, true);
    assert.ok(limitedImport.retryAfter > 0 && limitedImport.retryAfter <= 60, '가져오기 화면이 기다렸다 다시 받을 수 있게 대기 시간을 돌려준다.');
    assert.equal(rssCalls.length, limitCount + 2);
    // 프로필 화면: 미러가 모두 쉬면 누군가 구독한 계정은 받아 둔 글을, 아니면 429와 Retry-After를 돌려준다.
    await upsertFeedAndArticles(db, { title: 'Stored (@stored)', xmlUrl: 'https://x.com/stored', htmlUrl: 'https://x.com/stored', description: '', faviconUrl: 'https://pbs.twimg.com/profile_images/9/s.jpg', articles: [
      { guid: 'x:2000000000000000009', title: 'kept', url: 'https://x.com/stored/status/2000000000000000009', author: null, summary: null, contentHtml: '<p>kept</p>', thumbnailUrl: null, publishedAt: '2026-11-01T00:00:00.000Z' },
    ] });
    const storedProfile = await (await request('/api/x-profile', { url: 'https://x.com/stored' })).json();
    assert.equal(storedProfile.stale, true);
    assert.ok(storedProfile.retryAfter > 0 && storedProfile.retryAfter <= 60);
    assert.deepEqual(storedProfile.articles.map((item) => item.contentHtml), ['<p>kept</p>']);
    assert.equal(storedProfile.feed.faviconUrl, 'https://pbs.twimg.com/profile_images/9/s.jpg');
    const limitedProfile = await request('/api/x-profile', { url: 'https://x.com/nobodyhere' });
    assert.equal(limitedProfile.status, 429);
    assert.ok(Number(limitedProfile.headers.get('Retry-After')) > 0 && Number(limitedProfile.headers.get('Retry-After')) <= 60, '화면이 기다렸다 다시 불러올 수 있게 대기 시간을 알려 준다.');
    assert.match((await limitedProfile.json()).error, /요청 한도/);
    assert.equal(rssCalls.length, limitCount + 2, '프로필 화면도 쉬는 미러를 부르지 않는다.');
  } finally { Date.now = limitNow; }

  // 가져오기 화면은 한도 실패를 다음 계정으로 넘기지 않고, 기다렸다가 같은 계정부터 다시 받는다.
  const { importWithinLimits } = await vite.ssrLoadModule('/src/client/importLimits.ts');
  const waits = [], marks = [];
  const pause = { wait: async (ms) => { waits.push(ms); }, cancel: () => {} };
  const limitedResult = { status: 'failed', foldersCreated: 0, error: '요청 한도', retryAfter: 20 };
  let runs = 0;
  let outcome = await importWithinLimits(async () => (++runs < 3 ? limitedResult : { status: 'imported', foldersCreated: 0 }), { pause, stopped: () => false, onWait: (until) => marks.push(until) });
  assert.deepEqual([outcome.result.status, outcome.limited, runs, waits], ['imported', false, 3, [21_000, 21_000]]);
  assert.equal(marks.filter((until) => until === null).length, 2, '기다림이 끝나면 대기 표시를 지운다.');
  runs = 0; waits.length = 0;
  outcome = await importWithinLimits(async () => { runs++; return limitedResult; }, { pause, stopped: () => false, onWait: () => {} });
  assert.deepEqual([outcome.limited, runs, waits.length], [true, 4, 3], '세 번 기다려도 풀리지 않으면 멈추게 알린다.');
  runs = 0; waits.length = 0;
  outcome = await importWithinLimits(async () => { runs++; return { status: 'failed', foldersCreated: 0, error: '없는 계정' }; }, { pause, stopped: () => false, onWait: () => {} });
  assert.deepEqual([outcome.limited, runs, waits.length], [false, 1, 0], '한도가 아닌 실패는 기다리지 않는다.');
  let stopped = false; runs = 0;
  outcome = await importWithinLimits(async () => { runs++; return limitedResult; }, { pause: { wait: async () => { stopped = true; }, cancel: () => {} }, stopped: () => stopped, onWait: () => {} });
  assert.deepEqual([outcome.limited, runs], [true, 1], '기다리는 중에 중단하면 다시 요청하지 않는다.');
  // 예전 글 채우기: 미러의 다음 쪽을 계정마다 기억하고, 새로고침 뒤에 한 쪽씩 받는다.
  const backfillNow = Date.now; Date.now = () => backfillNow() + 11 * 60_000;
  try {
    rssMode = 'paged';
    const { fetchAndParseFeed: fetchFeed } = await vite.ssrLoadModule('/src/server/rssParser.ts');
    const { upsertFeedAndArticles } = await vite.ssrLoadModule('/src/server/seedService.ts');
    const { refreshStoredFeeds } = await vite.ssrLoadModule('/src/server/feedLoader.ts');
    const { noteXFeed, backfillXFeeds } = await vite.ssrLoadModule('/src/server/xBackfill.ts');
    const first = await fetchFeed('@history');
    assert.equal(first.articles.length, 20); assert.equal(first.xOlder.cursor, 'cursor-25');
    const profileUrl = 'https://x.com/history';
    const profilePage = async (older) => (await request('/api/x-profile', { url: profileUrl, older })).json();
    const profileFirst = await profilePage();
    assert.deepEqual(profileFirst.older, first.xOlder);
    assert.equal(profileFirst.articles.length, 20);
    const profileSecond = await profilePage(profileFirst.older);
    assert.deepEqual(profileSecond.articles.map((article) => article.title), Array.from({ length: 20 }, (_, index) => `History ${25 - index}`));
    const profileThird = await profilePage(profileSecond.older);
    assert.equal(profileThird.articles.length, 5);
    assert.deepEqual(await profilePage(profileThird.older), { articles: [], older: null });
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM feeds WHERE xml_url=?').bind(profileUrl).first()).n, 0, '프로필에서 45개를 열어도 피드를 만들지 않는다.');
    assert.equal((await request('/api/x-profile', { url: profileUrl, older: { ...first.xOlder, cursor: '' } })).status, 400);
    const { feedId } = await upsertFeedAndArticles(db, first);
    const reader = (await db.prepare('SELECT id FROM users LIMIT 1').first()).id;
    await db.prepare('INSERT INTO subscriptions(id,user_id,feed_id,created_at) VALUES(?,?,?,?)').bind('sub-history', reader, feedId, new Date().toISOString()).run();
    await noteXFeed(db, feedId, first, 20);
    const row = () => db.prepare('SELECT cursor,pages,failures FROM x_backfill WHERE feed_id=?').bind(feedId).first();
    assert.deepEqual({ ...await row() }, { cursor: 'cursor-25', pages: 1, failures: 0 }, '처음 받은 계정은 다음 쪽 위치를 기억한다.');
    const count = async () => (await db.prepare('SELECT COUNT(*) AS n FROM articles WHERE feed_id=?').bind(feedId).first()).n;
    const readCount = async () => (await db.prepare('SELECT COUNT(*) AS n FROM article_states st JOIN articles a ON a.id=st.article_id WHERE a.feed_id=? AND st.is_read=1').bind(feedId).first()).n;
    pagedLimited = true; const callsBefore = rssCalls.length;
    assert.equal(await backfillXFeeds(db), 0); assert.equal(rssCalls.length, callsBefore + 1);
    assert.deepEqual({ ...await row() }, { cursor: 'cursor-25', pages: 1, failures: 0 }, '미러가 한도를 알리면 위치를 그대로 두고 그만 받는다.');
    pagedLimited = false; Date.now = () => backfillNow() + 22 * 60_000;
    assert.equal(await backfillXFeeds(db), 20); assert.deepEqual({ ...await row() }, { cursor: 'cursor-5', pages: 2, failures: 0 });
    assert.equal(await backfillXFeeds(db), 5); assert.deepEqual({ ...await row() }, { cursor: 'cursor-0', pages: 3, failures: 0 });
    assert.equal(await backfillXFeeds(db), 0); assert.deepEqual({ ...await row() }, { cursor: null, pages: 4, failures: 0 }, '빈 쪽이 오면 끝까지 받은 것이다.');
    const calls = rssCalls.length; await backfillXFeeds(db); assert.equal(rssCalls.length, calls, '다 받은 계정은 다시 부르지 않는다.');
    assert.equal(await count(), 45);
    assert.equal(await readCount(), 25, '뒤늦게 채운 예전 글은 읽은 글로 두고, 처음 받은 글은 그대로 둔다.');
    // 새로고침 사이에 25개가 올라오면 첫 쪽이 모두 새 글이다. 다음 쪽으로 이미 받은 글이 나올 때까지 채운다.
    historyNewest = 70; Date.now = () => backfillNow() + 40 * 60_000;
    await refreshStoredFeeds(env, [{ id: feedId, xml_url: 'https://x.com/history', builder_source_url: null, builder_selector: null, builder_title: null }]);
    assert.equal(await count(), 70, '빠진 글 다섯 개도 채운다.');
    assert.equal(await readCount(), 25, '빠진 구간의 글은 새 글이라 안 읽은 글로 둔다.');
    assert.deepEqual({ ...await row() }, { cursor: null, pages: 4, failures: 0 }, '빠진 글 채우기는 예전 글 위치를 바꾸지 않는다.');
  } finally { Date.now = backfillNow; rssMode = 'ok'; }
  // 인용·재게시 글쓴이의 프로필 사진: 받아 둔 X 피드에서 먼저 찾고, 없으면 그 계정의 미러 RSS 채널 그림을 쓴다.
  {
    const { resolveXAvatars } = await vite.ssrLoadModule('/src/server/xAvatars.ts');
    const avatarNow = Date.now; Date.now = () => avatarNow() + 60 * 60_000;
    rssMode = 'ok';
    try {
      await db.prepare('INSERT INTO feeds(id,xml_url,title,favicon_url,created_at) VALUES(?,?,?,?,?)').bind('feed-known-avatar', 'https://x.com/knownface', 'Known', 'https://pbs.twimg.com/profile_images/9/known.jpg', new Date().toISOString()).run();
      const before = rssCalls.length;
      assert.deepEqual(await resolveXAvatars(db, ['KnownFace', 'freshface', 'bad handle!', 42]), { avatars: { knownface: 'https://pbs.twimg.com/profile_images/9/known.jpg', freshface: 'https://pbs.twimg.com/profile_images/123/avatar.jpg' }, more: false });
      assert.equal(rssCalls.length - before, 1, '받아 둔 피드에 있는 계정은 미러를 부르지 않는다.');
      const many = await resolveXAvatars(db, ['a1', 'a2', 'a3', 'a4', 'a5', 'a6']);
      assert.deepEqual([Object.keys(many.avatars).length, many.more], [4, true], '한 번에 네 계정까지만 미러로 찾고 나머지는 다시 묻게 한다.');
      // 계정이 사진을 바꿔 기기에서 예전 주소의 그림을 못 받으면, 피드 표를 건너뛰고 미러에서 새 주소를 받아 피드 아이콘도 바꾼다.
      const stale = rssCalls.length;
      assert.deepEqual(await resolveXAvatars(db, ['knownface'], ['KnownFace', 'other']), { avatars: { knownface: 'https://pbs.twimg.com/profile_images/123/avatar.jpg' }, more: false });
      assert.equal(rssCalls.length - stale, 1, '새로 받으라는 계정은 미러를 부른다.');
      assert.equal((await db.prepare('SELECT favicon_url FROM feeds WHERE id=?').bind('feed-known-avatar').first()).favicon_url, 'https://pbs.twimg.com/profile_images/123/avatar.jpg', '구독한 계정의 피드 아이콘도 새 사진으로 바뀐다.');
      rssMode = 'limited';
      assert.deepEqual(await resolveXAvatars(db, ['limitedface']), { avatars: {}, more: false }, '미러가 한도에 걸리면 찾지 못한 계정은 빼고 돌려준다.');
      rssMode = 'ok'; Date.now = () => avatarNow() + 2 * 60 * 60_000; // 위에서 걸린 미러 쉼(60초)이 끝난 뒤다.
      // "사진 없음"은 몇 시간만 남긴다. 예전 서버가 시각 없이 남긴 "사진 없음"도 믿지 않고 다시 찾는다.
      const stored = new Map();
      globalThis.caches = { default: { match: async (key) => stored.has(key) ? new Response(stored.get(key)) : undefined, put: async (key, response) => { stored.set(key, await response.text()); } } };
      const noneKey = (handle) => `https://sfeed.internal/x-avatar/${handle}`;
      stored.set(noneKey('oldnone'), JSON.stringify({ url: null }));
      stored.set(noneKey('freshnone'), JSON.stringify({ url: null, at: Date.now() - 60 * 60_000 }));
      stored.set(noneKey('expirednone'), JSON.stringify({ url: null, at: Date.now() - 4 * 60 * 60_000 }));
      const cachedCalls = rssCalls.length;
      assert.deepEqual(await resolveXAvatars(db, ['oldnone', 'freshnone', 'expirednone']), { avatars: { freshnone: null, oldnone: 'https://pbs.twimg.com/profile_images/123/avatar.jpg', expirednone: 'https://pbs.twimg.com/profile_images/123/avatar.jpg' }, more: false });
      assert.equal(rssCalls.length - cachedCalls, 2, '시각이 없거나 세 시간 지난 "사진 없음"만 미러에서 다시 찾는다.');
      assert.ok(JSON.parse(stored.get(noneKey('oldnone'))).at, '새로 남기는 기록에는 시각을 적는다.');
      // "사진 없음"은 미러가 X 기본 얼굴을 줬을 때만 답한다. 사진 항목이 비었으면 못 찾은 것으로 두고 기억하지 않는다.
      rssMode = 'no-image';
      assert.deepEqual(await resolveXAvatars(db, ['blankface']), { avatars: {}, more: false }, '사진 항목이 빈 피드는 "사진 없음"이 아니다.');
      assert.equal(stored.has(noneKey('blankface')), false, '못 찾은 계정은 서버에도 남기지 않는다.');
      rssMode = 'default-photo';
      assert.deepEqual(await resolveXAvatars(db, ['plainface']), { avatars: { plainface: null }, more: false }, 'X 기본 얼굴이면 "사진 없음"이다.');
    } finally { Date.now = avatarNow; rssMode = 'ok'; delete globalThis.caches; }
  }

  // 미러 RSS의 리트윗 날짜는 원래 글의 날짜다. 하루 넘게 지난 글을 리트윗한 것은 지금 새 글로 들어오지 않게 뺀다.
  {
    const { dropStaleReposts, currentProvider, fetchXOlderPage, STALE_REPOST_MS } = await vite.ssrLoadModule('/src/server/xFeed.ts');
    const { parseXmlFeedContent } = await vite.ssrLoadModule('/src/server/rssParser.ts');
    const hour = 3_600_000, now = Date.parse('2026-11-13T00:00:00Z');
    const at = (hoursAgo) => new Date(now - hoursAgo * hour).toISOString();
    const post = (id, hoursAgo, repost = false) => ({ guid: `x:${id}`, title: `${repost ? 'RT by @raoul: ' : ''}post ${id}`, url: `https://x.com/u/status/${id}`, author: null, summary: null, contentHtml: null, thumbnailUrl: null, publishedAt: at(hoursAgo) });
    const ids = (list) => list.map((article) => article.guid);
    // 첫 쪽 맨 위의 리트윗은 방금 한 것이다. 이틀 전 글은 빼고 몇 시간 전 글은 남긴다.
    assert.deepEqual(ids(dropStaleReposts([post(1, 48, true), post(2, 3, true), post(3, 1), post(4, 80, true), post(5, 50), post(6, 60, true), post(7, 55)], now)),
      ['x:2', 'x:3', 'x:5', 'x:6', 'x:7'], 'a two-day-old post retweeted now is dropped, a fresh retweet and own posts stay, and lower retweets are judged by the own posts below');
    // 본인 글 사이의 리트윗은 아래쪽 본인 글보다 나중에 한 것이다. 그보다 하루 넘게 앞선 글이면 뺀다.
    assert.deepEqual(ids(dropStaleReposts([post(1, 2), post(2, 30, true), post(3, 5), post(4, 6, true), post(5, 8)], now)),
      ['x:1', 'x:3', 'x:4', 'x:5'], 'a retweet is dated no earlier than the own post below it');
    // 다음 쪽(예전 글)에서는 지금 시각을 모르므로, 아래쪽 본인 글이 없는 리트윗은 남긴다.
    assert.deepEqual(ids(dropStaleReposts([post(1, 120, true), post(2, 90), post(3, 100, true), post(4, 95)])), ['x:2', 'x:3', 'x:4'], 'older pages use the own posts below');
    assert.deepEqual(ids(dropStaleReposts([post(1, 100), post(2, 200, true)])), ['x:1', 'x:2'], 'with nothing below, a retweet is kept');
    assert.deepEqual(ids(dropStaleReposts([{ ...post(1, 0, true), publishedAt: 'unknown' }], now)), ['x:1'], 'an undated retweet is kept');
    assert.deepEqual(ids(dropStaleReposts([post(1, 23.9, true)], now)), ['x:1']); assert.equal(STALE_REPOST_MS, 24 * hour);
    // 주소를 옮긴 미러: 옛 주소로 기억한 다음 쪽 위치를 새 주소에서 이어 받는다.
    assert.equal(currentProvider('https://nitter.mizuki.st'), 'https://ruf.st');
    assert.equal(currentProvider('https://nitter.mie.foundation'), 'https://nitter.mie.foundation');
    // 앞선 시험이 이 미러에 남긴 쉬는 시간을 넘긴 시각에서 받는다.
    const before = globalThis.fetch, beforeNow = Date.now, asked = [];
    Date.now = () => beforeNow() + 7 * 24 * hour;
    globalThis.fetch = async (input) => {
      asked.push(String(input));
      const item = (id, title, date) => `<item><title>${title}</title><link>https://ruf.st/raoul/status/${id}#m</link><guid>https://ruf.st/raoul/status/${id}#m</guid><pubDate>${new Date(date).toUTCString()}</pubDate><description>${title}</description></item>`;
      return new Response(`<?xml version="1.0"?><rss version="2.0"><channel><title>raoul</title><link>https://ruf.st/raoul</link><description>x</description>${item(11, 'RT by @raoul: old', now - 100 * hour)}${item(12, 'own', now - 50 * hour)}</channel></rss>`, { headers: { 'Content-Type': 'application/rss+xml', 'Min-Id': 'nextcursor-0001' } });
    };
    try {
      const page = await fetchXOlderPage('https://x.com/raoul', { provider: 'https://nitter.mizuki.st', cursor: 'cursor-00001' }, parseXmlFeedContent);
      assert.ok(asked[0].startsWith('https://ruf.st/raoul/rss?cursor=cursor-00001'), 'the moved mirror is asked at its new address');
      assert.deepEqual(page.articles.map((article) => article.url), ['https://x.com/raoul/status/12'], 'older pages drop stale retweets too');
      assert.deepEqual(page.older, { provider: 'https://ruf.st', cursor: 'nextcursor-0001' }, 'the next page is remembered at the new address');
    } finally { globalThis.fetch = before; Date.now = beforeNow; }
  }

  // 미러가 주소를 옮기거나 멈추면 기록이 남아 운영자 설정에서 보인다. 요청 한도(429)는 쉬는 시간 기록이 따로 있다.
  {
    const health = await vite.ssrLoadModule('/src/server/xMirrorHealth.ts');
    const { fetchXFeed } = await vite.ssrLoadModule('/src/server/xFeed.ts');
    const { parseXmlFeedContent } = await vite.ssrLoadModule('/src/server/rssParser.ts');
    assert.equal(health.describeResponse(new Response(null, { status: 301, headers: { Location: 'https://ruf.st/a/rss' } })), 'HTTP 301 → ruf.st (주소 이동)');
    assert.equal(health.describeResponse(new Response('', { status: 503 })), 'HTTP 503');
    const timedOut = new Error('late'); timedOut.name = 'AbortError';
    assert.equal(health.describeError(timedOut), '응답 시간 초과'); assert.equal(health.describeError(new TypeError('fetch failed')), '연결 오류');
    const hour = 3_600_000, base = 1_900_000_000_000;
    assert.equal(health.mirrorState({ last_ok_at: base - 60_000, failing_since: null }, null, base), 'ok');
    assert.equal(health.mirrorState({ last_ok_at: base - 3 * hour, failing_since: null }, null, base), 'stale', 'no success for hours needs a look');
    assert.equal(health.mirrorState({ last_ok_at: base - hour, failing_since: base - 1000 }, null, base), 'failing');
    assert.equal(health.mirrorState(undefined, base + 60_000, base), 'limited'); assert.equal(health.mirrorState(undefined, null, base), 'unknown');

    // 실제 수집 경로: 한 미러가 다른 곳으로 옮겼다고 답하면 실패로 남고, 다른 미러에서 받은 것은 성공으로 남는다.
    const mirrorDb = new LocalD1Database(':memory:', 'migrations/0001_schema.sql');
    const before = globalThis.fetch, beforeNow = Date.now;
    let clock = base;
    Date.now = () => clock;
    const rss = (user) => `<?xml version="1.0"?><rss version="2.0"><channel><title>${user}</title><link>https://ruf.st/${user}</link><description>x</description><item><title>hello</title><link>https://ruf.st/${user}/status/77#m</link><pubDate>${new Date(base).toUTCString()}</pubDate><description>hello</description></item></channel></rss>`;
    let mie = 'moved', ruf = 'ok';
    globalThis.fetch = async (input) => {
      const url = new URL(String(input)), user = url.pathname.split('/')[1];
      const mode = url.hostname === 'nitter.mie.foundation' ? mie : ruf;
      if (mode === 'moved') return new Response(null, { status: 301, headers: { Location: `https://elsewhere.example.test/${user}/rss` } });
      if (mode === 'challenge') return new Response('<html><title>Making sure you are not a bot</title></html>');
      if (mode === 'down') return new Response('', { status: 503 });
      return new Response(rss(user), { headers: { 'Content-Type': 'application/rss+xml' } });
    };
    const rows = async () => Object.fromEntries((await mirrorDb.prepare('SELECT * FROM x_provider_health').all()).results.map((row) => [row.provider, row]));
    try {
      for (const user of ['mirrorone', 'mirrortwo']) await fetchXFeed(`https://x.com/${user}`, parseXmlFeedContent, mirrorDb);
      let saved = await rows();
      assert.equal(saved['https://nitter.mie.foundation'].last_failure, 'HTTP 301 → elsewhere.example.test (주소 이동)', 'a moved mirror is recorded with where it went');
      assert.equal(saved['https://nitter.mie.foundation'].failing_since, base);
      assert.equal(saved['https://ruf.st'].last_ok_at, base); assert.equal(saved['https://ruf.st'].failing_since, null);
      // 같은 결과는 5분 안에 다시 쓰지 않고, 실패가 이어지는 동안 처음 실패한 시각을 지킨다.
      clock = base + 6 * 60_000; mie = 'challenge';
      for (const user of ['mirrorthree', 'mirrorfour']) await fetchXFeed(`https://x.com/${user}`, parseXmlFeedContent, mirrorDb);
      saved = await rows();
      assert.equal(saved['https://nitter.mie.foundation'].failing_since, base, 'the first failure time is kept');
      assert.equal(saved['https://nitter.mie.foundation'].last_failure, 'RSS가 아닌 응답(보안 확인 페이지 등)');
      // 다시 받으면 실패 기록이 풀린다.
      clock = base + 12 * 60_000; mie = 'ok'; ruf = 'down';
      for (const user of ['mirrorfive', 'mirrorsix']) await fetchXFeed(`https://x.com/${user}`, parseXmlFeedContent, mirrorDb);
      saved = await rows();
      assert.equal(saved['https://nitter.mie.foundation'].failing_since, null, 'a success clears the failure');
      assert.equal(saved['https://ruf.st'].last_failure, 'HTTP 503');
      const statuses = await health.mirrorStatuses(mirrorDb, ['https://nitter.mie.foundation', 'https://ruf.st'], clock);
      assert.deepEqual(statuses.map((mirror) => [mirror.host, mirror.state]), [['nitter.mie.foundation', 'ok'], ['ruf.st', 'failing']]);
    } finally { globalThis.fetch = before; Date.now = beforeNow; }

    // 운영자만 미러 상태를 본다.
    await health.recordMirror(db, 'https://ruf.st', { kind: 'failed', detail: 'HTTP 301 → new.example.test (주소 이동)' }, base + 24 * hour);
    const ownerView = await (await request('/api/x-mirrors')).json();
    assert.equal(ownerView.canManage, true);
    assert.deepEqual(ownerView.mirrors.map((mirror) => mirror.host), ['nitter.mie.foundation', 'ruf.st']);
    assert.equal(ownerView.mirrors[1].state, 'failing'); assert.match(ownerView.mirrors[1].lastFailure, /주소 이동/);
    assert.deepEqual(await (await request('/api/x-mirrors', null, other)).json(), { canManage: false }, 'other people see nothing');

    // 설정 화면: 실패하는 미러가 있으면 '확인 필요'와 원인을 보인다.
    const React = (await import('react')).default, { renderToStaticMarkup } = await import('react-dom/server');
    const { XMirrorStatus, ago } = await vite.ssrLoadModule('/src/components/XMirrorStatus.tsx');
    const now = base;
    const view = (mirrors) => renderToStaticMarkup(React.createElement(XMirrorStatus, { initial: { canManage: true, mirrors }, now }));
    const mirror = (host, state, extra = {}) => ({ provider: `https://${host}`, host, state, lastOkAt: null, failingSince: null, lastFailure: null, limitedUntil: null, ...extra });
    const healthy = view([mirror('nitter.mie.foundation', 'ok', { lastOkAt: now - 3 * 60_000 }), mirror('ruf.st', 'limited', { limitedUntil: now + 5 * 60_000 })]);
    assert.match(healthy, />정상<\/strong>/); assert.match(healthy, /3분 전 받음/); assert.match(healthy, /잠시 쉬는 중 · 5분 뒤 다시 시도/);
    const broken = view([mirror('nitter.mie.foundation', 'ok', { lastOkAt: now - 60_000 }), mirror('ruf.st', 'failing', { failingSince: now - 2 * hour, lastFailure: 'HTTP 301 → new.example.test (주소 이동)' })]);
    assert.match(broken, /data-alert="true">확인 필요<\/strong>/); assert.match(broken, /2시간 전부터 실패 · HTTP 301 → new\.example\.test \(주소 이동\)/);
    assert.equal(renderToStaticMarkup(React.createElement(XMirrorStatus, { initial: { canManage: false }, now })), '<span hidden=""></span>', 'hidden for everyone but the operator');
    assert.equal(ago(now - 30_000, now), '방금'); assert.equal(ago(now - 3 * 24 * hour, now), '3일 전');
  }

  // 미러는 멀쩡해도 특정 계정만 오래 받지 못하면 운영자 설정에 이름과 이유가 보인다. 멈춘 구독과 구독자 없는 계정은 뺀다.
  {
    const accountsDb = new LocalD1Database(':memory:', 'migrations/0001_schema.sql');
    await accountsDb.exec(readFileSync('migrations/0009_feed_refresh_state.sql', 'utf8'));
    const accountsEnv = { DB: accountsDb, ALLOW_QUICK_LOGIN: 'true', OWNER_EMAIL: 'x-accounts@example.test' };
    const quick = async (email) => (await (await app.request('/api/auth/google/quick', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) }, accountsEnv)).json());
    const owner = await quick('x-accounts@example.test'), stranger = await quick('x-stranger@example.test');
    const now = Date.now(), hoursAgo = (hours) => new Date(now - hours * 3_600_000).toISOString();
    const account = async (handle, lastOk, { error = null, failures = 0, retryAt = 0, paused = false, subscribed = true } = {}) => {
      const id = `feed-${handle}`;
      await accountsDb.prepare('INSERT INTO feeds(id,xml_url,title,created_at,last_fetched_at,last_error) VALUES(?,?,?,?,?,?)').bind(id, `https://x.com/${handle}`, `${handle} / @${handle}`, hoursAgo(100), lastOk, error).run();
      if (subscribed) await accountsDb.prepare('INSERT INTO subscriptions(id,user_id,feed_id,created_at,paused_at) VALUES(?,?,?,?,?)').bind(`sub-${handle}`, owner.user.id, id, hoursAgo(100), paused ? hoursAgo(50) : null).run();
      await accountsDb.prepare('INSERT INTO feed_refresh_state(feed_id,attempted_at,lease_until,retry_at,failures) VALUES(?,?,0,?,?)').bind(id, hoursAgo(0.1), retryAt, failures).run();
    };
    await account('fresh', hoursAgo(0.2));
    await account('renamed', hoursAgo(30), { error: 'X 공개 게시물을 가져오지 못했습니다.', failures: 4, retryAt: now + 1_800_000 });
    await account('waiting', hoursAgo(5));
    await account('pausedone', hoursAgo(80), { paused: true });
    await account('nobody', hoursAgo(80), { subscribed: false });
    await accountsDb.prepare('INSERT INTO feeds(id,xml_url,title,created_at,last_fetched_at) VALUES(?,?,?,?,?)').bind('feed-rss', 'https://news.example.test/rss', 'news', hoursAgo(100), hoursAgo(90)).run();
    await accountsDb.prepare('INSERT INTO subscriptions(id,user_id,feed_id,created_at) VALUES(?,?,?,?)').bind('sub-rss', owner.user.id, 'feed-rss', hoursAgo(100)).run();
    const { staleXAccounts } = await vite.ssrLoadModule('/src/server/xMirrorHealth.ts');
    const found = await staleXAccounts(accountsDb, now);
    assert.equal(found.total, 2, 'only subscribed, unpaused X accounts not fetched for three hours');
    assert.deepEqual(found.accounts.map((item) => item.handle), ['renamed', 'waiting'], 'the longest-missed account comes first');
    assert.equal(found.accounts[0].failures, 4); assert.equal(found.accounts[0].retryAt, now + 1_800_000); assert.match(found.accounts[0].error, /가져오지 못했습니다/);
    assert.equal(found.accounts[1].error, null);
    assert.equal((await staleXAccounts(accountsDb, now, 1)).accounts.length, 1, 'the list is capped');
    const ownerView = await (await app.request('/api/x-mirrors', { headers: { authorization: `Bearer ${owner.token}` } }, accountsEnv)).json();
    assert.equal(ownerView.staleTotal, 2); assert.deepEqual(ownerView.staleAccounts.map((item) => item.handle), ['renamed', 'waiting']);
    assert.deepEqual(await (await app.request('/api/x-mirrors', { headers: { authorization: `Bearer ${stranger.token}` } }, accountsEnv)).json(), { canManage: false }, 'other people see no accounts either');

    // 설정 화면: 미러가 정상이어도 오래 받지 못한 계정이 있으면 '확인 필요'와 계정, 이유가 보인다.
    const React = (await import('react')).default, { renderToStaticMarkup } = await import('react-dom/server');
    const { XMirrorStatus, accountLine } = await vite.ssrLoadModule('/src/components/XMirrorStatus.tsx');
    const okMirrors = [{ provider: 'https://ruf.st', host: 'ruf.st', state: 'ok', lastOkAt: now - 60_000, failingSince: null, lastFailure: null, limitedUntil: null }];
    const view = (extra) => renderToStaticMarkup(React.createElement(XMirrorStatus, { initial: { canManage: true, mirrors: okMirrors, ...extra }, now }));
    const calm = view({ staleAccounts: [], staleTotal: 0 });
    assert.match(calm, /X 수집/); assert.match(calm, /title="미러가 정상이고, 모든 X 계정을 3시간 안에 받았어요\."/); assert.match(calm, />정상<\/strong>/);
    assert.doesNotMatch(calm, /X 수집<small>/, 'a healthy state needs no sentence under the name'); assert.match(calm, /<span>ruf\.st<\/span><small>1분 전 받음<\/small>/, 'a healthy mirror shows only when it last fetched');
    const worried = view({ staleAccounts: found.accounts, staleTotal: 23 });
    assert.match(worried, /data-alert="true">확인 필요<\/strong>/); assert.match(worried, /X 계정 23개를 3시간 넘게 받지 못했어요/);
    assert.match(worried, /@renamed<\/span><small>30시간 전 마지막으로 받음 · 4번째 실패: X 공개 게시물을 가져오지 못했습니다\.<\/small>/);
    assert.match(worried, /@waiting<\/span><small>5시간 전 마지막으로 받음 · 수집 차례를 기다리는 중<\/small>/);
    assert.match(worried, /외 21개/, 'more accounts than listed are counted');
    assert.equal(accountLine({ handle: 'new', title: 'new', lastOkAt: null, error: 'X 게시물 제공 경로의 요청 한도에 도달했습니다.', failures: 1, retryAt: null }, now), '받은 적 없음 · X 게시물 제공 경로의 요청 한도에 도달했습니다.');
  }

  console.log('PASS: owner-only encrypted persistent X setup, no secret disclosure or overwrite on invalid input, stored-key OAuth, PKCE/state/session checks, private account-bound tokens, paginated follows, explicit imports, public feed refresh/cache, per-provider cooldown with fallback and alias hosts, import waits on rate limits, one shared body view for every subscribed X account, safe X post copies with replies from mirror pages, profile-photo X icons, an X-style timeline for X folders, paced backfill of older X posts with gap filling, no late arrivals from retweets of day-old posts, the moved mirror address, and mirror health plus long-missed accounts shown to the operator.');
} finally { globalThis.fetch = originalFetch; await vite.close(); }
