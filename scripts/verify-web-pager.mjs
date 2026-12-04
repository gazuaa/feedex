import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { parseHTML } from 'linkedom';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
const vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false }, appType: 'custom', logLevel: 'silent' });
const previousObserver = globalThis.ResizeObserver;
globalThis.ResizeObserver = class { observe() {} disconnect() {} };
try {
  const { bindWebPager } = await vite.ssrLoadModule('/src/client/webPager.ts');
  const { bindSwipeBack } = await vite.ssrLoadModule('/src/client/swipeBack.ts');
  const READER = '<section class="feedex-article-reader"><div class="feedex-reader"><div class="feedex-reader-content"><p>본문</p></div><div class="feedex-web-pager"><div></div><div><iframe></iframe></div></div></div></section>';
  const setup = (closes = true, below = '') => {
    const { window, document } = parseHTML(`<html><body><header class="feedex-workspace-header"></header><main class="feedex-feed-list"></main>${below}${READER}</body></html>`);
    document.getSelection = () => null; window.innerWidth = 393; window.matchMedia = () => ({ matches: false }); window.getComputedStyle = () => ({ position: 'fixed', overflowX: 'visible' });
    let id = 0, now = 0;
    const timers = new Map(), frames = new Map();
    window.setTimeout = (fn, ms) => { const key = ++id; timers.set(key, { fn, at: now + ms }); return key; };
    window.clearTimeout = key => timers.delete(key);
    window.requestAnimationFrame = fn => { const key = ++id; frames.set(key, fn); return key; };
    window.cancelAnimationFrame = key => frames.delete(key);
    const tick = ms => { now += ms; for (const [key, timer] of [...timers]) if (timer.at <= now) { timers.delete(key); timer.fn(); } };
    const render = () => { for (let i = 0; i < 3; i++) for (const [key, fn] of [...frames]) { frames.delete(key); fn(); } };
    const pager = [...document.querySelectorAll('.feedex-web-pager')].at(-1), source = {};
    Object.defineProperties(pager, { scrollWidth: { value: 786 }, clientWidth: { value: 393 } });
    Object.defineProperty(pager.querySelector('iframe'), 'contentWindow', { value: source });
    let backs = 0;
    const cleanup = bindWebPager(pager, () => backs++, () => closes);
    const message = (count, sender = source) => { const e = new window.Event('message'); Object.assign(e, { source: sender, data: { sfeedTouchCount: count } }); window.dispatchEvent(e); };
    const touch = (type, count) => { const e = new window.Event(type); Object.assign(e, { touches: Array.from({ length: count }) }); pager.dispatchEvent(e); };
    const edge = () => { pager.scrollLeft = 0; pager.dispatchEvent(new window.Event('scroll')); pager.dispatchEvent(new window.Event('scrollend')); };
    return { window, document, pager, tick, render, cleanup, message, touch, edge, backs: () => backs };
  };
  {
    const s = setup(false); s.message(0); s.edge(); s.tick(200); s.render(); assert.equal(s.backs(), 1);
    s.tick(300); assert.equal(s.document.querySelector('.feedex-article-reader').style.transform || '', '', '닫히지 않는 뒤로 가기(이전 X 글)는 바로 제자리로 돌아온다'); s.cleanup();
  }
  {
    const s = setup(); s.message(1); s.edge(); s.tick(300); s.render();
    assert.equal(s.backs(), 0, '사본 안에서 손가락을 누르고 멈춰도 리더를 지우지 않는다');
    s.message(0); s.tick(200); s.render(); assert.equal(s.backs(), 1);
    assert.equal(s.document.querySelector('.feedex-feed-list').style.transform || '', '', '돌아오기 전에 목록의 변형을 정리한다');
    assert.equal(s.document.querySelector('.feedex-article-reader').style.transform, 'translate3d(393px, 0, 0)', '닫히는 리더는 언마운트될 때까지 화면 밖에 두어 다시 번쩍 나타나지 않게 한다');
    // 목록까지 여러 기록을 돌아가 닫히는 데 오래 걸려도 그사이 제자리로 돌아와 목록 아래에 비치지 않는다.
    s.tick(600); assert.equal(s.document.querySelector('.feedex-article-reader').style.transform, 'translate3d(393px, 0, 0)', '닫히는 동안은 늦게 지워져도 화면 밖에 남는다');
    s.tick(1300); assert.equal(s.document.querySelector('.feedex-article-reader').style.transform || '', '', '끝내 닫히지 않으면 제자리로 돌아온다');
    s.cleanup();
  }
  {
    // 스냅 자식에는 변형을 걸지 않고, 화면 중간에서 멈춘 끌기도 끝까지 닫거나 제자리로 되돌린다.
    const s = setup(); s.pager.scrollLeft = 221; s.pager.dispatchEvent(new s.window.Event('scroll'));
    assert.equal(s.pager.lastElementChild.style.transform || '', '', '스냅 자식에는 변형을 걸지 않아 스냅 위치가 깨지지 않는다');
    assert.equal(s.pager.style.transform, 'translate3d(-172px, 0, 0)', '페이저 자체를 반대로 옮겨 화면 자리에 고정한다');
    s.tick(150); assert.equal(s.backs(), 0);
    s.tick(230); assert.equal(s.backs(), 1, '화면의 40% 이상 밀다 중간에 멈추면 끝까지 미끄러져 닫는다'); s.cleanup();
    const r = setup(); r.pager.scrollLeft = 330; r.pager.dispatchEvent(new r.window.Event('scroll'));
    r.tick(150); assert.equal(r.document.querySelector('.feedex-article-reader').style.transform, 'translate3d(0px, 0, 0)');
    r.tick(230); assert.equal(r.backs(), 0, '조금만 밀다 멈추면 닫지 않고 제자리로 돌아간다');
    assert.equal(r.pager.scrollLeft, 393); assert.equal(r.document.querySelector('.feedex-article-reader').style.transform || '', ''); r.cleanup();
  }
  {
    const s = setup(); s.touch('touchstart', 1); s.edge(); s.tick(300); s.render(); assert.equal(s.backs(), 0);
    s.touch('touchend', 0); s.tick(200); s.render(); assert.equal(s.backs(), 1, '페이저 위 터치도 종료 후에만 이동한다'); s.cleanup();
  }
  {
    const s = setup(); s.message(1, {}); s.edge(); s.tick(200); s.render(); assert.equal(s.backs(), 1, '다른 프레임은 현재 밀기를 잠그지 못한다'); s.cleanup();
  }
  {
    // X 글은 미리보기 프레임을 스레드 프레임으로 바꾼다. 지워진 프레임이 남긴 터치 때문에 리더가 화면 밖에 걸려 남지 않는다.
    const s = setup(); s.message(1);
    const replaced = s.document.createElement('iframe'); Object.defineProperty(replaced, 'contentWindow', { value: {} });
    s.document.querySelector('iframe').replaceWith(replaced);
    s.edge(); s.tick(200); s.render(); assert.equal(s.backs(), 1, '바뀐 프레임의 터치는 잊고 뒤로 간다'); s.cleanup();
  }
  {
    // 지워진 프레임이 사라지기 직전에 보낸 '손가락 뗌' 알림도 받는다.
    const s = setup(), old = {}; s.message(1); s.message(0, old); s.edge(); s.tick(200); s.render();
    assert.equal(s.backs(), 0, '다른 프레임의 뗌 알림이 지금 프레임의 터치를 지우지 않는다');
    s.message(0); s.tick(200); s.render(); assert.equal(s.backs(), 1); s.cleanup();
  }
  {
    // 터치를 시작한 덮개가 지워지면 종료가 페이저까지 오지 않는다. 그 터치는 잊는다.
    const s = setup(), cover = s.document.createElement('div'); s.pager.lastElementChild.append(cover);
    const start = new s.window.Event('touchstart', { bubbles: true }); Object.assign(start, { touches: [{}] }); cover.dispatchEvent(start);
    s.edge(); s.tick(300); s.render(); assert.equal(s.backs(), 0, '덮개 위 손가락이 그대로면 닫지 않는다');
    cover.remove(); s.edge(); s.tick(200); s.render(); assert.equal(s.backs(), 1, '덮개가 사라진 뒤에는 남은 터치 때문에 멈추지 않는다'); s.cleanup();
  }
  {
    const s = setup(); s.message(1); s.edge(); s.tick(800); s.render();
    assert.equal(s.backs(), 1, '터치 종료가 누락돼도 뒤로 가기 위치에서 계속 멈추지 않는다');
    s.message(0); s.tick(800); s.render(); assert.equal(s.backs(), 1); s.cleanup();
    const r = setup(); r.message(1); r.edge(); r.tick(300);
    r.pager.scrollLeft = 393; r.pager.dispatchEvent(new r.window.Event('scroll'));
    r.tick(800); r.render(); assert.equal(r.backs(), 0, '다시 본문 쪽으로 당기면 예약된 닫기를 취소한다'); r.cleanup();
  }
  {
    const s = setup(); s.edge(); s.pager.scrollLeft = 393; s.pager.dispatchEvent(new s.window.Event('scroll')); s.tick(200); s.render(); assert.equal(s.backs(), 0, '취소한 밀기는 뒤로 가지 않는다');
    s.edge(); s.cleanup(); s.tick(2000); s.render(); assert.equal(s.backs(), 0, '닫힌 프레임의 예약 작업은 실행하지 않는다');
  }
  {
    const s = setup(), target = s.document.querySelector('p'); s.cleanup();
    const cleanup = bindSwipeBack(s.document, { canGoBack: () => true, back() {} });
    const touch = (type, x) => { const e = new s.window.Event(type, { bubbles: true, cancelable: true }); Object.defineProperties(e, { touches: { value: [{ clientX: x, clientY: 300 }] }, changedTouches: { value: [{ clientX: x, clientY: 300 }] }, timeStamp: { value: x } }); target.dispatchEvent(e); };
    touch('touchstart', 80); touch('touchmove', 180); assert.ok(s.document.querySelector('.feedex-feed-list').style.transform);
    s.window.dispatchEvent(new s.window.Event('popstate'));
    assert.equal(s.document.querySelector('.feedex-feed-list').style.transform || '', '', '네이티브 뒤로가기가 중간 밀기를 끊어도 목록 레이어가 남지 않는다'); cleanup();
  }
  const { ResizableWorkspace } = await vite.ssrLoadModule('/src/components/ResizableWorkspace.tsx');
  for (const state of [{ mobileReaderOpen: true }, { inactive: true }, {}]) {
    const html = renderToStaticMarkup(React.createElement(ResizableWorkspace, { userId: 'test', isDark: false, ...state, children: React.createElement('button', null, '기사') }));
    const { document } = parseHTML(html), list = document.querySelector('#feed-article-list');
    assert.equal(list.closest('[inert]'), null, '목록의 네이티브 스크롤 영역은 비활성화하지 않는다');
    assert.equal(list.firstElementChild.hasAttribute('inert'), Boolean(state.inactive), '본문을 여닫을 때는 목록 글의 터치 영역을 바꾸지 않는다');
    assert.equal(list.getAttribute('aria-hidden'), state.mobileReaderOpen ? 'true' : null, '본문 뒤의 목록을 접근성 트리에서 숨긴다');
    assert.equal(list.getAttribute('tabindex'), state.mobileReaderOpen || state.inactive ? '-1' : '0', '목록 컨테이너는 목록 화면에서만 탭으로 포커스할 수 있다');
  }
  console.log('통과: 길게 누른 웹뷰 밀기·종료 확인·취소·다른 프레임 무시·바뀐 프레임과 지워진 덮개의 남은 터치 정리·기록 이동 정리·스크롤 영역과 배경 포커스 분리.');
  {
    // 휴대폰에서 글 위에 쌓인 X 글·프로필을 밀면 목록이 아니라 바로 아래 쌓인 앞 화면이 드러난다.
    const s = setup(true, `<div inert><section class="feedex-article-reader under"><div class="feedex-linked-post-header"></div></section></div>`);
    s.pager.scrollLeft = 221; s.pager.dispatchEvent(new s.window.Event('scroll'));
    const [under, top] = s.document.querySelectorAll('.feedex-article-reader');
    assert.equal(top.style.transform, 'translate3d(172px, 0, 0)', '위 화면이 손가락을 따라간다');
    assert.match(under.style.transform, /^translate3d\(-/, '바로 아래 쌓인 화면이 왼쪽에서 따라 들어온다');
    assert.equal(s.document.querySelector('.feedex-feed-list').style.transform || '', '', '목록은 움직이지 않는다');
    s.tick(150); s.tick(230); assert.equal(s.backs(), 1); assert.equal(under.style.transform || '', '', '돌아온 아래 화면은 변형을 푼다'); s.cleanup();
  }
} finally { globalThis.ResizeObserver = previousObserver; await vite.close(); }
