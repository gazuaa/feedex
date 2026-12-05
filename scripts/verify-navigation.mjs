import assert from 'node:assert/strict';
import { createServer } from 'vite';

const vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false }, appType: 'custom', logLevel: 'silent' });
try {
  const { MobileNavigation } = await vite.ssrLoadModule('/src/client/navigation.ts');
  const { bindSwipeBack, rememberClosingReader } = await vite.ssrLoadModule('/src/client/swipeBack.ts');
  const library = { scope: 'all', folderId: null, feedId: null, search: '', unread: false, articleId: null, library: true };
  const list = { ...library, scope: 'folder', folderId: 'crypto', library: false };
  const a = { ...list, articleId: 'article-a' }, b = { ...list, articleId: 'article-b' };
  const entries = [null]; let index = 0, location = library, scroll = 0, navigation, deferredBack = null, childHistory = 0;
  const history = {
    get length() { return entries.length; },
    get state() { return entries[index]; },
    replaceState(state) { entries[index] = structuredClone(state); },
    pushState(state) { entries.splice(index + 1); entries.push(structuredClone(state)); index++; },
    go(delta) {
      // 원문 프레임의 기록을 지나면 바깥 페이지에는 popstate가 오지 않는다.
      if (delta === -1 && childHistory > 0) { childHistory--; return; }
      assert.ok(index + delta >= 0 && index + delta < entries.length);
      const pop = () => { index += delta; navigation.pop(this.state); };
      if (deferredBack) deferredBack.push(pop);
      else pop();
    },
  };
  const restore = (next, position) => { location = next; scroll = position; };
  navigation = new MobileNavigation(history, 'owner', library, restore);
  assert.equal(navigation.canGoBack(), false, 'swiping at the root must not leave the app');
  const open = (next, top = 0) => { location = next; navigation.record(next, top); };
  const back = () => { history.go(-1); navigation.record(location); };
  const forward = () => { history.go(1); navigation.record(location); };
  open(list); open(a, 620); open(b);
  assert.equal(navigation.canGoBack(), true);
  assert.equal(entries.length, 4);
  assert.equal(navigation.forwardArticle(), null, 'nothing reopens without a forward step');
  back(); assert.deepEqual(location, a);
  assert.equal(navigation.forwardArticle(), b.articleId, 'the forward step names the article it reopens');
  back(); assert.deepEqual(location, list); assert.equal(scroll, 620);
  assert.equal(navigation.forwardArticle(), a.articleId);
  back(); assert.deepEqual(location, library);
  assert.equal(navigation.forwardArticle(), null, 'a forward step that opens a list reopens no article');
  forward(); assert.deepEqual(location, list);
  forward(); assert.deepEqual(location, a);
  forward(); assert.deepEqual(location, b);
  // 닫기는 원문 프레임을 먼저 지운 뒤, 열었던 글들을 건너뛰고 목록 기록으로 돌아간다.
  deferredBack = [];
  open(list);
  navigation.record(location);
  assert.equal(deferredBack.length, 1);
  assert.deepEqual(location, list, '기록 이동을 기다리는 동안에도 목록이 보여야 한다');
  deferredBack[0]();
  deferredBack = null;
  navigation.record(location);
  assert.deepEqual(location, list);
  assert.equal(index, 1); assert.equal(scroll, 620);
  open(a, 620);
  childHistory = 1;
  open(list);
  assert.equal(index, 2);
  const resumed = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('목록 기록으로 돌아오지 않았다')), 1000);
    deferredBack = { push: (pop) => { clearTimeout(timeout); pop(); resolve(); } };
  });
  await resumed;
  deferredBack = null;
  assert.equal(index, 1, '원문 기록이 바깥 페이지의 popstate를 소비해도 목록으로 돌아간다');
  assert.equal(scroll, 620);
  open(library); assert.equal(index, 0);
  forward();
  const stepsBefore = entries.length;
  open({ ...list, unread: true });
  const unread = location;
  open({ ...unread, search: 'b' }); open({ ...unread, search: 'bitcoin' });
  assert.equal(index, 1); assert.equal(entries.length, stepsBefore, 'switching to the unread tab and typing replace the list entry');
  open({ ...location, articleId: 'read-article' }, 300);
  back(); assert.equal(location.search, 'bitcoin'); assert.equal(location.unread, true); assert.equal(scroll, 300);
  back(); assert.equal(location.library, true, 'swiping back from a list goes to the library, not to the previous tab');
  forward(); forward();
  {
    // 아래 막대의 전체·안 읽음·저장 탭은 뒤로 가기 단계를 만들지 않는다. 전체 글의 저장 탭은 범위가 'saved'로 바뀐다.
    const before = { location, scroll, entries: entries.length, index, deferred: deferredBack };
    const tabEntries = [null]; let tabIndex = 0, tabLocation = library;
    const tabHistory = {
      get length() { return tabEntries.length; }, get state() { return tabEntries[tabIndex]; },
      replaceState(state) { tabEntries[tabIndex] = structuredClone(state); },
      pushState(state) { tabEntries.splice(tabIndex + 1); tabEntries.push(structuredClone(state)); tabIndex++; },
      go(delta) { tabIndex += delta; tabs.pop(this.state); },
    };
    const tabs = new MobileNavigation(tabHistory, 'owner', library, (next) => { tabLocation = next; });
    const show = (next) => { tabLocation = next; tabs.record(next, 0); };
    const all = { ...library, library: false };
    show(all); assert.equal(tabEntries.length, 2);
    show({ ...all, unread: true }); show({ ...all, scope: 'saved' }); show(all); show({ ...all, unread: true });
    assert.equal(tabEntries.length, 2, 'switching tabs on the all list adds no back steps');
    assert.equal(tabs.backTarget(), 'library');
    tabs.back(); tabs.record(tabLocation); assert.equal(tabLocation.library, true, 'back goes to the library, not to the previous tab');
    const feed = { ...list, scope: 'feed', folderId: null, feedId: 'news' };
    show(feed); const steps = tabEntries.length;
    show({ ...feed, unread: true }); show({ ...feed, saved: true }); show(feed);
    assert.equal(tabEntries.length, steps, 'switching tabs inside a feed adds no back steps either');
    show({ ...feed, feedId: 'other' }); assert.equal(tabEntries.length, steps + 1, 'opening another feed is still a back step');
    // 뒤로·앞으로 가기는 탭을 바꾸지 않는다. 되살린 칸은 지금 보이는 탭으로 거른다.
    const go = (delta) => { tabHistory.go(delta); tabs.record(tabLocation); };
    const story = { ...feed, feedId: 'other', articleId: 'story' };
    show(story); go(-1); show({ ...tabLocation, unread: true });
    go(-1); assert.equal(tabLocation.unread, true, 'going back keeps the unread tab');
    assert.equal(tabLocation.feedId, 'news');
    go(1); assert.equal(tabLocation.unread, true, 'going forward keeps the unread tab');
    go(1); assert.equal(tabLocation.articleId, 'story'); assert.equal(tabLocation.unread, true, 'the reopened article keeps the tab too');
    go(-1); show({ ...tabLocation, unread: false, saved: true });
    go(-1); assert.equal(tabLocation.saved, true, 'the saved tab of a feed stays on going back');
    assert.equal(tabLocation.unread, false);
    tabs.back(); tabs.record(tabLocation); tabs.back(); tabs.record(tabLocation);
    assert.equal(tabLocation.library, true); assert.equal(tabLocation.scope, 'saved', 'the saved tab of a feed shows the saved articles in the library');
    assert.equal(tabLocation.saved, false);
    const libraryStep = tabEntries.length;
    show({ ...tabLocation, scope: 'all' }); show({ ...tabLocation, unread: true }); show({ ...tabLocation, unread: false });
    assert.equal(tabEntries.length, libraryStep, 'switching tabs in the library adds no back steps');
    go(1); assert.equal(tabLocation.feedId, 'news'); assert.equal(tabLocation.saved, false, 'a list reopened from the all tab drops the saved filter');
    go(1); assert.equal(tabLocation.feedId, 'other'); assert.equal(tabLocation.unread, false);
    {
      // 예전 판은 보관함에서 탭을 바꿀 때마다 기록 칸을 쌓았다. 그 칸들은 탭을 맞추면 지금 화면과 같으니 건너뛴다.
      const stale = (index, location) => ({ sfeedNavigation: { version: 1, account: 'owner', index, location, list: location.library ? null : index, library: location.library ? null : index - 1, scroll: 0 } });
      const oldEntries = [stale(0, library), stale(1, { ...library, unread: true }), stale(2, library), stale(3, { ...feed, library: false })];
      let oldIndex = 3, oldLocation = feed;
      const oldHistory = {
        get length() { return oldEntries.length; }, get state() { return oldEntries[oldIndex]; },
        replaceState(state) { oldEntries[oldIndex] = structuredClone(state); },
        pushState(state) { oldEntries.splice(oldIndex + 1); oldEntries.push(structuredClone(state)); oldIndex++; },
        go(delta) { oldIndex += delta; old.pop(this.state); },
      };
      const old = new MobileNavigation(oldHistory, 'owner', feed, (next) => { oldLocation = next; });
      const move = (delta) => { oldHistory.go(delta); old.record(oldLocation); };
      move(-1); assert.equal(oldIndex, 2); assert.equal(oldLocation.library, true);
      move(-1); assert.equal(oldIndex, 0, 'going back passes over library steps that differ only by tab');
      assert.equal(oldLocation.unread, false);
      assert.equal(old.canGoBack(), false);
      assert.equal(old.canGoForward(), true);
      move(1); assert.equal(oldIndex, 3, 'going forward passes over them too'); assert.equal(oldLocation.feedId, 'news');
      move(-1); assert.equal(oldIndex, 2);
      assert.equal(old.canGoBack(), false, 'no swipe back when every earlier step shows the same screen');
      old.record({ ...oldLocation, unread: true });
      assert.equal(old.canGoForward(), true, 'the feed list ahead still differs');
      move(1); assert.equal(oldIndex, 3); assert.equal(oldLocation.unread, true, 'the reopened list keeps the new tab');
      assert.equal(old.canGoForward(), false);
    }
    assert.deepEqual({ location, scroll, entries: entries.length, index, deferred: deferredBack }, before);
  }
  {
    // 리더 안에서 연 화면(X 글, 그 안의 다음 글, X 프로필)은 기록을 한 칸씩 쌓아 뒤로 가기가 바로 전 화면으로 간다.
    const layerEntries = [null]; let layerIndex = 0, shown = library, nav;
    const layerHistory = {
      get length() { return layerEntries.length; }, get state() { return layerEntries[layerIndex]; },
      replaceState(state) { layerEntries[layerIndex] = structuredClone(state); },
      pushState(state) { layerEntries.splice(layerIndex + 1); layerEntries.push(structuredClone(state)); layerIndex++; },
      go(delta) { layerIndex += delta; nav.pop(this.state); },
    };
    nav = new MobileNavigation(layerHistory, 'owner', library, (next) => { shown = next; });
    const show = (next) => { shown = next; nav.record(next, 0); };
    show(list); show(a);
    const open = [];
    const xPost = nav.pushLayer(() => open.push('closed x post'));
    const nextPost = nav.pushLayer(() => open.push('closed next post'));
    assert.equal(layerIndex, 4); assert.deepEqual(layerHistory.state.sfeedNavigation.location, a, '쌓은 칸은 같은 글을 가리킨다');
    // iOS 가장자리 밀기(브라우저 뒤로 가기)는 바로 전 글로 간다.
    layerHistory.go(-1); nav.record(shown);
    assert.deepEqual(open, ['closed next post']); assert.deepEqual(shown, a, '목록으로 가지 않는다');
    // 같은 밀기로 화면도 뒤로 가려 하면(앱의 밀기와 iOS 밀기가 함께 움직임) 또 가지 않는다.
    xPost.back(); assert.equal(layerIndex, 3); assert.deepEqual(open, ['closed next post']);
    nextPost.back(); assert.equal(layerIndex, 3, '이미 닫힌 화면의 뒤로 가기는 아무것도 하지 않는다');
    const realNow = performance.now; performance.now = () => realNow.call(performance) + 5000;
    try {
      // 단추로 뒤로 가도 기록으로 간다. 다음 뒤로 가기는 그때 목록으로 간다.
      xPost.back(); nav.record(shown);
      assert.deepEqual(open, ['closed next post', 'closed x post']); assert.equal(layerIndex, 2); assert.deepEqual(shown, a);
      nav.back(); nav.record(shown); assert.deepEqual(shown, list);
      // 화면이 기록 이동 없이 사라지면(다른 글을 고름) 남은 칸은 뒤로 갈 때 건너뛴다.
      show(a); const profile = nav.pushLayer(() => open.push('closed profile'));
      profile.release(); show(b);
      layerHistory.go(-1); nav.record(shown);
      assert.deepEqual(shown, a); assert.equal(layerHistory.state.sfeedNavigation.layer ?? 0, 0, '닫힌 화면의 칸에 머물지 않는다');
      assert.equal(open.length, 2);
      // 열린 화면이 있으면 앱의 밀기(back)도 그 화면부터 닫는다. 리더를 닫으면 쌓인 칸을 건너뛰고 목록으로 간다.
      const again = nav.pushLayer(() => open.push('closed again'));
      nav.back(); nav.record(shown); assert.deepEqual(open.at(-1), 'closed again'); assert.deepEqual(shown, a);
      nav.pushLayer(() => open.push('never'));
      show(list); assert.deepEqual(shown, list); assert.equal(layerHistory.state.sfeedNavigation.layer ?? 0, 0);
      assert.ok(!open.includes('never'));
      again.release();
      // 화면을 연 뒤 창이 넓어져 휴대폰 기록을 더 쓰지 않으면, 뒤로 단추는 기록을 건드리지 않고 그 화면을 바로 닫는다.
      show(a); const wide = nav.pushLayer(() => open.push('closed after widening')); const at = layerIndex;
      nav.retire(); wide.back();
      assert.equal(open.at(-1), 'closed after widening'); assert.equal(layerIndex, at);
    } finally { performance.now = realNow; }
  }
  // 다시 불러와도 본문을 저장하지 않고 ID만으로 지금 보던 리더를 되살릴 수 있다.
  navigation = new MobileNavigation(history, 'owner', library, restore);
  assert.equal(location.articleId, 'read-article'); assert.equal(scroll, 300, 'an ordinary reload keeps the list place behind the article');
  // 새 버전으로 바꾸느라 새로 고쳤으면 글은 되살리되 뒤의 글 목록은 맨 위에서 보여 준다.
  navigation = new MobileNavigation(history, 'owner', library, restore, true);
  assert.equal(location.articleId, 'read-article'); assert.equal(scroll, 0, 'after an update reload the list starts at the top');
  assert.equal(history.state.sfeedNavigation.scroll, 0);
  navigation.record(location);
  assert.ok(!JSON.stringify(history.state).includes('content_html'));
  // 다른 계정으로 로그인하면 이전 계정의 리더를 되살리지 않는다.
  navigation = new MobileNavigation(history, 'another-account', library, restore);
  assert.equal(history.state.sfeedNavigation.account, 'another-account');
  assert.deepEqual(history.state.sfeedNavigation.location, library);
  back(); assert.equal(location.articleId, null); assert.equal(location.library, true);
  // 보관함에는 글 목록이 없으므로, 목록의 검색어는 보관함을 거쳐 다음 목록으로 이어진다.
  open({ ...list, search: 'eth' }); open({ ...location, library: true }); navigation.record(location);
  assert.equal(location.library, true); assert.equal(location.search, 'eth', 'going back to the library keeps the search');
  assert.equal(history.state.sfeedNavigation.location.search, 'eth');
  open({ ...location, scope: 'feed', folderId: null, feedId: 'other', library: false });
  back(); assert.equal(location.library, true); assert.equal(location.search, 'eth');
  forward(); assert.equal(location.feedId, 'other'); assert.equal(location.search, 'eth');

  // 설치된 터치 리스너를 실제와 같은 이벤트 경로로 시험한다.
  const doc = new EventTarget(), view = new EventTarget();
  view.innerWidth = 390; view.visualViewport = { scale: 1 };
  view.getComputedStyle = (node) => ({ overflowX: node.horizontal ? 'auto' : 'visible' });
  doc.defaultView = view; doc.querySelector = () => null; doc.querySelectorAll = () => []; doc.getSelection = () => null;
  const container = {};
  const target = { parentElement: null, scrollWidth: 100, clientWidth: 100, horizontal: false, control: false,
    closest(selector) { return selector.startsWith('.feedex-feed-list') ? container : this.control ? {} : null; } };
  let backs = 0, allowed = true;
  const unbind = bindSwipeBack(doc, { canGoBack: () => allowed, back: () => backs++ });
  const touch = (type, x, y, time, options = {}) => {
    const event = new Event(type, { cancelable: options.cancelable !== false });
    Object.defineProperties(event, { target: { value: target }, timeStamp: { value: time },
      touches: { value: type === 'touchend' ? [] : Array.from({ length: options.fingers ?? 1 }, () => ({ clientX: x, clientY: y })) },
      changedTouches: { value: [{ clientX: x, clientY: y }] } });
    doc.dispatchEvent(event); return event;
  };
  const swipe = (fromX, fromY, toX, toY, duration = 240, options = {}) => {
    touch('touchstart', fromX, fromY, 0, options);
    const move = touch('touchmove', toX, toY, duration / 2, options);
    const end = touch('touchend', toX, toY, duration, options);
    return { move, end };
  };
  const ordinary = swipe(95, 300, 240, 310);
  assert.equal(backs, 1); assert.equal(ordinary.move.defaultPrevented, true); assert.equal(ordinary.end.defaultPrevented, true);
  const vertical = swipe(95, 300, 105, 500);
  assert.equal(vertical.move.defaultPrevented, false); assert.equal(backs, 1);
  for (const gesture of [[10, 300, 200, 300], [95, 300, 125, 300], [95, 300, 240, 500], [240, 300, 95, 300]]) swipe(...gesture);
  swipe(95, 300, 240, 300, 1200); swipe(95, 300, 240, 300, 240, { fingers: 2 });
  // 브라우저가 이벤트를 취소할 수 없게 만든 뒤에도, 손가락을 잡고 있던 가로 밀기는 놓을 때 뒤로 간다.
  swipe(95, 300, 240, 300, 240, { cancelable: false }); assert.equal(backs, 2);
  backs = 1;
  assert.equal(backs, 1, 'edge, short, diagonal, leftward, long and pinch gestures do not navigate');
  target.control = true; swipe(95, 300, 240, 300); target.control = false;
  target.horizontal = true; target.scrollWidth = 500; swipe(95, 300, 240, 300); target.horizontal = false;
  view.visualViewport.scale = 1.5; swipe(95, 300, 240, 300); view.visualViewport.scale = 1;
  allowed = false; swipe(95, 300, 240, 300); allowed = true;
  touch('touchstart', 95, 300, 0); view.dispatchEvent(new Event('popstate')); touch('touchend', 240, 300, 240);
  assert.equal(backs, 1, 'controls, horizontal content, zoom, root and a native history traversal are preserved');
  unbind(); swipe(95, 300, 240, 300); assert.equal(backs, 1, 'listeners are removed after logout or switching to desktop');
  // 왼쪽으로 밀면 뒤로 갔던 화면으로 다시 간다.
  let forwards = 0, canForward = true;
  const unbindForward = bindSwipeBack(doc, { canGoBack: () => false, back: () => backs++, canGoForward: () => canForward, forward: () => forwards++ });
  swipe(240, 300, 95, 305); assert.equal(forwards, 1, 'a leftward swipe goes forward');
  swipe(240, 300, 215, 300); swipe(240, 300, 95, 500); swipe(95, 300, 240, 300);
  canForward = false; swipe(240, 300, 95, 300);
  assert.equal(forwards, 1, 'short, diagonal, rightward swipes and a missing forward entry do not go forward');
  // 화면이 있으면 다시 열 화면 자리의 판이 손가락을 따라 들어오고, 끝까지 들인 뒤 앞으로 간다. 새 화면이 그려지면 판을 걷는다.
  {
    canForward = true; forwards = 0;
    const sheets = [];
    doc.body = { appendChild: (node) => sheets.push(node) };
    doc.createElement = () => { const node = { style: {}, attributes: {}, removed: false, setAttribute(name, value) { this.attributes[name] = value; }, remove() { this.removed = true; } }; return node; };
    view.setTimeout = (fn, ms) => setTimeout(fn, ms); view.clearTimeout = (id) => clearTimeout(id); view.requestAnimationFrame = (fn) => setTimeout(fn, 0);
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    touch('touchstart', 240, 300, 0); touch('touchmove', 140, 302, 100);
    assert.equal(sheets.length, 1, 'a leftward drag shows the incoming sheet');
    assert.equal(sheets[0].style.transform, 'translate3d(290px, 0, 0)', 'the sheet follows the finger from the right edge');
    touch('touchend', 95, 305, 240);
    assert.equal(forwards, 0, 'it slides the sheet in before going forward');
    assert.equal(sheets[0].style.transform, 'translate3d(0px, 0, 0)');
    await wait(260); assert.equal(forwards, 1, 'it goes forward once the sheet covers the screen');
    view.dispatchEvent(new Event('popstate'));
    await wait(120); assert.equal(sheets[0].style.opacity, '0', 'the sheet fades once the next screen has drawn');
    await wait(220); assert.equal(sheets[0].removed, true, 'the sheet is removed');
    // 짧게 끌다 놓으면 판이 돌아가고 앞으로 가지 않는다.
    touch('touchstart', 240, 300, 0); touch('touchmove', 210, 301, 100); touch('touchend', 215, 301, 400);
    await wait(300); assert.equal(sheets[1].removed, true); assert.equal(forwards, 1, 'a short drag puts the sheet back');
    // 화면 가운데에서 짧고 빠르게 튕겨도 앞으로 간다.
    touch('touchstart', 200, 300, 0); touch('touchmove', 180, 301, 40); touch('touchmove', 150, 302, 80); touch('touchend', 120, 302, 120);
    await wait(260); assert.equal(forwards, 2, 'a short, quick flick from the middle goes forward');
    view.dispatchEvent(new Event('popstate')); await wait(350);
    // 글 프레임(웹 보기, X 글 화면) 위에서 시작한 밀기는 프레임이 알려 주는 손가락 위치로 앞으로 간다.
    const frameWindow = {}, strangerWindow = {};
    const savedAll = doc.querySelectorAll;
    doc.querySelectorAll = (selector) => selector === 'iframe' ? [{ contentWindow: frameWindow }] : [];
    const frameTouch = (type, x, y, t, n = type === 'end' ? 0 : 1, source = frameWindow) => {
      const event = new Event('message');
      Object.defineProperties(event, { data: { value: { sfeedTouch: { type, x, y, t, n, width: 390 } } }, source: { value: source } });
      view.dispatchEvent(event);
    };
    frameTouch('start', 260, 400, 0); frameTouch('move', 240, 401, 50); frameTouch('move', 120, 403, 150);
    assert.equal(sheets.at(-1).style.transform, 'translate3d(250px, 0, 0)', 'a drag over a framed page moves the sheet');
    frameTouch('end', 100, 404, 220);
    await wait(260); assert.equal(forwards, 3, 'a leftward swipe over a framed page goes forward');
    view.dispatchEvent(new Event('popstate')); await wait(350);
    frameTouch('start', 260, 400, 0); frameTouch('move', 250, 470, 50); frameTouch('move', 140, 600, 150); frameTouch('end', 120, 620, 220);
    frameTouch('start', 260, 400, 0, 1, strangerWindow); frameTouch('move', 240, 401, 50, 1, strangerWindow); frameTouch('move', 100, 401, 150, 1, strangerWindow); frameTouch('end', 90, 401, 200, 0, strangerWindow);
    await wait(300); assert.equal(forwards, 3, 'vertical scrolls in a frame and messages from unknown windows do not go forward');
    doc.querySelectorAll = savedAll;
    delete doc.body; delete doc.createElement;
  }
  unbindForward();
  // 글 화면이 닫히는 순간 사본을 떠 두고, 앞으로 가면 그 글이 다시 열릴 때 판에 사본이 바로 보인다.
  {
    let forwardArticle = 'a1';
    const sheets = [];
    doc.body = { appendChild: (node) => sheets.push(node) };
    doc.createElement = () => ({ style: {}, children: [], setAttribute() {}, appendChild(child) { this.children.push(child); }, remove() { this.removed = true; } });
    const element = (attributes = {}, classes = []) => ({ attributes, classList: { contains: (name) => classes.includes(name) }, hasAttribute(name) { return name in this.attributes; }, getAttribute(name) { return this.attributes[name] ?? null; }, setAttribute(name, value) { this.attributes[name] = value; }, removeAttribute(name) { delete this.attributes[name]; } });
    const frame = element({ srcdoc: '<p>reply</p>', sandbox: 'allow-scripts' }), site = element({ src: 'https://example.com/', sandbox: 'allow-scripts allow-same-origin' }, ['feedex-web-frame']);
    const video = element({ src: 'https://www.youtube-nocookie.com/embed/x?autoplay=1' });
    const pagerBack = { style: {} };
    const copy = { ...element(), style: { removeProperty() {} }, querySelectorAll: (selector) => selector === 'iframe' ? [frame, site, video] : selector === '.feedex-web-pager-back' ? [pagerBack] : [] };
    const reader = { isConnected: true, closest: () => null, cloneNode: () => copy, querySelectorAll: (selector) => selector === 'iframe' ? [{}, { src: 'https://example.com/' }, { src: 'https://www.youtube-nocookie.com/embed/x?autoplay=1' }] : [] };
    const savedStyle = view.getComputedStyle;
    view.getComputedStyle = () => ({ overflowX: 'visible', position: 'fixed', colorScheme: 'dark' });
    const unbindCopy = bindSwipeBack(doc, { canGoBack: () => false, back() {}, canGoForward: () => true, forward() {}, forwardArticle: () => forwardArticle });
    rememberClosingReader(reader, 'a1');
    await new Promise((resolve) => setTimeout(resolve, 700));
    assert.equal(sheets.length, 1, 'the closed article is drawn off screen soon after it closes, before any swipe');
    touch('touchstart', 240, 300, 0); touch('touchmove', 140, 302, 100);
    assert.equal(sheets.length, 1, 'the swipe uses the sheet drawn in advance');
    assert.equal(sheets.at(-1).children[0], copy, 'the forward sheet shows a copy of the article that will reopen');
    assert.equal(copy.attributes.inert, '', 'the copy cannot be used');
    assert.equal(frame.attributes.sandbox, '', 'framed copies draw without scripts');
    assert.match(frame.attributes.srcdoc, /<html data-sfeed-theme="dark">$/, 'framed copies keep the app theme');
    assert.equal(site.getAttribute('src'), 'https://example.com/', 'the original site loads again in the copy so the sheet is not blank');
    assert.equal(site.attributes.sandbox, '', 'but without scripts, so it cannot add history steps or play sound');
    assert.equal(video.hasAttribute('src'), false, 'other outside frames such as videos stay empty');
    assert.equal(pagerBack.style.display, 'none', 'the web pager shows its page first without relying on a scroll position');
    touch('touchend', 235, 302, 600);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(sheets[0].removed, undefined, 'a sheet drawn in advance stays ready after a short drag');
    assert.equal(sheets[0].style.transform, 'translate3d(calc(100% - 1px),0,0)', 'and waits again with 1px on screen so WebKit keeps drawing its frames');
    assert.equal(sheets[0].style.opacity, '0.01', 'nearly clear, so that pixel is hidden');
    // 앞으로 가면 다른 글이 열리거나 앞으로 갈 글이 없으면 사본을 쓰지 않는다.
    forwardArticle = 'b2';
    touch('touchstart', 240, 300, 0); touch('touchmove', 140, 302, 100);
    assert.equal(sheets.at(-1).children.length, 0, 'a copy of another article is not shown');
    assert.equal(sheets[0].removed, true, 'the unused sheet drawn in advance is dropped');
    touch('touchend', 235, 302, 600);
    forwardArticle = null; rememberClosingReader(reader, 'c3');
    await new Promise((resolve) => setTimeout(resolve, 700));
    assert.equal(sheets.length, 2, 'nothing is drawn in advance when no forward step reopens that article');
    // 컴퓨터 화면처럼 글 화면이 고정 화면이 아니면 사본을 뜨지 않는다.
    view.getComputedStyle = () => ({ overflowX: 'visible', position: 'relative' });
    forwardArticle = 'd4'; rememberClosingReader(reader, 'd4');
    touch('touchstart', 240, 300, 0); touch('touchmove', 140, 302, 100);
    assert.equal(sheets.at(-1).children.length, 0, 'a reader that is not a full-screen layer is not copied');
    touch('touchend', 235, 302, 600);
    unbindCopy();
    rememberClosingReader(reader, 'e5');
    view.getComputedStyle = savedStyle;
    delete doc.body; delete doc.createElement;
  }

  const { app } = await vite.ssrLoadModule('/src/server/app.ts');
  const { LocalD1Database } = await vite.ssrLoadModule('/src/server/localD1.ts');
  const db = new LocalD1Database(':memory:', 'migrations/0001_schema.sql');
  const env = { DB: db, ALLOW_QUICK_LOGIN: 'true' };
  const login = async (email) => (await app.request('/api/auth/google/quick', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }) }, env)).json();
  const owner = await login('history@example.test'), other = await login('other-history@example.test');
  const now = new Date().toISOString();
  await db.prepare('INSERT INTO feeds(id,xml_url,title,created_at) VALUES(?,?,?,?)').bind('history-feed', 'https://example.test/feed', 'History', now).run();
  await db.prepare('INSERT INTO subscriptions(id,user_id,feed_id,created_at) VALUES(?,?,?,?)').bind('history-sub', owner.user.id, 'history-feed', now).run();
  await db.prepare('INSERT INTO articles(id,feed_id,guid,title,url,published_at,created_at) VALUES(?,?,?,?,?,?,?)').bind('history-article', 'history-feed', 'history', 'Restored article', 'https://example.test/post', now, now).run();
  await db.prepare('INSERT INTO article_states(user_id,article_id,is_read,is_saved) VALUES(?,?,1,1)').bind(owner.user.id, 'history-article').run();
  const query = '/api/articles?articleId=history-article&scope=saved&unreadOnly=true&search=does-not-match&before=1900';
  const get = async (token, url = query) => (await app.request(url, { headers: { authorization: `Bearer ${token}` } }, env)).json();
  const restored = await get(owner.token);
  assert.equal(restored.articles[0].id, 'history-article');
  assert.equal(restored.articles[0].is_read, true); assert.equal(restored.articles[0].is_saved, true);
  assert.equal((await get(other.token)).articles.length, 0, 'a single-article lookup still requires a subscription');
  assert.equal((await get(owner.token, '/api/articles?unreadOnly=true')).articles.length, 0, 'history restoration must not mark read articles unread');
  assert.equal((await app.request(query, {}, env)).status, 401);
  console.log('PASS: ordinary right-swipe Back; native gesture, vertical scroll, horizontal content, controls and pinch preservation; mobile history, scroll/filter restoration, searches carried through the library, tab switches that add no back steps, reload (list at the top after an update reload) and account isolation.');
} finally { await vite.close(); }
