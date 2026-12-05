import type { LibraryTab } from '../components/MobileChrome';

/**
 * 단축키가 묶인 키. 영문 자판에서는 입력된 글자를 쓴다. 한글(또는 다른 비라틴) 자판에서는
 * 브라우저가 ㅁ을 입력하거나, 입력기가 키를 잡고 있을 때 "Process"를 알리므로 키 자리에서
 * 글자를 얻는다(KeyA). 글자가 아닌 키는 이름을 그대로 쓴다: "Escape", "ArrowDown".
 */
export function shortcutKey(event: Pick<KeyboardEvent, 'key' | 'code'>): string {
  if (/^[a-z]$/i.test(event.key)) return event.key.toLowerCase();
  const letter = /^Key([A-Z])$/.exec(event.code);
  return letter ? letter[1].toLowerCase() : event.key;
}

/** 탭 이동은 검색창이나 대화 상자가 키를 받기 전에 처리한다. */
export function listenLibraryTabShortcut(selectTab: (tab: LibraryTab) => void, win: Window = window): () => void {
  const keydown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
    const number = /^Digit([123])$/.exec(event.code)?.[1] ?? event.key;
    const tab = number === '1' ? 'all' : number === '2' ? 'unread' : number === '3' ? 'saved' : undefined;
    if (!tab) return;
    event.preventDefault();
    event.stopPropagation();
    selectTab(tab);
  };
  win.addEventListener('keydown', keydown, true);
  return () => win.removeEventListener('keydown', keydown, true);
}
