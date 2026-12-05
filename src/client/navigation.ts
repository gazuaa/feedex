import { useLayoutEffect, useRef } from 'react';
import type { ScopeType } from './api';
import { bindSwipeBack } from './swipeBack';

export interface MobileLocation {
  scope: ScopeType;
  folderId: string | null;
  feedId: string | null;
  search: string;
  unread: boolean;
  /** 폴더나 피드 목록 안의 저장 탭. 예전 기록 항목에는 없다. */
  saved?: boolean;
  articleId: string | null;
  library: boolean;
}

interface Entry {
  version: 1;
  account: string;
  index: number;
  location: MobileLocation;
  list: number | null;
  library: number | null;
  scroll: number;
  /**
   * 리더 안에서 연 화면(X 글 화면·그 안의 다음 글·X 프로필)의 깊이. 같은 글 위에 한 칸씩 쌓아,
   * iOS 가장자리 밀기와 브라우저 뒤로 가기가 목록이 아니라 바로 전 화면으로 돌아가게 한다. 없으면 0.
   */
  layer?: number;
}
interface Layer { depth: number; close: () => void }
/** 쌓은 화면 한 칸. back()은 기록으로 그 화면을 닫고, release()는 기록 이동 없이 사라질 때 부른다. */
export interface ReaderLayer { back: () => void; release: () => void }
// 화면이 직접 뒤로 가려 할 때, 방금 기록 이동(iOS의 뒤로 가기 밀기)이 이미 같은 화면을 닫았으면 또 가지 않는 시간.
const LAYER_ECHO_MS = 900;
interface ReaderReturn {
  fallback: Entry;
  listIndex: number;
  attempts: number;
  timer?: ReturnType<typeof setTimeout>;
}
const key = 'sfeedNavigation';
const now = () => globalThis.performance?.now?.() ?? Date.now();
const normal = (location: MobileLocation): MobileLocation => ({ ...location, saved: location.saved === true });
const equal = (a: MobileLocation, b: MobileLocation) => JSON.stringify(normal(a)) === JSON.stringify(normal(b));
const sameList = (a: MobileLocation, b: MobileLocation) => a.scope === b.scope && a.folderId === b.folderId && a.feedId === b.feedId && a.unread === b.unread && Boolean(a.saved) === Boolean(b.saved) && a.search === b.search;
const root = (location: MobileLocation): MobileLocation => ({ ...location, articleId: null, library: true });
// 같은 목록에서 전체·안 읽음·저장 탭만 바꾼 것인지. 전체 글의 저장 탭은 범위가 'saved'로 바뀐다.
// 보관함에서 바꾼 탭(피드마다 보여 줄 개수)도 같은 화면을 거르는 것이다.
const libraryScope = (scope: ScopeType) => scope === 'all' || scope === 'saved';
const switchesTab = (a: MobileLocation, b: MobileLocation) => !a.articleId && !b.articleId && a.library === b.library
  && a.folderId === b.folderId && a.feedId === b.feedId && a.search === b.search
  && (a.scope === b.scope || (libraryScope(a.scope) && libraryScope(b.scope)))
  && (a.unread !== b.unread || Boolean(a.saved) !== Boolean(b.saved) || a.scope !== b.scope);
/**
 * 기록 칸을 되살릴 때 아래 막대의 전체·안 읽음·저장 탭은 지금 보이는 탭(tab)을 그대로 둔다.
 * 탭은 화면 사이를 오가는 길이 아니라 목록을 거르는 설정이라, 뒤로·앞으로 가기로 바뀌면 안 된다.
 */
const keepTab = (location: MobileLocation, tab: MobileLocation): MobileLocation => {
  const savedTab = tab.scope === 'saved' || tab.saved === true;
  if (!libraryScope(location.scope)) return { ...location, unread: tab.unread, saved: savedTab };
  // 전체 글의 저장 탭은 범위 'saved'로 나타낸다. 보관함에서 고른 탭(범위 all + saved)은 그대로 옮긴다.
  if (libraryScope(tab.scope)) return { ...location, unread: tab.unread, scope: tab.scope, saved: tab.saved === true };
  return { ...location, unread: tab.unread, scope: savedTab ? 'saved' : 'all', saved: false };
};

// 기록에는 이동 식별자만 둔다. 글 본문이나 토큰은 절대 넣지 않는다.
// 브라우저의 기록 스택을 그대로 써서 iOS 가장자리 밀기와 브라우저 뒤로/앞으로가 같게 동작한다.
export class MobileNavigation {
  private current: Entry;
  private restoring: MobileLocation | null = null;
  private observed: MobileLocation;
  private observedScroll = 0;
  private readerReturn: ReaderReturn | null = null;
  /** 이번 방문에서 도달한 가장 뒤쪽 기록 번호. 이보다 앞이면 앞으로 갈 수 있다. */
  private furthest = 0;
  /** 지금 열려 있는 리더 안 화면들. 기록의 layer 깊이와 짝을 이룬다. */
  private layers: Layer[] = [];
  private layerPoppedAt = -Infinity;
  /**
   * 이번 방문에서 본 기록 칸 번호별 위치와 화면 깊이. 앞으로 가기 판이 다시 열릴 글을 미리 보여 주고,
   * 탭만 달라 지금 화면과 같아지는 칸을 건너뛰는 데 쓴다.
   */
  private steps: Array<{ location: MobileLocation; layer: number } | undefined> = [];
  constructor(private history: Pick<History, 'length' | 'state' | 'pushState' | 'replaceState' | 'go'>, private account: string, initial: MobileLocation, private restore: (location: MobileLocation, scroll: number) => void, startAtTop = false) {
    this.observed = initial;
    const saved = this.read(history.state);
    // 새 버전으로 바꾸느라 새로 고쳤으면 보던 목록과 글은 되살리되 목록은 맨 위에서 보여 준다.
    this.current = saved ? (startAtTop ? { ...saved, scroll: 0 } : saved) : { version: 1, account, index: 0, location: root(initial), list: null, library: null, scroll: 0 };
    this.furthest = this.current.index;
    this.write(this.current, false);
    if (!equal(this.current.location, initial)) this.apply(this.current);
  }
  private read(state: unknown): Entry | null {
    const entry = (state as Record<string, Entry> | null)?.[key];
    if (entry?.version !== 1 || entry.account !== this.account || !Number.isInteger(entry.index) || entry.index < 0) return null;
    if (entry.layer !== undefined && (!Number.isInteger(entry.layer) || entry.layer < 0)) return null;
    const loc = entry.location;
    if (!loc || !['all', 'today', 'saved', 'folder', 'feed'].includes(loc.scope) || typeof loc.search !== 'string' || typeof loc.unread !== 'boolean' || typeof loc.library !== 'boolean' || ![loc.folderId, loc.feedId, loc.articleId].every((id) => id === null || typeof id === 'string')) return null;
    return entry;
  }
  private write(entry: Entry, push: boolean) {
    this.history[push ? 'pushState' : 'replaceState']({ ...this.history.state, [key]: entry }, '');
    this.current = entry;
    if (push) this.steps.length = entry.index;
    this.steps[entry.index] = { location: entry.location, layer: entry.layer ?? 0 };
    // 새 기록을 쌓으면 그 뒤의 앞으로 가기 기록은 브라우저가 지운다.
    if (push) this.furthest = entry.index;
    else this.furthest = Math.max(this.furthest, entry.index);
  }
  private apply(entry: Entry) {
    this.current = entry;
    this.steps[entry.index] = { location: entry.location, layer: entry.layer ?? 0 };
    // 비동기 popstate가 오기 전에 닫기 버튼이 React 상태를 먼저 바꿀 수 있다.
    // 그때 React는 같은 상태를 다시 그리지 않을 수 있으므로, 복원을 확인하려고
    // 다시 그릴 필요는 없다.
    this.restoring = equal(entry.location, this.observed) ? null : entry.location;
    this.restore(entry.location, entry.scroll);
  }
  pop(state: unknown) {
    const from = this.current;
    let entry = this.read(state);
    if (entry && !equal(entry.location, keepTab(entry.location, this.observed))) {
      entry = { ...entry, location: keepTab(entry.location, this.observed) };
      this.history.replaceState({ ...this.history.state, [key]: entry }, '');
    }
    // 같은 글 위에 쌓인 화면 한 칸을 뒤로 갔다. 글과 목록은 그대로 두고 그 위의 화면만 닫는다.
    if (entry && !this.readerReturn && (this.current.layer ?? 0) > (entry.layer ?? 0) && entry.index < this.current.index && equal(entry.location, this.current.location)) {
      const depth = entry.layer ?? 0;
      const closing = this.layers.filter((layer) => layer.depth > depth).reverse();
      this.layers = this.layers.filter((layer) => layer.depth <= depth);
      this.current = entry;
      if (closing.length) this.layerPoppedAt = now();
      for (const layer of closing) layer.close();
      this.skipClosedLayers();
      return;
    }
    const goingBack = Boolean(entry && entry.index < this.current.index);
    if (this.readerReturn) {
      const pending = this.readerReturn;
      if (entry && entry.index > pending.listIndex) {
        this.continueReaderReturn(pending.listIndex - entry.index);
        return;
      }
      this.cancelReaderReturn();
      if (entry?.index === pending.listIndex) {
        this.completeReaderReturn(entry);
        return;
      }
    }
    // 보관함에는 글 목록이 없으므로, 목록에서 입력한 검색어는 보관함을 거쳐
    // 다음에 고르는 목록으로 이어진다.
    if (entry?.location.library && entry.location.search !== this.observed.search) {
      entry = { ...entry, location: { ...entry.location, search: this.observed.search } };
      this.write(entry, false);
    }
    // 탭만 바꾸던 예전 기록 칸은 탭을 지금 탭으로 맞추면 보이는 화면과 같다. 밀기가 헛돌지 않게 한 칸 더 간다.
    if (entry && entry.index !== from.index && (entry.layer ?? 0) === (from.layer ?? 0) && equal(entry.location, this.observed) && equal(from.location, this.observed)) {
      this.current = entry;
      this.steps[entry.index] = { location: entry.location, layer: entry.layer ?? 0 };
      if (goingBack ? entry.index > 0 : entry.index < this.furthest) this.history.go(goingBack ? -1 : 1);
      return;
    }
    if (entry) {
      this.apply(entry);
      if (goingBack) this.skipClosedLayers();
    } else {
      // 이전 로그인의 기록 항목으로 그 계정의 글을 다시 열면 안 된다.
      const safe = { ...this.current, index: 0, location: root(this.current.location), list: null, library: null, scroll: 0 };
      this.write(safe, false);
      this.apply(safe);
    }
  }
  canGoBack() { return this.current.index > 0 && !this.restoring && !this.readerReturn && this.nextDistinct(-1) !== null; }
  /**
   * 그 방향으로 가면 화면이 실제로 바뀌는 가장 가까운 기록 칸. 탭만 다른 칸은 건너뛴다.
   * 이번 방문에서 못 본 칸은 무엇이 있는지 모르니 바뀐다고 본다. 바뀌는 칸이 없으면 null.
   */
  private nextDistinct(step: -1 | 1) {
    const layer = this.current.layer ?? 0;
    for (let index = this.current.index + step; step < 0 ? index >= 0 : index <= this.furthest; index += step) {
      const seen = this.steps[index];
      if (!seen || seen.layer !== layer || !equal(keepTab(seen.location, this.observed), this.observed)) return index;
    }
    return null;
  }
  /**
   * 리더 안에서 연 화면 하나를 기록 한 칸으로 쌓는다. 화면의 뒤로 가기 단추와 밀기는 돌려준 back()으로
   * 기록을 한 칸 되돌리고, 실제로 닫는 일은 기록 이동(pop)에서 close()가 한다. release()는 화면이 기록 이동 없이
   * 사라질 때(다른 글을 고름 등) 부른다. 그때 남은 기록 칸은 뒤로 갈 때 건너뛴다.
   */
  /** 휴대폰 화면이 끝나 이 기록을 더 쓰지 않는다. */
  private retired = false;
  retire() { this.retired = true; }
  pushLayer(close: () => void): ReaderLayer {
    const depth = (this.current.layer ?? 0) + 1;
    this.write({ ...this.current, index: this.current.index + 1, layer: depth }, true);
    const layer: Layer = { depth, close };
    this.layers.push(layer);
    return {
      back: () => {
        // 화면을 연 뒤 창이 넓어져 기록을 쓰지 않게 됐으면(컴퓨터 화면) 기록 이동 대신 바로 닫는다.
        if (this.retired) { layer.close(); return; }
        if (!this.layers.includes(layer)) return;
        // iOS가 같은 밀기로 이미 한 칸 뒤로 갔으면 여기서 또 가지 않는다. 두 번 가면 전 화면을 지나 목록까지 간다.
        if (now() - this.layerPoppedAt < LAYER_ECHO_MS) return;
        const steps = (this.current.layer ?? 0) - depth + 1;
        if (steps > 0) this.history.go(-steps);
      },
      release: () => { this.layers = this.layers.filter((item) => item !== layer); },
    };
  }
  /** 닫힌 화면의 기록 칸에 머물러 있으면 살아 있는 화면이나 글 기록까지 조용히 더 돌아간다. */
  private skipClosedLayers() {
    const live = this.layers.reduce((deepest, layer) => Math.max(deepest, layer.depth), 0);
    const stale = (this.current.layer ?? 0) - live;
    if (stale > 0 && this.current.index >= stale) this.history.go(-stale);
  }
  /** 목록에서 뒤로 가면 보관함으로 가는지, 목록의 이전 상태로 가는지. */
  backTarget(): 'library' | 'other' { return this.current.library !== null && this.current.library === this.current.index - 1 ? 'library' : 'other'; }
  back() {
    if (!this.canGoBack()) return;
    // 리더 안 화면이 열려 있으면 그 화면부터 닫는다.
    const top = this.layers.at(-1);
    if (top && top.depth === (this.current.layer ?? 0)) { this.history.go(-1); return; }
    if (this.current.location.articleId && this.current.list !== null && this.current.list < this.current.index) {
      this.history.go(this.current.list - this.current.index);
      return;
    }
    this.history.go(-1);
  }
  /** 앞으로 가면 다시 열릴 글. 이번 방문에서 쓴 기록 칸마다 연 글 번호를 적어 둔다. */
  forwardArticle() {
    const index = this.canGoForward() ? this.nextDistinct(1) : null;
    const next = index === null ? null : this.steps[index]?.location.articleId;
    return next && next !== this.current.location.articleId ? next : null;
  }
  canGoForward() { return this.current.index < this.furthest && !this.restoring && !this.readerReturn && this.nextDistinct(1) !== null; }
  forward() { if (this.canGoForward()) this.history.go(1); }
  cancelReaderReturn() {
    clearTimeout(this.readerReturn?.timer);
    this.readerReturn = null;
  }
  private completeReaderReturn(entry: Entry) {
    this.write(entry, false);
    // 보이는 목록과 스크롤은 그대로 둔다. 기다리는 동안 새 화면을 열었다면 그 선택을 기록한다.
    if (!equal(this.observed, entry.location)) this.record(this.observed, this.observedScroll);
  }
  private continueReaderReturn(delta: number) {
    const pending = this.readerReturn;
    if (!pending) return;
    clearTimeout(pending.timer);
    if (pending.attempts++ >= this.history.length) {
      this.cancelReaderReturn();
      this.completeReaderReturn(pending.fallback);
      return;
    }
    // WebKit은 프레임을 지운 뒤에도 그 방문 기록을 남길 수 있다. 그 단계에서는
    // 바깥 페이지에 popstate가 오지 않으므로 목록 기록에 도착할 때까지 한 칸씩 간다.
    pending.timer = setTimeout(() => this.continueReaderReturn(-1), 120);
    this.history.go(delta);
  }
  record(location: MobileLocation, scroll = 0) {
    this.observed = location;
    this.observedScroll = scroll;
    if (this.readerReturn) return;
    if (this.restoring) {
      if (equal(location, this.restoring)) this.restoring = null;
      return;
    }
    const previous = this.current;
    if (equal(previous.location, location)) return;
    // 리더를 열기 전에 목록 위치를 기록한다. 목록은 마운트된 채로 남고,
    // 다시 불러오거나 범위를 바꾼 뒤에도 이 값으로 위치를 되살린다.
    if (!previous.location.articleId && !previous.location.library) this.write({ ...previous, scroll }, false);
    if (previous.location.articleId && !location.articleId && !location.library && sameList(previous.location, location) && previous.list !== null) {
      // 리더가 닫힌 뒤에만 이동한다. 원문 프레임이 살아 있으면 앱 대신 프레임의 방문 기록만 되돌아갈 수 있다.
      this.readerReturn = { fallback: { ...previous, location, list: previous.index, layer: 0 }, listIndex: previous.list, attempts: 0 };
      this.continueReaderReturn(previous.list - previous.index);
      return;
    }
    if (!previous.location.library && location.library && previous.library !== null) {
      this.restoring = location;
      this.history.go(previous.library - previous.index);
      return;
    }
    // 검색창을 고칠 때 글자마다 뒤로 가기 단계가 생기면 안 된다.
    const typing = previous.location.search !== location.search && equal({ ...previous.location, search: location.search }, location);
    // 아래 막대의 전체·안 읽음·저장 탭을 바꾸는 것도 같은 목록을 거르는 것이라 뒤로 가기 단계를 만들지 않는다.
    // 밀어서 뒤로 가면 이전 탭이 아니라 그 목록을 열기 전 화면(보관함 등)으로 간다.
    const tab = !typing && switchesTab(previous.location, location);
    const replace = typing || tab;
    const index = previous.index + (replace ? 0 : 1);
    this.write({ version: 1, account: this.account, index, location,
      list: location.articleId ? previous.location.articleId ? previous.list : previous.index : location.library ? null : index,
      library: location.library ? null : previous.location.library ? previous.index : previous.library,
      scroll: location.articleId ? this.current.scroll : typing ? scroll : 0,
    }, !replace);
  }
}

let activeNavigation: MobileNavigation | null = null;

/**
 * 리더 안에서 여는 화면(X 글 화면·X 프로필)을 휴대폰 기록에 한 칸으로 쌓는다. 휴대폰이 아니면(기록을 쓰지 않으면)
 * null을 돌려주고, 화면은 뒤로 가기를 직접 처리한다.
 */
export function pushReaderLayer(close: () => void) {
  return activeNavigation?.pushLayer(close) ?? null;
}

export function useMobileNavigation(account: string | null, location: MobileLocation, restore: (location: MobileLocation, scroll: number) => void, getScroll: () => number, startAtTop = false) {
  const latest = useRef({ location, restore, getScroll, startAtTop });
  latest.current = { location, restore, getScroll, startAtTop };
  const controller = useRef<MobileNavigation | null>(null);
  useLayoutEffect(() => {
    if (!account) return;
    const navigation = new MobileNavigation(window.history, account, latest.current.location, (loc, scroll) => latest.current.restore(loc, scroll), latest.current.startAtTop);
    controller.current = navigation;
    activeNavigation = navigation;
    const pop = (event: PopStateEvent) => navigation.pop(event.state);
    window.addEventListener('popstate', pop);
    const unbindSwipe = bindSwipeBack(document, navigation);
    return () => { navigation.retire(); navigation.cancelReaderReturn(); unbindSwipe(); window.removeEventListener('popstate', pop); controller.current = null; if (activeNavigation === navigation) activeNavigation = null; };
  }, [account]);
  useLayoutEffect(() => { controller.current?.record(location, latest.current.getScroll()); });
}
