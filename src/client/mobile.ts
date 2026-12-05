import { rebuildingScroll } from './mobileScrollRecovery';
import { COPY_THEME_MARKUP } from './copyTheme';
import { xFrameTools } from './xPostFrame';
import { FRAME_KEY_SCRIPT } from './frameKeys';
import { COPY_PHOTO_SCRIPT } from './photoTap';
import { X_THREAD_MARK } from '../shared/xThreadStyle';
import { publicCoinDeskArticle } from '../shared/publicWebPage';
import { useEffect, useState, useSyncExternalStore, type RefObject } from 'react';
import { ARTICLE_TABLE_STYLE, articleTableLabel, wrapArticleTables } from './articleTables';
const query = '(max-width: 1023px)';
const subscribe = (callback: () => void) => { const media = window.matchMedia(query); media.addEventListener('change', callback); return () => media.removeEventListener('change', callback); };
export const useMobileViewport = () => useSyncExternalStore(subscribe, () => window.matchMedia(query).matches, () => false);

// 안 읽은 글 목록을 통째로 읽으면 빈 화면만 남는다. 저장한 글은 읽어도 그대로 보이고,
// 검색 결과나 일부만 읽은 경우는 볼 글이 남아 있을 수 있어 그 자리에 둔다.
export function emptiesUnreadList(target: { scope: string; search: string; edge?: unknown }, unreadOnly: boolean, savedOnly: boolean) {
  return unreadOnly && !savedOnly && target.scope !== 'saved' && !target.search && !target.edge;
}

// 방향을 바꾸기 전에 움직임을 쌓는다. iOS 고무줄 스크롤은 잘라 내서
// 가장자리에서 튕겨도 막대가 깜빡이지 않게 한다.
export function scrollChrome(previous: { top: number; travel: number; hidden: boolean }, top: number, max: number, locked = false) {
  const next = Math.max(0, Math.min(max, top));
  const delta = next - previous.top;
  const travel = Math.sign(delta) === Math.sign(previous.travel) ? previous.travel + delta : delta;
  return { top: next, travel, hidden: locked || next < 24 ? false : travel > 18 ? true : travel < -12 ? false : previous.hidden };
}
/** `frame`은 자기 스크롤 위치를 알려 주는 웹 사본이다(framedCopy 참고). `ref`가 비었을 때 쓴다. */
export function useScrollChrome(ref: RefObject<HTMLElement | null>, enabled: boolean, resetKey = '', frame?: RefObject<HTMLIFrameElement | null>) {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    setHidden(false);
    const element = ref.current, copy = frame?.current;
    if (!enabled || (!element && !copy)) return;
    let position = { top: element?.scrollTop ?? 0, travel: 0, hidden: false }, viewport = element?.clientHeight ?? 0;
    const move = (top: number, max: number, height: number) => {
      // 아래쪽 막대가 접히면 화면이 커지며 위치가 당겨 올라가는데, 이것은 위로 다시 스크롤한 것이 아니다.
      const resized = height !== viewport;
      viewport = height;
      if (resized && top >= max - 1) { position = { ...position, top: Math.max(0, top), travel: 0 }; return; }
      const shell = (element ?? copy)!.closest('.feedex-mobile-library, .feedex-workspace');
      const locked = Boolean(document.querySelector('dialog[open]') || shell?.querySelector('.feedex-mobile-settings[open]')) || /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName ?? '');
      position = scrollChrome(position, top, max, locked);
      setHidden(position.hidden);
    };
    if (element) {
      const scroll = () => { if (!rebuildingScroll(element)) move(element.scrollTop, element.scrollHeight - element.clientHeight, element.clientHeight); };
      element.addEventListener('scroll', scroll, { passive: true });
      return () => element.removeEventListener('scroll', scroll);
    }
    const message = (event: MessageEvent) => {
      const sample = event.data?.sfeedScroll;
      if (event.source !== copy!.contentWindow || !Array.isArray(sample)) return;
      if (event.data.sfeedXPositioning === true) {
        // 처음 선택한 X 글로 이동하는 동안에도 상단과 하단 버튼을 보여 준다.
        position = { top: Math.max(0, Number(sample[0]) || 0), travel: 0, hidden: false };
        viewport = Number(sample[2]) || 0;
        setHidden(false);
        return;
      }
      move(Number(sample[0]) || 0, Number(sample[1]) || 0, Number(sample[2]) || 0);
    };
    window.addEventListener('message', message);
    return () => window.removeEventListener('message', message);
  }, [ref, frame, enabled, resetKey]);
  return enabled && hidden;
}

// 샌드박스 사본은 앱이 읽을 수 없으므로 사본이 자기 스크롤을 알린다.
// 보안 정책은 이 스크립트만 실행을 허용하고, 사본 자체는 스크립트 없이 둔다.
// 문서 전체는 옆으로 밀리지 않게 두되, 넓은 표의 가로 스크롤은 표 안에서 끝나게 한다.
// 어떤 페이지는 스크립트가 있어야만 휴대폰 배치로 바뀐다. 그런 페이지는 휴대폰에서 글이
// 데스크톱 열 옆의 좁은 틈에 놓이는데, 사본은 이를 sfeedSqueezed로 한 번 알린다.
// 사본에는 사이트 스크립트가 없어, 스크롤하면 접히던 고정 머리말(로고 띠 등)이 글 위에 붙은 채 따라온다.
// 페이지를 읽은 뒤 화면에 고정된 요소를 찾아 문서와 함께 스크롤되게 푼다. 위에 고정된 머리말은 문서 맨 위에 남고,
// 그 밖의 고정 요소도 처음 화면에만 놓인다. 모두 읽은 뒤 바꾸어 스타일 계산을 한 번만 한다.
// 고정 요소 안에서 화면 밖으로 조금 삐져나온 장식(빈 알림 상자 등)은 고정일 때는 문서 폭에 들지 않지만, 문서에 놓이면
// 문서를 몇 px 넓힌다. iOS는 그만큼만 넓어도 사본을 좌우로 밀고 튕기게 하므로, 푼 요소의 가로 넘침은 잘라 둔다.
export const UNPIN_SCRIPT = `const sfeedUnpin=()=>{const b=document.body;if(!b)return;const pinned=[];for(const e of b.getElementsByTagName('*')){const s=getComputedStyle(e),p=s.position;if(p==='fixed'||p==='sticky')pinned.push([e,p,s.overflowX])}for(const[e,p,x]of pinned){if(p==='fixed'){e.style.setProperty('position','absolute','important');if(x==='visible')e.style.setProperty('overflow-x','clip','important')}else{e.style.setProperty('position','relative','important');e.style.setProperty('top','auto','important');e.style.setProperty('bottom','auto','important')}}};addEventListener('DOMContentLoaded',sfeedUnpin);addEventListener('load',sfeedUnpin);`;
// 사본 안에서 누른 앱 단축키는 FRAME_KEY_SCRIPT가 앱으로 넘긴다(frameKeys.ts).
const copyPreamble = () => `<style>html,body{overflow-x:hidden!important}${ARTICLE_TABLE_STYLE}</style><meta http-equiv="Content-Security-Policy" content="script-src 'nonce-sfeed-scroll'"><script nonce="sfeed-scroll">${FRAME_KEY_SCRIPT};for(const type of ['touchstart','touchend','touchcancel'])addEventListener(type,e=>parent.postMessage({sfeedTouchCount:e.touches.length},'*'),{passive:true,capture:true});for(const type of ['touchstart','touchmove','touchend','touchcancel'])addEventListener(type,e=>{const p=(type==='touchend'||type==='touchcancel'?e.changedTouches:e.touches)[0];if(p)parent.postMessage({sfeedTouch:{type:type.slice(5),x:p.clientX,y:p.clientY,t:e.timeStamp,n:e.touches.length,width:innerWidth}},'*')},{passive:true,capture:true});addEventListener('pagehide',()=>parent.postMessage({sfeedTouchCount:0},'*'));addEventListener('scroll',()=>{const d=document.scrollingElement||document.documentElement;parent.postMessage({sfeedScroll:[d.scrollTop,d.scrollHeight-innerHeight,innerHeight],sfeedXPositioning:document.documentElement.hasAttribute('data-sfeed-x-positioning')},'*')},{passive:true});addEventListener('message',e=>{if(e.data?.sfeedScrollTop)scrollTo({top:0,behavior:'smooth'});const s=e.data?.sfeedInset;if(Array.isArray(s)){const b=document.body;if(b){b.style.paddingTop=(s[0]||0)+'px';b.style.paddingBottom=(s[1]||0)+'px'}}});parent.postMessage({sfeedReady:1},'*');let sfeedSent;const sfeedFit=()=>{let n=0,s=0;for(const p of document.querySelectorAll('p')){const l=p.textContent.trim().length,w=p.getBoundingClientRect().width;if(l>79&&w){n+=l;s+=l*w}}if(!sfeedSent&&innerWidth<700&&n>400&&s/n<innerWidth/2){sfeedSent=1;parent.postMessage({sfeedSqueezed:1},'*')}};addEventListener('load',sfeedFit);setTimeout(sfeedFit,4000);addEventListener('DOMContentLoaded',()=>{if(innerWidth<1024)(${wrapArticleTables.toString()})(document,${JSON.stringify(articleTableLabel())})});${UNPIN_SCRIPT}</script>`;
// 원문 스크립트가 없는 CoinDesk 사본에서는 접힌 공유 패널을 숨기고 기사 열을 프레임 폭에 맞춘다.
const COINDESK_MOBILE_WIDTH = `<style data-feedex-coindesk-width>
html, body { width: 100%; min-width: 0; max-width: 100%; margin-inline: 0; }
#content, #content .container-lg { box-sizing: border-box; min-width: 0 !important; max-width: 100% !important; }
#content .grid:has(> .article-content-wrapper) { grid-template-columns: minmax(0, 1fr) !important; }
#content .grid:has(> .article-content-wrapper) > * { min-width: 0 !important; grid-column: 1 / -1 !important; }
#content .article-content-wrapper { overflow-wrap: anywhere; }
#content .article-content-wrapper :is(figure, img, video) { max-width: 100%; }
#content .article-content-wrapper figure { margin-inline: 0; }
#content .article-content-wrapper img { height: auto; }
.share-dialog-button ~ [class~="translate-y-full"] { display: none !important; }
[class~="group/strip"] > div { box-sizing: border-box; max-width: 100%; overflow-x: auto; overscroll-behavior-x: contain; }
</style>`;

// 비탈릭 블로그는 세로 방향이면 제목을 4rem, 본문을 1.8rem으로 키운다. 휴대폰 폭에서는 본문과 도표가 들어갈 여백을 확보한다.
const VITALIK_MOBILE_STYLE = `<style data-feedex-vitalik-mobile>
#doc.markdown-body { box-sizing: border-box; max-width: 100%; padding: 16px 18px 28px; font-size: 1.0625rem; line-height: 1.65; overflow-wrap: anywhere; }
#doc.markdown-body :is(p, li, div, span, code, table) { font-size: inherit; }
#doc.markdown-body > h1 { font-size: clamp(1.625rem, 7.5vw, 2rem); line-height: 1.2; margin-top: 0; }
#doc.markdown-body h2 { font-size: 1.375rem; }
#doc.markdown-body h3 { font-size: 1.1875rem; }
#doc.markdown-body small { font-size: .875rem; }
#doc.markdown-body > br:has(+ h1),
#doc.markdown-body > h1 + small + small + br + br,
#doc.markdown-body > h1 + small + small + br + br + br { display: none; }
#doc.markdown-body > h1 + small + small + br { clear: both; }
</style>`;

function mobileCopyStyle(url?: string) {
  if (!url) return '';
  if (publicCoinDeskArticle(url)) return COINDESK_MOBILE_WIDTH;
  try {
    const site = new URL(url);
    if (/^https?:$/.test(site.protocol) && /^(?:vitalik\.eth\.limo|(?:www\.)?vitalik\.ca)$/i.test(site.host)) return VITALIK_MOBILE_STYLE;
  } catch { /* 주소를 읽지 못하면 기기 보정을 적용하지 않는다. */ }
  return '';
}

export const framedCopy = (html: string, mobileUrl?: string) => html.replace(/^(\s*<!doctype[^>]*>)?(\s*<html[^>]*>)?/i,
  (start) => start + copyPreamble() + COPY_THEME_MARKUP + xFrameTools(html) + (html.includes(X_THREAD_MARK) ? '' : COPY_PHOTO_SCRIPT) + mobileCopyStyle(mobileUrl));
