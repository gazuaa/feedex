import { apiRequest, type ArticleItem } from './api';
import { nativeBridge, nativeFeatures } from './nativeApp';
import { opensOriginalSeparately } from './originalWindow';
import { isAppleTouch, openAppLink, openClosingOnReturn, shareLinks, slapAppLink } from './share';
import { t } from '../shared/i18n';

type ShareClick = Pick<MouseEvent, 'preventDefault'>;

export function openShareLink(url: string, close: () => void, linkEvent?: ShareClick) {
  const bridge = nativeBridge();
  if (bridge && url.startsWith('https://')) {
    linkEvent?.preventDefault();
    bridge.postMessage({ type: 'openExternal', url });
  } else if (!bridge && url.startsWith('https://') && opensOriginalSeparately()) {
    // 아이폰 홈 화면 앱에서 다른 앱으로 넘어갔다 돌아오면 중간 창을 닫는다.
    linkEvent?.preventDefault();
    if (!openClosingOnReturn(url)) window.open(url, '_blank', 'noopener,noreferrer');
  } else if (linkEvent) {
    // 링크를 누른 경우에는 브라우저의 기본 동작이 끝난 뒤 메뉴를 닫는다.
    window.setTimeout(close, 0);
    return;
  } else if (url.startsWith('mailto:')) {
    window.location.href = url;
  } else {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
  close();
}

// 아이폰에서 텔레그램 앱을 먼저 시도한다. 앱이 없으면 t.me로 연다.
export function shareToTelegram(links: ReturnType<typeof shareLinks>, close: () => void) {
  if (nativeBridge() || !isAppleTouch(navigator.userAgent, navigator.maxTouchPoints)) { openShareLink(links.telegram, close); return; }
  close();
  openAppLink(links.telegramApp, () => { if (!(opensOriginalSeparately() && openClosingOnReturn(links.telegram))) window.open(links.telegram, '_blank', 'noopener,noreferrer'); }, window, 2500);
}

// 같은 이메일 앞으로 Slap에 기사를 맡긴다. 아이폰은 누른 링크 그대로 Safari에서 공유 창을 열어 팝업 차단을 피한다.
export async function shareToSlap(article: Pick<ArticleItem, 'id' | 'title' | 'url'>, onNotice: (text: string) => void, close: () => void, linkEvent: ShareClick) {
  const bridge = nativeBridge();
  const appleTouch = !bridge && isAppleTouch(navigator.userAgent, navigator.maxTouchPoints);
  if (!appleTouch) linkEvent.preventDefault();
  close();
  const target = { title: article.title.replace(/^(?:RT by|R to) @[a-z\d_]{1,15}:\s*/i, ''), url: article.url };
  const web = shareLinks(target).slap, app = slapAppLink(target);
  const left = await apiRequest<{ ok: boolean }>(`/api/articles/${article.id}/slap`, { method: 'POST', body: '{}' }).then(() => true, () => false);
  if (appleTouch) return;
  if (bridge) {
    // 맥·윈도우 앱은 설치된 Slap을 우선 열고, 이전 버전은 브라우저로 연다.
    bridge.postMessage(nativeFeatures().includes('openSlap') ? { type: 'openSlap', url: app, fallback: web } : { type: 'openExternal', url: web });
    return;
  }
  if (window.matchMedia?.('(pointer: coarse)').matches) { window.open(web, '_blank', 'noopener,noreferrer'); return; }
  openAppLink(app, () => onNotice(left ? t('Slap 앱이 열리지 않았어요. Slap을 열면 공유 창이 떠요.', 'The Slap app didn’t open. Open Slap to see the share sheet.') : t('Slap 앱이 열리지 않았어요. Chrome이나 Edge에 Slap 앱을 설치했는지 확인해 주세요.', 'The Slap app didn’t open. Check that the Slap app is installed in Chrome or Edge.')));
}
