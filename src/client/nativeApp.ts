import { t } from '../shared/i18n';
import { useLayoutEffect, useSyncExternalStore, type RefObject } from 'react';
import { MAC_APP_VERSION } from '../shared/macApp';
import { WINDOWS_APP_VERSION } from '../shared/windowsApp';

// 데스크톱 앱 안에서 열렸을 때만 있는 연결. 크롬 앱이나 일반 브라우저에는 없다.
// 맥 앱은 WKWebView에 'feedex' 메시지 통로를 만들고, 윈도우 앱은 WebView2의 chrome.webview 통로에
// 윈도우 앱이라는 표시(feedexWindowsApp)를 함께 둔다. 두 앱은 같은 메시지를 받는다.
export type NativeRect = { x: number; y: number; width: number; height: number };
export type NativeMessage =
  | { type: 'signIn' }
  | { type: 'language'; preference: 'system' | 'ko' | 'en' }
  | { type: 'checkForUpdates' }
  | { type: 'appScale'; action: 'smaller' | 'larger' | 'reset' }
  // reload는 '기사 새로고침'을 누른 때의 표시다. 앱은 같은 주소에서 이 값이 바뀔 때만 원문 화면을 다시 불러온다.
  | { type: 'article'; url: string | null; rect?: NativeRect; zoom?: number; hidden?: boolean; reload?: number }
  | { type: 'openExternal'; url: string }
  // 설치한 Slap 앱을 전용 주소(url, web+slap:)로 연다. 이 컴퓨터에 받을 앱이 없으면 fallback(https)을 기본 브라우저로 연다.
  | { type: 'openSlap'; url: string; fallback: string }
  // 원문 화면의 본문 글자를 요청한다. 앱은 window.feedexArticleText(id, text)로 답한다.
  | { type: 'articleText'; id: string; url: string };
interface NativeBridge { postMessage(message: NativeMessage): void }
/** 윈도우 앱이 주고받는 통로. 보낼 때는 어느 통로인지(channel) 붙이고, 답은 message 이벤트로 받는다. */
export interface WindowsWebView {
  postMessage(message: unknown): void;
  addEventListener?(type: 'message', listener: (event: { data: unknown }) => void): void;
}
export type BridgeHost = {
  webkit?: { messageHandlers?: { feedex?: Partial<NativeBridge> } };
  chrome?: { webview?: Partial<WindowsWebView> };
  feedexWindowsApp?: unknown;
};
export type NativePlatform = 'mac' | 'windows';

/** 윈도우 앱의 통로. 앱이 문서마다 넣는 표시가 있을 때만 쓴다. WebView2를 쓰는 다른 프로그램은 해당하지 않는다. */
export function windowsWebView(host: BridgeHost = globalThis as BridgeHost): WindowsWebView | null {
  const view = host.chrome?.webview;
  return host.feedexWindowsApp === true && typeof view?.postMessage === 'function' ? view as WindowsWebView : null;
}
export function nativePlatform(host: BridgeHost = globalThis as BridgeHost): NativePlatform | null {
  if (typeof host.webkit?.messageHandlers?.feedex?.postMessage === 'function') return 'mac';
  return windowsWebView(host) ? 'windows' : null;
}
export function nativeBridge(host: BridgeHost = globalThis as BridgeHost): NativeBridge | null {
  const handler = host.webkit?.messageHandlers?.feedex;
  if (handler && typeof handler.postMessage === 'function') return handler as NativeBridge;
  const view = windowsWebView(host);
  return view ? { postMessage: (message) => view.postMessage({ channel: 'feedex', body: message }) } : null;
}
export const inNativeApp = (host?: BridgeHost) => Boolean(nativeBridge(host));
/** 데스크톱 앱이 문서마다 알려 주는 지원 기능(예: 'openSlap'). 기능이 생기기 전의 앱은 비어 있다. */
export function nativeFeatures(host: { feedexAppFeatures?: unknown } = globalThis as { feedexAppFeatures?: unknown }): string[] {
  const features = host.feedexAppFeatures;
  return Array.isArray(features) ? features.filter((feature): feature is string => typeof feature === 'string') : [];
}
/** 화면에 쓰는 앱 이름과 운영체제 이름. */
export const nativeAppName = (platform: NativePlatform | null = nativePlatform()) => platform === 'windows' ? t('윈도우 앱', "Windows app") : t('맥 앱', "Mac app");
export const nativeSystemName = (platform: NativePlatform | null = nativePlatform()) => platform === 'windows' ? 'Windows' : 'macOS';
/** 데스크톱 앱이 연 시스템 로그인 창(맥은 Safari, 윈도우는 기본 브라우저) 안인지. 이 창에서는 로그인한 계정을 앱에 넘기기만 한다. */
export const inNativeSignInWindow = (search = typeof location === 'undefined' ? '' : location.search) => new URLSearchParams(search).has('native-sign-in');
/** 로그인을 넘길 앱. 윈도우 앱은 native-sign-in=windows로 연다. */
export const nativeSignInPlatform = (search = typeof location === 'undefined' ? '' : location.search): NativePlatform => new URLSearchParams(search).get('native-sign-in') === 'windows' ? 'windows' : 'mac';
/**
 * 윈도우 앱이 로그인을 시작할 때 붙인 상태 값. 아무 웹사이트나 앱 주소를 열 수 있으므로, 앱은 이 값이 함께 돌아올 때만
 * 코드를 받는다. 모양이 다르면 넘기지 않는다.
 */
export function nativeSignInState(search = typeof location === 'undefined' ? '' : location.search): string | null {
  const state = new URLSearchParams(search).get('state');
  return state && /^[0-9a-f]{64}$/.test(state) ? state : null;
}
/** 시스템 로그인 창이 앱으로 돌려보내는 주소. 상태 값이 있으면 그대로 돌려준다. */
export function nativeSignInCallback(code: string, state: string | null) {
  return `feedex-reader://signed-in?code=${encodeURIComponent(code)}${state ? `&state=${state}` : ''}`;
}

// 웹 보기 자리를 가리는 창들. 앱의 원문 화면은 웹 화면 위에 놓이므로, 이것들이 열리면 원문 화면을 잠시 숨긴다.
// 좁은 창에서 쓰는 글 화면 메뉴(본문 도구, 번역·요약, 공유)도 원문 화면 위로 펼쳐지므로 함께 넣는다.
export const NATIVE_COVERS = 'dialog[open], [aria-modal="true"], .feedex-desktop-settings[open], .feedex-mobile-settings[open], .feedex-context-menu, .feedex-desktop-share-menu, .feedex-mobile-reader-menu';

/**
 * 웹 보기 자리의 위치와 덮인 상태. 앱은 이 자리에 로그인이 유지되는 원문 화면을 겹쳐 띄운다.
 * 창이 가려져도 숨기지 않는다. 원문 화면도 함께 가려지고, 숨겼다 다시 띄우면 깜빡이기만 한다.
 */
export function articlePlacement(slot: Pick<Element, 'getBoundingClientRect'>, doc: Pick<Document, 'querySelector'>, url: string, zoom: number, reload = 0): Extract<NativeMessage, { type: 'article' }> {
  const box = slot.getBoundingClientRect();
  const hidden = box.width < 1 || box.height < 1 || Boolean(doc.querySelector(NATIVE_COVERS));
  const message: Extract<NativeMessage, { type: 'article' }> = { type: 'article', url, zoom, hidden, rect: { x: Math.round(box.left), y: Math.round(box.top), width: Math.round(box.width), height: Math.round(box.height) } };
  if (reload > 0) message.reload = reload;
  return message;
}

/** 원문 화면 왼쪽에 알림을 띄울 공간이 있는 경우의 너비. */
export const nativeNoticeLeft = (left: number) => left >= 320 ? `${Math.round(left)}px` : '';
const setNoticePlacement = (rect?: NativeRect) => {
  const root = document.documentElement;
  const slot = rect && rect.width > 0 && rect.height > 0 ? rect : undefined;
  const left = slot ? nativeNoticeLeft(slot.x) : '';
  if (left !== root.style.getPropertyValue('--feedex-native-left')) {
    if (left) root.style.setProperty('--feedex-native-left', left);
    else root.style.removeProperty('--feedex-native-left');
  }
  root.toggleAttribute('data-feedex-native-notice-above', Boolean(slot && !left));
};

/** 웹 보기 자리를 앱에 계속 알린다. 자리가 사라지면 원문 화면을 거두게 한다. */
export function useNativeArticle(slot: RefObject<HTMLElement | null>, url: string | null, zoom: number, reload = 0) {
  useLayoutEffect(() => {
    const bridge = nativeBridge(), element = slot.current;
    if (!bridge) return;
    if (!url || !element) { bridge.postMessage({ type: 'article', url: null }); return; }
    let frame = 0, last = '';
    const send = () => {
      frame = 0;
      const message = articlePlacement(element, document, url, zoom, reload), key = JSON.stringify(message);
      setNoticePlacement(message.rect);
      if (key !== last) { last = key; bridge.postMessage(message); }
    };
    // 화면 갱신(requestAnimationFrame)에 맞추면 창이 가려진 동안 멈추므로 짧은 타이머로 모아 보낸다.
    const schedule = () => { if (!frame) frame = window.setTimeout(send, 16); };
    send();
    const resize = new ResizeObserver(schedule);
    resize.observe(element); resize.observe(document.documentElement);
    // 막대가 접히거나 대화상자·메뉴가 열리면 자리나 덮인 상태가 바뀐다.
    const changes = new MutationObserver(schedule);
    changes.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open', 'class', 'style', 'aria-modal', 'data-scroll-hidden'] });
    window.addEventListener('resize', schedule);
    return () => {
      window.clearTimeout(frame); resize.disconnect(); changes.disconnect();
      window.removeEventListener('resize', schedule);
      setNoticePlacement();
      bridge.postMessage({ type: 'article', url: null });
    };
  }, [slot, url, zoom, reload]);
}

/** 앱이 보낸 실제 배율. 계정 설정이나 기사 글자 크기에 섞어 저장하지 않는다. */
export function nativeAppScale(host: { feedexAppScale?: number } = globalThis as { feedexAppScale?: number }): number {
  const scale = host.feedexAppScale;
  return typeof scale === 'number' && Number.isFinite(scale) && scale >= 0.5 && scale <= 1.5 ? scale : 0.9;
}
const subscribeAppScale = (changed: () => void) => {
  window.addEventListener('feedex-app-scale', changed);
  return () => window.removeEventListener('feedex-app-scale', changed);
};
export const useNativeAppScale = () => useSyncExternalStore(subscribeAppScale, nativeAppScale, () => 0.9);

/** 데스크톱 앱이 문서마다 알려 주는 자기 버전(예: '2.13'). 버전을 알리기 전의 앱은 null이다. */
export function nativeAppVersion(host: { feedexAppVersion?: unknown } = globalThis as { feedexAppVersion?: unknown }): string | null {
  const version = host.feedexAppVersion;
  return typeof version === 'string' && /^\d+(?:\.\d+)*$/.test(version) ? version : null;
}
/** 점으로 나눈 버전을 숫자로 비교한다. a가 b보다 낮으면 true. */
export function olderVersion(a: string, b: string): boolean {
  const left = a.split('.').map(Number), right = b.split('.').map(Number);
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const x = left[index] ?? 0, y = right[index] ?? 0;
    if (x !== y) return x < y;
  }
  return false;
}
/** 사이트에 올려 둔 최신 앱 버전. 앱의 자동 업데이트(맥 appcast.xml, 윈도우 FeedEx-for-Windows.json)도 같은 값으로 만든다. */
export const LATEST_NATIVE_VERSION: Record<NativePlatform, string> = { mac: MAC_APP_VERSION, windows: WINDOWS_APP_VERSION };
/** 버전을 알리기 시작한 첫 버전. 버전을 알리지 않는 앱은 이보다 오래된 것이다. */
export const FIRST_REPORTING_VERSION: Record<NativePlatform, string> = { mac: '2.13', windows: '1.7' };
/**
 * 지금 앱보다 새 버전이 사이트에 올라와 있는지. 버전을 알리지 않는 예전 앱은, 버전을 알리는 앱이 이미 나왔다면 오래된 것이다.
 * 앱 밖(브라우저)에서는 늘 false다.
 */
export function nativeUpdateAvailable(host: BridgeHost & { feedexAppVersion?: unknown } = globalThis as BridgeHost & { feedexAppVersion?: unknown }): boolean {
  const platform = nativePlatform(host);
  if (!platform) return false;
  const latest = LATEST_NATIVE_VERSION[platform];
  const current = nativeAppVersion(host);
  return current ? olderVersion(current, latest) : !olderVersion(latest, FIRST_REPORTING_VERSION[platform]);
}

const articleTextWaits = new Map<string, (text: string | null) => void>();
/** 맥·윈도우 앱 원문 화면에 보이는 본문 글자를 받는다. 앱이 지원하지 않거나 답이 늦으면 null이다. */
export function nativeArticleText(url: string, timeoutMs = 2_500): Promise<string | null> {
  const bridge = nativeBridge();
  if (!bridge || !nativeFeatures().includes('articleText')) return Promise.resolve(null);
  const host = globalThis as { feedexArticleText?: (id: unknown, text: unknown) => void };
  host.feedexArticleText ??= (id, text) => { if (typeof id === 'string') articleTextWaits.get(id)?.(typeof text === 'string' && text.trim() ? text : null); };
  const id = crypto.randomUUID();
  return new Promise((resolve) => {
    const timer = setTimeout(() => finish(null), timeoutMs);
    function finish(text: string | null) { clearTimeout(timer); articleTextWaits.delete(id); resolve(text); }
    articleTextWaits.set(id, finish);
    bridge.postMessage({ type: 'articleText', id, url });
  });
}
