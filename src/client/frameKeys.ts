// 글 웹 사본과 X 글 화면은 sandbox 프레임이라, 글을 한 번 누르면 키 입력이 앱(window)까지 오지 않는다.
// 사본 안에서 앱 단축키(↑/↓/Esc/M/S/H/R/A/Q/W/C/O, Cmd·Ctrl+1/2/3)만 골라 부모에 넘기고, 부모는 같은 키를 window에 다시 보낸다.
// 그 밖의 키(스페이스·PageDown 스크롤, Cmd+C 복사 등)는 사본에 그대로 둔다. 사본이 겹쳐 그려져도 한 번만 넘긴다.
export const FRAME_KEY_SCRIPT = `if (!window.sfeedKeys) {
  window.sfeedKeys = 1;
  const sendKey = e => {
    e.preventDefault();
    parent.postMessage({ sfeedKey: { key: e.key, code: e.code, metaKey: e.metaKey, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey } }, '*');
  };
  addEventListener('keydown', e => {
    if (e.defaultPrevented || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
    if (!/^Digit[123]$/.test(e.code) && !/^[123]$/.test(e.key)) return;
    e.stopPropagation();
    sendKey(e);
  }, true);
  addEventListener('keydown', e => {
    if (e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target?.closest?.('input,textarea,select,[contenteditable]:not([contenteditable=false])')) return;
    const letter = /^Key([A-Z])$/.exec(e.code)?.[1]?.toLowerCase() || (/^[a-z]$/i.test(e.key) ? e.key.toLowerCase() : '');
    if (e.key === 'Escape' || (!e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown' || (letter && 'msrhaqwco'.includes(letter))))) sendKey(e);
  });
}`;

interface ForwardedKey { key: string; code: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }

function forwardedKey(value: unknown): ForwardedKey | null {
  if (!value || typeof value !== 'object') return null;
  const { key, code, metaKey, ctrlKey, shiftKey } = value as Record<string, unknown>;
  if (typeof key !== 'string' || typeof code !== 'string' || key.length > 20 || code.length > 20) return null;
  return { key, code, metaKey: metaKey === true, ctrlKey: ctrlKey === true, shiftKey: shiftKey === true };
}

/** 앱이 만든 srcdoc 사본에서 온 단축키를 window의 keydown으로 다시 보낸다. 사이트를 그대로 띄운 프레임의 메시지는 받지 않는다. */
export function listenFrameKeys(win: Window = window): () => void {
  const message = (event: MessageEvent) => {
    const data = forwardedKey(event.data?.sfeedKey);
    if (!data || !event.source) return;
    const fromCopy = [...win.document.querySelectorAll('iframe[srcdoc]')].some((frame) => (frame as HTMLIFrameElement).contentWindow === event.source);
    if (!fromCopy) return;
    win.dispatchEvent(new KeyboardEvent('keydown', { ...data, bubbles: true, cancelable: true }));
  };
  win.addEventListener('message', message);
  return () => win.removeEventListener('message', message);
}

/** H로 지금 열린 글의 공유 창을 연다. 단축키는 App이 받고, 공유 창은 ArticleDrawer가 연다. */
export const SHARE_ARTICLE_EVENT = 'feedex:share-article';
