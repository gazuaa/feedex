import { t } from '../shared/i18n';
// 열려 있는 탭과 홈 화면 앱은 새로 고치기 전까지 처음 받은 앱 코드를 계속 쓴다. 그래서 고친 것을
// 배포해도 오래 켜 둔 앱에는 닿지 않는다. 앱이 보이는 동안 정기적으로 앱 껍데기(index.html)의
// 화면 코드와 스타일을 확인하고, 바뀌었으면 읽던 자리를 남긴 뒤 새로 고친다.
import type { ScopeType } from './api';

const BUNDLE = /^\/assets\/[^/?#]+\.js$/;
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const session = (): Store | null => { try { return window.sessionStorage; } catch { return null; } };

/** 앱 껍데기 HTML이 불러오는 번들 경로(/assets/index-….js). 개발 서버처럼 번들이 없으면 null. */
export function shellBundle(html: string): string | null {
  for (const tag of html.match(/<script\b[^>]*>/gi) || []) {
    const src = /\bsrc=["']([^"']+)["']/i.exec(tag)?.[1];
    if (/\btype=["']module["']/i.test(tag) && src && BUNDLE.test(src)) return src;
  }
  return null;
}
/** 지금 실행 중인 번들 경로. */
export function runningBundle(doc: Pick<Document, 'querySelectorAll'>): string | null {
  for (const script of doc.querySelectorAll('script[type="module"][src]')) {
    const src = script.getAttribute('src');
    if (src && BUNDLE.test(src)) return src;
  }
  return null;
}

const STYLESHEET = /^\/assets\/[^/?#]+\.css$/;
const versionKey = (bundle: string | null, styles: string[]) => bundle ? [bundle, ...styles.sort()].join('|') : null;
/** 스타일만 바뀐 배포도 감지한다. 외부 로그인 스크립트나 사이트별 스타일은 제외한다. */
export function shellVersion(html: string): string | null {
  const styles = [];
  for (const tag of html.match(/<link\b[^>]*>/gi) || []) {
    const href = /\bhref=["']([^"']+)["']/i.exec(tag)?.[1];
    if (/\brel=["']stylesheet["']/i.test(tag) && href && STYLESHEET.test(href)) styles.push(href);
  }
  return versionKey(shellBundle(html), styles);
}
export function runningVersion(doc: Pick<Document, 'querySelectorAll'>): string | null {
  const styles = Array.from(doc.querySelectorAll('link[rel="stylesheet"][href]')).map((link) => link.getAttribute('href')).filter((href): href is string => Boolean(href && STYLESHEET.test(href)));
  return versionKey(runningBundle(doc), styles);
}

// 일반 확인은 1분마다, 창 복귀는 연달아 요청하지 않도록 15초 간격을 둔다.
const CHECK_GAP = 60_000;
const RETURN_CHECK_GAP = 15_000;
// 기존 맥·윈도우 앱은 창이 활성화될 때 알림 권한을 다시 읽도록 이 이벤트를 보낸다.
const NATIVE_WINDOW_ACTIVATED = 'feedex-notification-permission';
// 같은 번들로 바꾸려고 이미 새로 고쳤는데 아직 옛 번들이면(배포가 퍼지는 중 등) 그동안 다시 고치지 않는다.
const RETRY_GAP = 10 * 60_000;
const SWAP_KEY = 'sfeed:app-swap';
// 새 버전으로 바꾸느라 새로 고친 시각. 새 페이지가 한 번 읽고 지운다.
const UPDATED_KEY = 'sfeed:app-updated';

export interface AppVersionOptions {
  current: string;
  loadShell: () => Promise<string>;
  /** 입력 중이거나 대화상자가 열렸거나 저장 중인 변경이 있으면 false. 다음 확인 때 다시 본다. */
  canSwap: () => boolean;
  /** 새로 고치기 직전에 읽던 자리를 남긴다. */
  beforeSwap: () => void;
  reload: () => void;
  storage: Store | null;
  now?: () => number;
  /** 새 버전을 찾았지만 읽는 중이라 미뤘을 때 바로 바꾸는 함수를, 바꿨거나 없으면 null을 알린다(화면의 '새 버전 적용' 버튼). */
  onAvailable?: (apply: (() => void) | null) => void;
}

export class AppVersionWatch {
  private checkedAt = -Infinity;
  // 새 번들을 찾았지만 지금은 바꿀 수 없어 다음 확인으로 미룬 것.
  private waiting: string | null = null;
  private running: Promise<void> | null = null;
  constructor(private options: AppVersionOptions) {}
  /** 앱이 보이는 동안 정기적으로, 또는 앱으로 돌아왔을 때 부른다. */
  check(minimumGap = CHECK_GAP): Promise<void> {
    if (!this.running) this.running = this.run(minimumGap).finally(() => { this.running = null; });
    return this.running;
  }
  private async run(minimumGap: number) {
    const now = (this.options.now ?? Date.now)();
    let next = this.waiting;
    if (!next) {
      if (now - this.checkedAt < minimumGap) return;
      this.checkedAt = now;
      let html: string;
      // 연결이 없으면 다음 확인 때 다시 묻는다.
      try { html = await this.options.loadShell(); } catch { return; }
      const bundle = shellVersion(html);
      if (!bundle || bundle === this.options.current) return;
      next = bundle;
    }
    if (this.triedRecently(next, now)) { this.waiting = null; this.options.onAvailable?.(null); return; }
    if (!this.options.canSwap()) {
      this.waiting = next;
      const version = next;
      this.options.onAvailable?.(() => this.swap(version, (this.options.now ?? Date.now)()));
      return;
    }
    this.swap(next, now);
  }
  private swap(next: string, now: number) {
    this.waiting = null;
    this.options.onAvailable?.(null);
    try { this.options.storage?.setItem(SWAP_KEY, JSON.stringify({ to: next, at: now })); this.options.storage?.setItem(UPDATED_KEY, String(now)); } catch {}
    this.options.beforeSwap();
    this.options.reload();
  }
  private triedRecently(bundle: string, now: number) {
    try {
      const last = JSON.parse(this.options.storage?.getItem(SWAP_KEY) || 'null');
      return last?.to === bundle && now - last.at >= 0 && now - last.at < RETRY_GAP;
    } catch { return false; }
  }
}

// 목록을 넘기며 읽는 도중에 새로 고치면 읽던 흐름이 끊기고 스크롤 읽음 처리가 엉뚱한 글에 걸린다.
// 그래서 마지막 손길 뒤 이만큼 조용할 때나, 다른 앱에 다녀와 막 돌아왔을 때만 새로 고친다.
export const SWAP_QUIET_MS = 90_000;
export const RETURN_WINDOW_MS = 5_000;
/** 지금 새로 고쳐도 읽기를 방해하지 않는지. `shownAt`은 앱이 다시 보이게 된 시각, `lastInput`은 마지막 스크롤·터치·키 입력 시각. */
export function quietForSwap(now: number, lastInput: number, shownAt: number) {
  return now - shownAt < RETURN_WINDOW_MS || now - lastInput >= SWAP_QUIET_MS;
}

/** 화면을 켜 둔 맥 앱에서도 새 배포를 확인한다. 숨겨진 동안에는 요청하지 않는다. */
export function watchAppVersion(options: Pick<AppVersionOptions, 'canSwap' | 'beforeSwap' | 'onAvailable'>): () => void {
  const current = runningVersion(document); if (!current) return () => {};
  let active = true;
  let lastInput = -Infinity, shownAt = Date.now();
  const input = () => { lastInput = Date.now(); };
  const watch = new AppVersionWatch({
    ...options, current, storage: session(),
    canSwap: () => active && document.visibilityState === 'visible' && quietForSwap(Date.now(), lastInput, shownAt) && options.canSwap(),
    reload: () => window.location.reload(),
    onAvailable: (apply) => { if (active) options.onAvailable?.(apply); },
    loadShell: async () => {
      const response = await fetch(`/?feedex-version-check=${Date.now()}`, { cache: 'no-store', credentials: 'same-origin' });
      if (!response.ok) throw new Error(t(`앱 껍데기 응답 오류 (HTTP ${response.status})`, `Could not load the app (HTTP ${response.status})`));
      const html = await response.text();
      const next = shellVersion(html);
      if (!active || document.visibilityState !== 'visible') return '';
      if (next && next !== current) {
        // 배포 직후 HTML이 먼저 보이더라도 새 번들과 스타일이 실제로 제공될 때까지 지금 화면을 둔다.
        const ready = await Promise.all(next.split('|').map(async (path) => {
          const asset = await fetch(path, { method: 'HEAD', cache: 'no-store', credentials: 'same-origin' });
          const type = asset.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? '';
          return asset.ok && (path.endsWith('.css') ? type === 'text/css' : /^(?:text|application)\/(?:java|ecma)script$/.test(type));
        }));
        if (!ready.every(Boolean)) return '';
      }
      return html;
    },
  });
  const visible = () => { if (active && document.visibilityState === 'visible') void watch.check(); };
  const returned = () => {
    if (!active || document.visibilityState !== 'visible') return;
    shownAt = Date.now();
    void watch.check(RETURN_CHECK_GAP);
  };
  const inputs = ['touchstart', 'pointerdown', 'keydown', 'wheel', 'scroll'] as const;
  const shown = (event: PageTransitionEvent) => { if (event.persisted) returned(); };
  let settled: ReturnType<typeof setTimeout> | undefined;
  // 다른 입력칸으로 옮기는 도중에는 새로 고치지 않는다. 새 포커스가 정해진 다음 확인한다.
  const afterInput = () => { clearTimeout(settled); settled = setTimeout(visible, 0); };
  const interval = window.setInterval(visible, CHECK_GAP);
  document.addEventListener('visibilitychange', returned);
  document.addEventListener('focusout', afterInput);
  for (const name of inputs) document.addEventListener(name, input, { passive: true, capture: true });
  window.addEventListener('pageshow', shown);
  window.addEventListener('focus', returned);
  window.addEventListener(NATIVE_WINDOW_ACTIVATED, returned);
  window.addEventListener('online', visible);
  visible();
  return () => {
    active = false;
    clearTimeout(settled);
    window.clearInterval(interval);
    document.removeEventListener('visibilitychange', returned);
    document.removeEventListener('focusout', afterInput);
    for (const name of inputs) document.removeEventListener(name, input, { capture: true });
    window.removeEventListener('pageshow', shown);
    window.removeEventListener('focus', returned);
    window.removeEventListener(NATIVE_WINDOW_ACTIVATED, returned);
    window.removeEventListener('online', visible);
  };
}

export interface ResumePoint {
  account: string;
  at: number;
  scope: ScopeType;
  folderId: string | null;
  feedId: string | null;
  search: string;
  saved: boolean;
  unread?: boolean;
  sort?: 'newest' | 'oldest';
  articleId: string | null;
  listScroll: number;
  readerScroll: number;
  /** 원문을 읽으러 이 창에서 떠난 자리. 원문을 읽고 돌아오는 동안 더 오래 기다린다. */
  original?: boolean;
}
const RESUME_KEY = 'sfeed:resume';
// 새로 고침 뒤 앱이 다시 뜨기까지 걸리는 시간보다 넉넉하게. 오래된 자리는 쓰지 않는다.
const RESUME_AGE = 2 * 60_000;
const ORIGINAL_RESUME_AGE = 60 * 60_000;
/** 새 버전으로 바꾸느라 방금 새로 고쳤는지. 한 번만 참을 돌려준다. */
export function takeAppUpdated(now = Date.now(), storage = session()): boolean {
  try {
    const at = Number(storage?.getItem(UPDATED_KEY)); storage?.removeItem(UPDATED_KEY);
    return Number.isFinite(at) && at > 0 && now - at >= 0 && now - at <= RESUME_AGE;
  } catch { return false; }
}
let updatedOnLoad: boolean | undefined;
/** 이 페이지가 새 버전으로 바꾸느라 새로 고쳐 뜬 것인지. 페이지마다 처음 물을 때 한 번 읽는다. */
export function startedAfterUpdate(): boolean {
  return updatedOnLoad ??= takeAppUpdated();
}
/**
 * 휴대폰에서 목록을 맨 위부터 보여 줄지. 원문 사이트에서 뒤로 돌아온 경우(back_forward)만 보던 자리를 되살린다.
 * 업데이트·직접 새로 고침·iOS가 메모리 때문에 다시 띄운 경우는 모두 새로 뜬 것으로 본다. 다시 띄운 경우는 기록에 'reload'로
 * 남지 않을 수 있어서, 새로 고친 것을 알아내는 대신 뒤로 돌아온 것만 골라낸다. 안 읽음 목록은 새로 뜨면 붙잡아 두던 읽은 행이
 * 빠져서 예전 스크롤 위치가 더 아래 글을 가리키고, 그 자리로 가면 그 사이의 안 읽은 글을 건너뛴다.
 */
export function startListAtTop(): boolean {
  try { return (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type !== 'back_forward'; } catch { return true; }
}
// 탭 안에만 남는 저장소에 글과 목록 식별자, 스크롤 위치만 둔다. 본문이나 토큰은 넣지 않는다.
export function keepResumePoint(point: ResumePoint, storage = session()) {
  try { storage?.setItem(RESUME_KEY, JSON.stringify(point)); } catch {}
}
/** 새로 고치기 직전에 남긴 자리. 같은 계정이고 방금 남긴 것만 한 번 돌려준다. */
export function takeResumePoint(account: string, now = Date.now(), storage = session()): ResumePoint | null {
  let point: Partial<ResumePoint> | null;
  try { point = JSON.parse(storage?.getItem(RESUME_KEY) || 'null'); storage?.removeItem(RESUME_KEY); } catch { return null; }
  if (!point || typeof point !== 'object' || point.account !== account || typeof point.at !== 'number' || now - point.at < 0 || now - point.at > (point.original === true ? ORIGINAL_RESUME_AGE : RESUME_AGE)) return null;
  const id = (value: unknown) => value === null || value === undefined ? null : typeof value === 'string' && value.length <= 200 ? value : undefined;
  const scroll = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
  const folderId = id(point.folderId), feedId = id(point.feedId), articleId = id(point.articleId);
  if (!['all', 'today', 'saved', 'folder', 'feed'].includes(point.scope as string) || typeof point.search !== 'string' || folderId === undefined || feedId === undefined || articleId === undefined) return null;
  const sort = point.sort === 'newest' || point.sort === 'oldest' ? point.sort : undefined;
  return { account, at: point.at, scope: point.scope as ScopeType, folderId, feedId, search: point.search.slice(0, 500), saved: point.saved === true, ...(typeof point.unread === 'boolean' ? { unread: point.unread } : {}), ...(sort ? { sort } : {}), articleId, listScroll: scroll(point.listScroll), readerScroll: scroll(point.readerScroll), ...(point.original === true ? { original: true } : {}) };
}
