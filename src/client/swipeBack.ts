interface Point { x: number; y: number; time: number }
export function isBackSwipe(start: Point, end: Point) {
  const dx = end.x - start.x, dy = Math.abs(end.y - start.y);
  return dx >= 64 && dx > dy * 1.8 && end.time - start.time <= 900;
}

/** 느리게 천천히 끌어도 화면의 이 비율만큼 움직이면 뒤로 간다. */
export const COMMIT_SHARE = 0.4;
const PARALLAX = 0.3;
export const DURATION = 220;
/** 피드엑스 밀기를 마친 뒤 iOS 자체 뒤로 가기가 먼저 일어나는지 지켜보는 시간. */
const NATIVE_BACK_WAIT = 260;
const EASING = 'cubic-bezier(.2, .8, .2, 1)';

export interface SwipeNavigation {
  canGoBack(): boolean;
  back(): void;
  /** 뒤로 갔던 화면으로 다시 가는 왼쪽 밀기. 지원하지 않으면 생략한다. */
  canGoForward?(): boolean;
  forward?(): void;
  /** 목록에서 뒤로 가는 곳: 보관함 또는 목록의 이전 상태. */
  backTarget?(): 'library' | 'other';
  /** 앞으로 가면 다시 열릴 글의 번호. 지금 보고 있는 글이면(글 위에 쌓인 화면 등) null. 판에 그릴 사본을 찾는 데 쓴다. */
  forwardArticle?(): string | null;
}

// 떠나는 화면은 손가락을 따라가고, 돌아갈 화면은 iOS 내비게이션처럼
// 왼쪽 조금 떨어진 곳에서 미끄러져 들어온다.
interface SwipeScene { top: HTMLElement[]; under: HTMLElement[]; revealLibrary: boolean }

/**
 * 휴대폰에서는 글 안에서 연 화면(X 글, X 프로필)이 앞 화면을 지우지 않고 그 위에 쌓인다. 앞 화면은 inert 감싸개 안에 남는다.
 * 밀 때 움직일 위 화면은 `from`이 든 화면(없으면 inert가 아닌 마지막 화면)이고, 드러날 아래 화면은 그 바로 앞에 쌓인 화면이다.
 * 쌓인 화면이 없을 때만 목록을 드러낸다.
 */
function readerScene(document: Document, from?: Element | null): SwipeScene | null {
  const view = document.defaultView;
  if (!view || view.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return null;
  const readers = Array.from(document.querySelectorAll<HTMLElement>('.feedex-article-reader'));
  const reader = from?.closest<HTMLElement>('.feedex-article-reader') ?? readers.filter((node) => !node.closest('[inert]')).at(-1);
  if (!reader || view.getComputedStyle(reader).position !== 'fixed' || !reader.querySelector('.feedex-reader, .feedex-linked-post-header')) return null;
  const below = readers[readers.indexOf(reader) - 1];
  if (below && view.getComputedStyle(below).position === 'fixed') return { top: [reader], under: [below], revealLibrary: false };
  const under = [document.querySelector<HTMLElement>('.feedex-workspace-header'), document.querySelector<HTMLElement>('.feedex-feed-list')];
  return { top: [reader], under: under.filter((node): node is HTMLElement => Boolean(node)), revealLibrary: false };
}

function findScene(document: Document, navigation: SwipeNavigation): SwipeScene | null {
  const view = document.defaultView;
  if (!view || view.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return null;
  const reader = readerScene(document);
  if (reader) return reader;
  const workspace = document.querySelector<HTMLElement>('.feedex-workspace');
  if (!workspace || navigation.backTarget?.() !== 'library') return null;
  const library = document.querySelector<HTMLElement>('.feedex-mobile-library');
  return { top: [workspace], under: library ? [library] : [], revealLibrary: true };
}

function present(document: Document, scene: SwipeScene) {
  const width = document.defaultView?.innerWidth || 1;
  const root = document.documentElement;
  // 글 화면을 밀어 닫는 동안은 'reader'로 표시한다. 글 안의 칸 스크롤(요약 칸 등)을 꺼서 iOS가 그 칸을 따로 그린 층이
  // 글 화면을 따라가지 못하고 목록 위에 남아 누르기를 가로막지 않게 한다(index.css 참고).
  if (!scene.revealLibrary) root.dataset.sfeedSwipe = 'reader';
  if (scene.revealLibrary) {
    root.dataset.sfeedSwipe = 'library';
    // 보통은 보관함이 목록을 덮는다. 아래에 드러나 있는 동안에는 목록이 위에 남는다.
    scene.top[0].style.zIndex = '41';
  }
  for (const node of [...scene.top, ...scene.under]) { node.style.willChange = 'transform'; node.style.transition = 'none'; }
  /** `topDx`는 위 화면만 다른 자리에 둘 때 쓴다(원문 웹 보기 참고). 아래 화면은 늘 `dx`를 따른다. */
  const place = (dx: number, animate: boolean, topDx = dx) => {
    const progress = Math.min(1, Math.max(0, dx / width));
    for (const node of [...scene.top, ...scene.under]) node.style.transition = animate ? `transform ${DURATION}ms ${EASING}` : 'none';
    for (const node of scene.top) {
      node.style.transform = `translate3d(${Math.max(0, topDx)}px, 0, 0)`;
    }
    for (const node of scene.under) node.style.transform = `translate3d(${-(1 - progress) * PARALLAX * width}px, 0, 0)`;
  };
  const clearNodes = (nodes: HTMLElement[]) => {
    for (const node of nodes) {
      for (const property of ['transform', 'transition', 'will-change', 'box-shadow', 'z-index']) node.style.removeProperty(property);
    }
  };
  // 돌아온 아래 화면은 정위치(0px)에 도착한 즉시 변형을 풀고, 떠나는 위 화면은 언마운트될 때까지 화면 밖에 유지한다.
  const clearUnder = () => clearNodes(scene.under);
  const clear = () => {
    clearNodes([...scene.top, ...scene.under]);
    delete root.dataset.sfeedSwipe;
  };
  return { width, place, clearUnder, clear };
}

/** 뒤로 가며 닫은 글 화면의 사본과, 가로로 넘기는 칸(웹 보기)의 위치(사본 안 요소 순서, 가로 위치). */
interface ScreenCopy { node: HTMLElement; scrolls: Array<[number, number]> }

/**
 * 닫히기 직전의 글 화면(reader)을 복사한다. 앞으로 가기 판이 이 사본을 보여 주어, 손가락을 따라 들어오는 판에 다시 열 글이 보인다.
 * 앞으로 가서 다시 열린 글은 맨 위에서 시작하므로, 사본도 세로 스크롤과 스크롤로 숨긴 막대를 처음 모습으로 둔다. 판을 걷을 때 화면이 튀지 않는다.
 * 사본 프레임은 스크립트 없이 그린다. 원문 사이트를 띄운 웹 보기 프레임은 같은 주소를 스크립트 없이 다시 불러온다.
 * 판은 글을 닫은 뒤 화면 밖에서 미리 그려 두므로, 밀 때쯤에는 페이지가 그려져 있다. 스크립트가 없으니 사이트가
 * 기록을 쌓거나 소리를 내지 못한다. 그 밖의 바깥 프레임(동영상 등)은 비워 둔다.
 */
function copyScreen(document: Document, reader: HTMLElement): ScreenCopy | null {
  const view = document.defaultView;
  if (!view || !reader.isConnected || view.getComputedStyle(reader).position !== 'fixed') return null;
  const scrolls: Array<[number, number]> = [];
  // 웹 보기 페이저(WebPager)는 넘김 위치 대신 아래에서 왼쪽 투명 칸을 숨겨 맞춘다.
  Array.from(reader.querySelectorAll<HTMLElement>('*')).forEach((element, index) => { if (element.scrollLeft > 0 && !element.classList.contains('feedex-web-pager')) scrolls.push([index, element.scrollLeft]); });
  const node = reader.cloneNode(true) as HTMLElement;
  // 웹 보기는 왼쪽의 투명한 뒤로 가기 칸 옆에 페이지가 있어, 페이저를 옆으로 넘겨 둬야 페이지가 보인다.
  // 화면 밖에 막 붙인 사본에서는 iOS가 그 넘김 위치를 지키지 않아 투명 칸만 보였다. 사본에서는 그 칸을 빼 페이지가 맨 앞에 오게 한다.
  for (const back of node.querySelectorAll<HTMLElement>('.feedex-web-pager-back')) back.style.display = 'none';
  for (const property of ['transform', 'transition', 'will-change', 'box-shadow', 'z-index']) node.style.removeProperty(property);
  const frames = Array.from(reader.querySelectorAll('iframe'));
  for (const element of node.querySelectorAll('[data-scroll-hidden], [data-sliding]')) { element.removeAttribute('data-scroll-hidden'); element.removeAttribute('data-sliding'); }
  Array.from(node.querySelectorAll('iframe')).forEach((frame, index) => {
    const source = frames[index];
    frame.setAttribute('sandbox', '');
    if (!source) { frame.removeAttribute('src'); return; }
    if (!frame.hasAttribute('srcdoc')) {
      if (!frame.classList.contains('feedex-web-frame') || !/^https?:/.test(source.src)) frame.removeAttribute('src');
      return;
    }
    // 사본 테마는 프레임 스크립트가 html에 data-sfeed-theme를 붙여 정한다(copyTheme.ts). 스크립트 없이 같게 하려고
    // 문서 끝에 html 시작 태그를 덧붙인다. 파서는 이 태그의 속성을 이미 있는 html 요소에 더한다.
    const theme = /dark/.test(view.getComputedStyle(source).colorScheme) ? 'dark' : 'light';
    frame.setAttribute('srcdoc', `${frame.getAttribute('srcdoc') ?? ''}<html data-sfeed-theme="${theme}">`);
  });
  for (const media of node.querySelectorAll<HTMLMediaElement>('video, audio')) { media.removeAttribute('autoplay'); media.preload = 'none'; }
  node.setAttribute('inert', '');
  node.setAttribute('aria-hidden', 'true');
  return { node, scrolls };
}

let closingReader: ((reader: HTMLElement, articleId: string) => void) | null = null;

/**
 * 글 화면이 사라지기 직전에 부른다(ArticleDrawer의 ref 정리). 휴대폰에서 밀기를 쓰는 동안에만 사본을 떠 둔다.
 * React는 요소를 문서에서 떼기 전에 ref 정리를 부르므로, 이때는 화면이 아직 그대로 붙어 있다.
 */
export function rememberClosingReader(reader: HTMLElement, articleId: string) {
  closingReader?.(reader, articleId);
}

/**
 * 판을 기다리는 자리에 둔다. iOS WebKit은 화면 밖에 완전히 나가 있거나 앱 뒤에 가려진 프레임을 그리지 않고,
 * 판이 들어와도 한동안 비워 둔다. 그래서 판의 왼쪽 1px만 화면 안, 앱 위에 걸쳐 두어 프레임이 미리 그려지게 하고,
 * 거의 투명하게 해 그 1px이 보이지 않게 한다.
 */
function restSheet(sheet: HTMLElement) {
  sheet.style.zIndex = '55';
  sheet.style.opacity = '0.01';
  sheet.style.transform = 'translate3d(calc(100% - 1px),0,0)';
}

/**
 * 앞으로 가기 판을 만들어 기다리는 자리(restSheet)에 둔다. 사본(copy)이 있으면 판에 그려 둔다.
 * 뒤로 간 직후에 미리 만들어 두면, 밀기 시작할 때 사본 프레임이 이미 그려져 있어 판에 글이 바로 보인다.
 */
function prepareSheet(document: Document, copy?: ScreenCopy | null) {
  const view = document.defaultView;
  if (!view || !document.body || view.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return null;
  const sheet = document.createElement('div');
  sheet.className = 'feedex-forward-sheet';
  sheet.setAttribute('aria-hidden', 'true');
  // 글 화면(z-50) 위, 대화상자 아래에 둔다.
  sheet.style.cssText = 'position:fixed;inset:0;pointer-events:none;background:var(--feedex-background,#fff)';
  restSheet(sheet);
  document.body.appendChild(sheet);
  if (copy) {
    sheet.appendChild(copy.node);
    const elements = copy.node.querySelectorAll<HTMLElement>('*');
    for (const [index, left] of copy.scrolls) if (elements[index]) elements[index].scrollLeft = left;
  }
  return sheet;
}

/**
 * 앞으로 가기 밀기의 화면. 지금 화면은 iOS처럼 왼쪽으로 조금 밀리고, 다시 열 화면 자리의 판(sheet)이 오른쪽에서 손가락을 따라 들어온다.
 * 다시 열 화면은 기록을 옮긴 뒤에야 그려지므로, 뒤로 갈 때 복사해 둔 그 화면을 판에 그린다. 사본이 없으면 배경색 판만 보인다.
 * 새 화면이 그려지면 판을 걷어 낸다. `keep`이면 되돌린 판을 지우지 않고 다시 화면 밖에 둔다(미리 그려 둔 판).
 */
function presentForward(document: Document, sheet: HTMLElement | null, keep = false) {
  const view = document.defaultView;
  if (!view || !sheet) return null;
  const width = view.innerWidth || 1;
  // 밀려날 지금 화면: 맨 위 글 화면, 없으면 열린 보관함, 없으면 목록.
  const reader = Array.from(document.querySelectorAll<HTMLElement>('.feedex-article-reader')).filter((node) => !node.closest('[inert]') && view.getComputedStyle(node).position === 'fixed').at(-1);
  const library = document.querySelector<HTMLElement>('.feedex-mobile-library-host[data-open] .feedex-mobile-library');
  const nodes = reader ? [reader] : library ? [library] : [document.querySelector<HTMLElement>('.feedex-workspace-header'), document.querySelector<HTMLElement>('.feedex-feed-list')].filter((node): node is HTMLElement => Boolean(node));
  sheet.style.boxShadow = '-6px 0 24px rgba(15,23,42,.16)';
  sheet.style.willChange = 'transform';
  sheet.style.opacity = '1';
  for (const node of nodes) { node.style.willChange = 'transform'; node.style.transition = 'none'; }
  /** `dx`는 손가락이 왼쪽으로 간 거리(음수)다. */
  const place = (dx: number, animate: boolean) => {
    const shift = Math.min(width, Math.max(0, -dx)), transition = animate ? `transform ${DURATION}ms ${EASING}` : 'none';
    sheet.style.transition = transition;
    sheet.style.transform = `translate3d(${width - shift}px, 0, 0)`;
    for (const node of nodes) { node.style.transition = transition; node.style.transform = `translate3d(${-(shift / width) * PARALLAX * width}px, 0, 0)`; }
  };
  const clearNodes = () => { for (const node of nodes) for (const property of ['transform', 'transition', 'will-change']) node.style.removeProperty(property); };
  const clear = () => {
    clearNodes();
    if (!keep) { sheet.remove(); return; }
    sheet.style.transition = 'none';
    restSheet(sheet);
    sheet.style.boxShadow = 'none';
    sheet.style.willChange = 'auto';
  };
  // 새 화면이 그려진 뒤: 밀어 둔 화면을 제자리로 돌리고(판이 덮고 있어 보이지 않는다) 판을 흐리게 걷어 낸다.
  const reveal = () => {
    clearNodes();
    sheet.style.transition = 'opacity 120ms ease-out';
    sheet.style.opacity = '0';
    view.setTimeout(() => sheet.remove(), 160);
  };
  return { width, sheet, place, clear, reveal };
}

/**
 * 이 모듈이 볼 수 없는 끌기에 쓰는, 열린 글의 뒤로 가기 슬라이드. 프레임 안 사이트 위에서
 * 끈 것은 앱에 스크롤로만 전달된다(WebPager 참고). 움직임이 없으면 null.
 */
export function presentReaderSlide(document: Document, from?: Element | null) {
  const scene = readerScene(document, from);
  return scene ? present(document, scene) : null;
}

// 보통의 오른쪽 밀기는 브라우저의 뒤로 가기와 같은 기록을 쓴다. 화면 가장자리는
// iOS에 맡겨서 한 동작이 두 이동 경로를 모두 일으키지 않게 한다.
export function bindSwipeBack(document: Document, navigation: SwipeNavigation) {
  const view = document.defaultView;
  if (!view) return () => {};
  let start: Point | null = null;
  let last: Point | null = null;
  let claimed = false;
  // 왼쪽으로 미는 앞으로 가기 동작. 다시 열 화면 자리의 판이 손가락을 따라 들어온다(presentForward).
  let forwardClaimed = false;
  let forwardStage: ReturnType<typeof presentForward> = null;
  let stage: ReturnType<typeof present> | null = null;
  let settling = false;
  // 뒤로 가며 닫은 글 화면의 사본(기록 번호별)과, 바로 다음 기록 화면의 사본을 미리 그려 둔 판.
  const copies = new Map<string, ScreenCopy>();
  let prepared: { at: string; copy: ScreenCopy; sheet: HTMLElement | null; timer?: number } | null = null;
  // 지금 쓰고 있는 판. 기록이 바뀌어도 이 판은 걷기 전까지 지우지 않는다.
  let activeSheet: HTMLElement | null = null;
  const dropPrepared = () => {
    if (!prepared) return;
    view.clearTimeout(prepared.timer);
    if (prepared.sheet !== activeSheet) prepared.sheet?.remove();
    prepared = null;
  };
  /** 앞으로 가기 판을 꺼낸다. 미리 그려 둔 판이 다음 기록의 것이면 그 판을 쓰고, 아니면 새로 만든다. */
  const openForward = () => {
    const next = navigation.forwardArticle?.() ?? null;
    if (prepared && prepared.at !== next) dropPrepared();
    // 미리 그리기 전에 밀기 시작했으면 지금 그린다.
    if (prepared && !prepared.sheet) { view.clearTimeout(prepared.timer); prepared.sheet = prepareSheet(document, prepared.copy); }
    const ready = prepared?.sheet ?? null;
    const stage = presentForward(document, ready ?? prepareSheet(document, next === null ? null : copies.get(next)), Boolean(ready));
    activeSheet = stage?.sheet ?? null;
    return stage;
  };
  // 기록이 바뀐 횟수와 이번 밀기를 시작할 때의 값. 홈 화면 앱에서는 iOS의 뒤로 가기 밀기가 같은 손짓으로
  // 함께 움직일 수 있어, 그쪽이 먼저 뒤로 갔으면 여기서 또 가지 않는다. 두 번 가면 목록을 지나 보관함이 열린다.
  let pops = 0, gesturePops = 0;
  const cancel = () => { start = null; last = null; claimed = false; forwardClaimed = false; };
  const point = (touch: Touch, time: number): Point => ({ x: touch.clientX, y: touch.clientY, time });
  // 끌던 화면을 제자리로 되돌리고, 끝나면 인라인 스타일을 지운다.
  const restore = () => {
    const current = stage;
    stage = null;
    if (!current) return;
    current.place(0, true);
    view.setTimeout(current.clear, DURATION + 40);
  };
  // 슬라이드를 마치고 뒤로 간 뒤, 기록 변경이 그려질 때까지 떠나는 화면을 옆에 두어
  // 다시 번쩍 나타나지 않게 한다.
  const commit = () => {
    const current = stage;
    stage = null;
    if (!current) { navigation.back(); return; }
    settling = true;
    current.place(current.width, true);
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      view.removeEventListener('popstate', settle);
      settling = false;
      current.clear();
    };
    const settle = () => view.requestAnimationFrame(() => view.requestAnimationFrame(finish));
    view.addEventListener('popstate', settle);
    view.setTimeout(() => {
      current.clearUnder();
      // iOS의 밀기는 손을 뗀 뒤 자기 애니메이션을 마치고 뒤로 간다. 그만큼 조금 더 기다려 보고 아무도 가지 않았을 때만 간다.
      view.setTimeout(() => {
        if (pops !== gesturePops) { settle(); return; }
        view.setTimeout(finish, 800);
        navigation.back();
      }, NATIVE_BACK_WAIT);
    }, DURATION);
  };
  const restoreForward = () => {
    const current = forwardStage;
    forwardStage = null;
    if (!current) return;
    current.place(0, true);
    view.setTimeout(() => { current.clear(); if (activeSheet === current.sheet) activeSheet = null; }, DURATION + 40);
  };
  // 판을 끝까지 들인 뒤 앞으로 가고, 새 화면이 그려지면 판을 걷는다.
  const commitForward = () => {
    const current = forwardStage;
    forwardStage = null;
    if (!current) { navigation.forward?.(); return; }
    settling = true;
    current.place(-current.width, true);
    let done = false, popped = false, frameLoaded = false;
    const finish = () => {
      if (done) return;
      done = true;
      view.removeEventListener('popstate', settle);
      document.removeEventListener('load', loaded, true);
      settling = false;
      if (prepared?.sheet === current.sheet) prepared = null;
      if (activeSheet === current.sheet) activeSheet = null;
      current.reveal();
    };
    // 다시 연 화면의 프레임(웹 보기, X 글)은 따로 그려진다. 그 프레임이 다 그려진 뒤에 판을 걷어, 빈 프레임이 비치지 않게 한다.
    const framed = () => Array.from(document.querySelectorAll<HTMLIFrameElement>('.feedex-article-reader iframe')).some((frame) => !frame.closest('[inert], .feedex-forward-sheet'));
    const loaded = (event: Event) => {
      const node = event.target as Element | null;
      if (node?.tagName !== 'IFRAME' || node.closest?.('.feedex-forward-sheet')) return;
      frameLoaded = true;
      if (popped) view.requestAnimationFrame(finish);
    };
    document.addEventListener('load', loaded, true);
    // 기록이 바뀐 뒤 React가 새 화면을 그릴 틈을 준다. 프레임이 없거나 이미 그려졌으면 바로 걷는다.
    const settle = () => {
      popped = true;
      view.requestAnimationFrame(() => view.requestAnimationFrame(() => { if (frameLoaded || !framed()) finish(); }));
    };
    view.addEventListener('popstate', settle);
    view.setTimeout(() => {
      navigation.forward?.();
      view.setTimeout(finish, 900);
    }, DURATION);
  };
  const begin = (event: TouchEvent) => {
    cancel();
    if (settling || event.touches.length !== 1 || !(navigation.canGoBack() || navigation.canGoForward?.()) || (view.visualViewport?.scale ?? 1) > 1.05 || document.querySelector('dialog[open], [aria-modal="true"]') || document.getSelection()?.isCollapsed === false) return;
    const target = event.target as HTMLElement | null;
    const container = target?.closest('.feedex-feed-list, .feedex-mobile-library-scroll, .feedex-reader-content');
    if (!container || target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="slider"], video, audio, iframe, summary, button:not(.feedex-mobile-library-row)')) return;
    // 가로로 넓은 코드 블록, 표, 캐러셀은 그대로 둔다.
    for (let node = target; node && node !== container; node = node.parentElement) {
      if (node.scrollWidth > node.clientWidth + 4 && /auto|scroll/.test(view.getComputedStyle(node).overflowX)) return;
    }
    const touch = event.touches[0];
    if (touch.clientX <= 24 || touch.clientX >= view.innerWidth - 24) return;
    start = point(touch, event.timeStamp);
    last = start;
    gesturePops = pops;
  };
  const move = (event: TouchEvent) => {
    if (!start) return;
    if (event.touches.length !== 1) { cancel(); restore(); restoreForward(); return; }
    const current = point(event.touches[0], event.timeStamp);
    const dx = current.x - start.x, dy = Math.abs(current.y - start.y);
    if (!claimed && !forwardClaimed && dy > 12 && dy > Math.abs(dx)) { cancel(); return; }
    if (!claimed && !forwardClaimed && dx < -12) {
      if (!navigation.canGoForward?.() || -dx <= dy * 1.8) { cancel(); return; }
      forwardClaimed = true;
      forwardStage = openForward();
    }
    if (forwardClaimed) {
      if (event.cancelable) event.preventDefault();
      forwardStage?.place(dx, false);
      last = current;
      return;
    }
    if (!claimed && dx > 12 && dx > dy * 1.8 && navigation.canGoBack()) {
      claimed = true;
      const scene = findScene(document, navigation);
      if (scene) stage = present(document, scene);
    }
    if (claimed) {
      // 이미 끌기 시작했다면 브라우저가 스크롤을 가져가 이벤트를 취소할 수 없게 되어도
      // 손가락을 잡고 있는 동안에는 화면을 계속 따라가게 두고, 놓을 때 정한다.
      if (event.cancelable) event.preventDefault();
      stage?.place(dx, false);
    }
    last = current;
  };
  /**
   * 앞으로 가기 밀기를 놓았을 때 갈지 정한다. 뒤로 가기처럼 튕기듯 밀면 짧은 거리로도 가고, 느리게 끌면 화면의 일정 비율을 넘겨야 한다.
   * `width`는 좌표를 잰 화면의 너비다(글 프레임은 앱 화면과 너비가 다를 수 있다).
   */
  const forwardCommits = (initial: Point, previous: Point | null, final: Point, width: number) => {
    const fx = final.x - initial.x, fy = Math.abs(final.y - initial.y);
    const fast = -fx >= 64 && -fx > fy * 1.8 && final.time - initial.time <= 900;
    const flick = Boolean(previous && previous !== initial && final.time > previous.time && (previous.x - final.x) / (final.time - previous.time) > 0.6 && -fx >= 64);
    return (fast || flick || (-fx >= width * COMMIT_SHARE && -fx > fy)) && Boolean(navigation.canGoForward?.());
  };
  const end = (event: TouchEvent) => {
    const initial = start, previous = last, touch = event.changedTouches[0];
    const forwarding = forwardClaimed;
    cancel();
    if (forwarding && initial && touch) {
      if (forwardCommits(initial, previous, point(touch, event.timeStamp), view.innerWidth)) {
        if (event.cancelable) event.preventDefault();
        commitForward();
      } else restoreForward();
      return;
    }
    if (forwarding) { restoreForward(); return; }
    if (!initial || !touch || !navigation.canGoBack()) { restore(); return; }
    const final = point(touch, event.timeStamp);
    const dx = final.x - initial.x, dy = Math.abs(final.y - initial.y);
    // 튕기듯 밀면 짧은 거리로도 뒤로 가고, 느리게 끌면 화면을 가로질러야 한다.
    const flick = isBackSwipe(initial, final) || Boolean(previous && previous !== initial && final.time > previous.time && (final.x - previous.x) / (final.time - previous.time) > 0.6 && dx >= 64);
    if (!(flick || (stage && dx >= view.innerWidth * COMMIT_SHARE && dx > dy))) { restore(); return; }
    if (event.cancelable) event.preventDefault();
    commit();
  };
  const abort = () => { cancel(); restore(); restoreForward(); };
  // 글 프레임(웹 보기, X 글 화면) 위에서 시작한 밀기는 이 문서의 터치로 오지 않는다. 뒤로 가기는 웹 페이저가 맡고,
  // 앞으로 가기는 프레임이 알려 주는 손가락 위치(mobile.ts의 sfeedTouch)로 같은 판정을 한다.
  let frameStart: Point | null = null, frameLast: Point | null = null, frameForward = false;
  const frameTouch = (event: MessageEvent) => {
    const data = event.data?.sfeedTouch;
    if (!data || typeof data !== 'object' || !event.source) return;
    if (!Array.from(document.querySelectorAll('iframe')).some((frame) => frame.contentWindow === event.source)) return;
    const { type, x, y, t, n } = data as { type: unknown; x: unknown; y: unknown; t: unknown; n: unknown };
    const width = Number((data as { width?: unknown }).width) || view.innerWidth;
    if (![x, y, t, n].every((value) => typeof value === 'number' && Number.isFinite(value))) return;
    const current: Point = { x: x as number, y: y as number, time: t as number };
    const reset = () => { frameStart = null; frameLast = null; frameForward = false; };
    if (type === 'start') {
      if (frameForward) restoreForward();
      reset();
      if (n !== 1 || settling || start || !navigation.canGoForward?.() || (view.visualViewport?.scale ?? 1) > 1.05 || document.querySelector('dialog[open], [aria-modal="true"]')) return;
      if (current.x <= 24 || current.x >= width - 24) return;
      frameStart = current; frameLast = current;
      return;
    }
    if (!frameStart) return;
    if (type === 'move') {
      if (n !== 1) { if (frameForward) restoreForward(); reset(); return; }
      const dx = current.x - frameStart.x, dy = Math.abs(current.y - frameStart.y);
      if (!frameForward) {
        if (dy > 12 && dy > Math.abs(dx)) { reset(); return; }
        if (dx > 12) { reset(); return; }
        if (dx < -12) {
          if (!navigation.canGoForward?.() || -dx <= dy * 1.8) { reset(); return; }
          frameForward = true;
          forwardStage = openForward();
        }
      }
      // 프레임 너비 기준 거리를 앱 화면 너비로 옮겨 판이 손가락을 따라가게 한다.
      if (frameForward) forwardStage?.place(dx * (view.innerWidth / width), false);
      frameLast = current;
      return;
    }
    if (type === 'end' || type === 'cancel') {
      const initial = frameStart, previous = frameLast, forwarding = frameForward;
      reset();
      if (!forwarding) return;
      if (type === 'end' && forwardCommits(initial, previous, current, width)) commitForward();
      else restoreForward();
    }
  };
  view.addEventListener('message', frameTouch);
  // 글 화면이 닫히는 순간(밀기, 닫기 단추, 기록 이동 어느 길이든) 그 화면을 글 번호로 복사해 둔다(rememberClosingReader).
  const remember = (reader: HTMLElement, articleId: string) => {
    const copy = copyScreen(document, reader);
    copies.delete(articleId);
    if (!copy) return;
    copies.set(articleId, copy);
    // 오래된 사본은 몇 개만 남긴다.
    for (const key of copies.keys()) { if (copies.size <= 3) break; copies.delete(key); }
    // 닫는 움직임이 끝난 뒤에 판을 미리 그려 둔다. 그 사이에 밀기 시작하면 그때 만든다.
    dropPrepared();
    const ready: NonNullable<typeof prepared> = { at: articleId, copy, sheet: null };
    ready.timer = view.setTimeout(() => {
      if (prepared !== ready || ready.sheet) return;
      // 그 글로 앞으로 갈 수 없게 됐으면(다른 글을 열어 기록이 바뀜) 그리지 않는다.
      if (navigation.forwardArticle?.() !== articleId) { prepared = null; return; }
      ready.sheet = prepareSheet(document, copy);
    }, DURATION + 300);
    prepared = ready;
  };
  closingReader = remember;
  document.addEventListener('touchstart', begin, { passive: true, capture: true });
  document.addEventListener('touchmove', move, { passive: false, capture: true });
  document.addEventListener('touchend', end, { passive: false, capture: true });
  document.addEventListener('touchcancel', abort, { passive: true, capture: true });
  // 네이티브 뒤로가기가 밀기를 중단해도 목록에 변형·합성 레이어가 남지 않게 한다.
  const historyChanged = () => {
    pops++; cancel(); stage?.clear(); stage = null;
    // 끌던 판은 걷는다. 미리 그려 둔 판이 더는 다음 기록의 것이 아니면(기록이 바뀌어 버려졌으면) 지운다.
    if (forwardStage) {
      const sheet = forwardStage.sheet;
      forwardStage.clear();
      if (prepared?.sheet !== sheet) sheet.remove();
      if (activeSheet === sheet) activeSheet = null;
    }
    forwardStage = null;
  };
  view.addEventListener('popstate', historyChanged);
  return () => {
    document.removeEventListener('touchstart', begin, { capture: true });
    document.removeEventListener('touchmove', move, { capture: true });
    document.removeEventListener('touchend', end, { capture: true });
    document.removeEventListener('touchcancel', abort, { capture: true });
    view.removeEventListener('popstate', historyChanged);
    view.removeEventListener('message', frameTouch);
    if (closingReader === remember) closingReader = null;
    activeSheet = null;
    dropPrepared();
    copies.clear();
    stage?.clear();
    stage = null;
    forwardStage?.clear();
    forwardStage = null;
  };
}
