import { t } from '../shared/i18n';
import { useEffect, useRef, useState, type RefObject } from 'react';
import hlsUrl from 'hls.js/dist/hls.light.min.js?url';
import playerUrl from './xFramePlayer.js?url';
import { isXStatusUrl, xProfile } from '../shared/xFeed';
import { isXArticleUrl, openInApp, xArticleCardTarget } from './share';
import { opensOriginalSeparately } from './originalWindow';
import { X_THREAD_MARK } from '../shared/xThreadStyle';
import { COMMIT_SHARE, isBackSwipe } from './swipeBack';
import { bindPhotoZoom } from './photoZoom';

const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const YT_FRAME_SCRIPT = `<script nonce="sfeed-scroll">{let y;const p=()=>{if(!y)return;const r=y.getBoundingClientRect();parent.postMessage({sfeedYouTubeRect:[r.left,r.top,r.width,r.height]},'*')};addEventListener('click',e=>{const a=e.target.closest('a[data-yt-id]');if(!a||e.button||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;e.preventDefault();y=a;const r=a.getBoundingClientRect();parent.postMessage({sfeedYouTube:{id:a.getAttribute('data-yt-id'),start:Number(a.getAttribute('data-yt-start'))||0,rect:[r.left,r.top,r.width,r.height]}},'*')});addEventListener('scroll',p,{passive:true});addEventListener('resize',p)}</script>`;

// 저장된 사본에도 한 장은 사진 비율, 여러 장은 같은 높이의 갤러리로 표시한다.
const X_MEDIA_LAYOUT = `<style>
main .media:has(> .photo:not(.video)) { container-type: inline-size; grid-template-columns: minmax(0, 1fr); }
main .media > .photo:not(.video) { min-width: 0; overflow: hidden; border-radius: 14px; }
main .media > .photo:not(.video) > img {
  width: 100%; height: auto; aspect-ratio: auto 4 / 3; max-height: min(520px, 135cqw); margin: 0;
  object-fit: cover;
}
main .media .photo.video { aspect-ratio: 16 / 9; max-height: 520px; overflow: hidden; border-radius: 14px; }
main .media .photo.video > img { position: absolute; inset: 0; height: 100%; margin: 0; object-fit: contain; }
main .media:has(> .photo + .photo):not(:has(> :not(.photo), > .video)) {
  grid-template-columns: repeat(2, minmax(0, 1fr)); grid-auto-rows: 1fr;
  gap: 2px; aspect-ratio: 16 / 9; max-height: 520px; overflow: hidden; border-radius: 14px;
}
main .media:has(> .photo:nth-child(2)):not(:has(> :not(.photo), > .video)) > .photo { border-radius: 0; min-height: 0; }
main .media:has(> .photo:nth-child(3):last-child):not(:has(> :not(.photo), > .video)) > .photo:first-child { grid-row: span 2; }
main .media:has(> .photo:nth-child(2)):not(:has(> :not(.photo), > .video)) > .photo > img {
  position: absolute; inset: 0; height: 100%; max-height: none; border: 0; border-radius: 0;
}
main .card { container-type: inline-size; }
main .card > img {
  aspect-ratio: 16 / 9; height: min(320px, 56.25cqw); object-fit: contain;
  background: rgb(128 128 128 / 0.08);
}
</style>`;

// 답글을 열면 선택한 글부터 보여 준다. 위쪽 사진이 늦게 그려져도 위치를 유지하다가 사용자가 조작하면 멈춘다.
// 미리보기에서 이미 내려 읽었다면(sfeedXReading으로 알린 거리) 완성된 대화도 선택한 글에서 그만큼 내려간 자리에서 연다.
// 앱은 사본이 sfeedReady를 보내면 그 거리를 sfeedXResume으로 돌려준다(useXReadingCarry).
const X_THREAD_START_SCRIPT = `<script nonce="sfeed-scroll">
{
  const root = document.documentElement;
  let selected = null, resume = 0, holding = null, touched = false;
  const start = () => {
    const inset = parseFloat(document.body?.style.paddingTop) || 0;
    return window.scrollY + selected.getBoundingClientRect().top - inset - 8;
  };
  const position = () => {
    if (holding && !holding.signal.aborted) window.scrollTo({ top: start() + resume, behavior: 'instant' });
  };
  const release = () => { holding?.abort(); holding = null; delete root.dataset.sfeedXPositioning; };
  const stop = () => { touched = true; release(); };
  const hold = () => {
    if (!selected || touched) return;
    if (holding) { position(); return; }
    holding = new AbortController();
    const options = { capture: true, passive: true, signal: holding.signal };
    const observer = new ResizeObserver(position);
    holding.signal.addEventListener('abort', () => observer.disconnect());
    for (const event of ['pointerdown', 'touchstart', 'wheel', 'keydown']) addEventListener(event, stop, options);
    root.dataset.sfeedXPositioning = '';
    for (let post = selected; post; post = post.previousElementSibling) observer.observe(post, { box: 'border-box' });
    position();
    setTimeout(release, 4000);
  };
  addEventListener('message', event => {
    if (event.source !== parent) return;
    if (Array.isArray(event.data?.sfeedInset)) position();
    const offset = event.data?.sfeedXResume;
    if (typeof offset === 'number' && offset > 0 && !touched) { resume = offset; hold(); }
  });
  addEventListener('DOMContentLoaded', () => {
    selected = document.querySelector('main > article.post.main');
    if (!selected) return;
    addEventListener('scroll', () => parent.postMessage({ sfeedXReading: Math.max(0, Math.round(window.scrollY - start())) }, '*'), { passive: true });
    let earlier = false;
    for (let post = selected.previousElementSibling; post; post = post.previousElementSibling) {
      if (post.matches('article.post.before') && post.querySelector('.text')) earlier = true;
    }
    if (earlier || resume) hold();
  }, { once: true });
}
</script>`;

/** 영상 재생기는 X 사본과 YouTube 임베드 사본에서만 연결하고, 실제 코드는 재생할 때 불러온다. */
export function xFrameTools(html: string): string {
  const yt = html.includes('data-yt-id=') ? YT_FRAME_SCRIPT : '';
  if (!html.includes(X_THREAD_MARK)) return yt;
  const asset = (path: string) => escape(new URL(path, location.origin).href);
  // srcdoc 프레임은 바깥 iframe의 referrerPolicy만으로 내부 영상 요청의 Referer를 없애지 못한다.
  // 댓글·앞뒤 글은 X처럼 링크가 아닌 곳(본문·빈 곳)을 눌러도 그 글을 연다. 글자를 고르는 중이거나 영상·사진·인용 칸이면 열지 않는다.
  // iOS는 click 처리가 칸 자신(또는 body 아래 조상)에 없으면 누름을 click으로 바꾸지 않는다(cursor:pointer만으로는 안 됐다).
  // 그래서 문서를 다 읽은 뒤 댓글 칸마다 빈 click 처리를 달아, 누름이 아래 문서 전체 처리까지 올라오게 한다.
  return `<meta name="referrer" content="no-referrer"><style>article.post:not(.main){cursor:pointer;-webkit-tap-highlight-color:transparent}</style><script nonce="sfeed-scroll">addEventListener('error',e=>{if(e.target?.tagName==='IMG')e.target.style.visibility='hidden'},true);addEventListener('DOMContentLoaded',()=>{for(const r of document.querySelectorAll('article.post:not(.main)'))r.onclick||=()=>{}});addEventListener('click',e=>{if(e.button||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;const p=e.target.closest('a.photo:not(.video)');if(p){e.preventDefault();const box=p.closest('.media,.quote,article')||document,all=[...box.querySelectorAll('a.photo:not(.video)')],urls=all.map(x=>x.href||x.querySelector('img')?.src||'').filter(Boolean);if(urls.length)parent.postMessage({sfeedXPhotos:{urls,index:Math.max(0,all.indexOf(p))}},'*');return}const a=e.target.closest('a[href]');if(!a){const r=e.target.closest('article.post:not(.main)');if(!r||e.target.closest('video,audio,button,.media,.quote')||String(getSelection()||''))return;const l=[...r.querySelectorAll('.body > .who a[href]')].find(x=>x.href.includes('/status/'));if(!l)return;const w=r.querySelector('.body > .who');parent.postMessage({sfeedXPost:l.href.split('#')[0],quoteText:r.querySelector('.body > .text')?.innerText?.trim()||'',quoteName:w?.querySelector('b')?.innerText?.trim()||'',quoteHandle:(w?.querySelector('span')?.innerText?.trim()||'').replace(/^@/,'')},'*');return}if(a.hasAttribute('data-x-external'))return;if(/^https?:\\/\\/(?:www\\.|mobile\\.)?(?:x|twitter)\\.com\\/(?:i|[a-z\\d_]{1,15})\\/articles?\\/\\d+/i.test(a.href)){e.preventDefault();const w=a.closest('article.post')?.querySelector('.body > .who');parent.postMessage({sfeedXArticle:a.href,card:a.matches('a.card'),quoteText:a.querySelector('strong')?.innerText?.trim()||'',quoteName:w?.querySelector('b')?.innerText?.trim()||'',quoteHandle:(w?.querySelector('span')?.innerText?.trim()||'').replace(/^@/,'')},'*');return}if(/^https?:\\/\\/(?:www\\.|mobile\\.)?(?:x|twitter)\\.com\\/[a-z\\d_]{1,15}\\/?(?:[?#]|$)/i.test(a.href)){e.preventDefault();parent.postMessage({sfeedXProfile:a.href},'*');return}const m=/^https?:\\/\\/(?:(?:www\\.|mobile\\.)?(?:twitter\\.com|x\\.com)|[^/]+)\\/([a-z\\d_]{1,15})\\/status\\/(\\d{1,20})(?:[/?#]|$)/i.exec(a.href);if(m){e.preventDefault();const u='https://x.com/'+m[1]+'/status/'+m[2];const q=a.closest('.quote');const t=q?.querySelector('.text')?.innerText?.trim()||'';const n=q?.querySelector('.who b')?.innerText?.trim()||'';const h=(q?.querySelector('.who span')?.innerText?.trim()||'').replace(/^@/,'');parent.postMessage({sfeedXPost:u,quoteText:t,quoteName:n,quoteHandle:h},'*')}})</script>`
    + X_MEDIA_LAYOUT + X_THREAD_START_SCRIPT
    + (html.includes('data-hls-src=') ? `<script nonce="sfeed-scroll" defer src="${asset(playerUrl)}" data-hls="${asset(hlsUrl)}"></script>` : '')
    + yt;
}

export function fullXPhotoUrl(url: string): string {
  if (!/^https:\/\/pbs\.twimg\.com\/media\//i.test(url)) return url;
  return url.replace(/([?&])name=(?:small|medium|thumb|tiny|240x240|360x360)(?=&|$)/i, '$1name=large');
}

/** 본문 사진을 새 탭으로 내보내지 않고 앱 안의 모달 뷰어로 크게 보여 준다. */
let activePhoto: { discard: () => void } | null = null;
let photoClosing: Promise<void> | null = null;
const PHOTO_HISTORY = 'sfeedPhotoViewer';

export function openPhotoViewer(rawUrls: string[], startIndex = 0) {
  const urls = rawUrls.filter((u): u is string => typeof u === 'string' && /^https?:\/\//i.test(u)).map(fullXPhotoUrl);
  if (!urls.length || typeof document === 'undefined') return;
  if (photoClosing) {
    let cancelled = false, close: (() => void) | undefined;
    void photoClosing.then(() => { if (!cancelled) close = openPhotoViewer(rawUrls, startIndex); });
    return () => { cancelled = true; close?.(); };
  }
  activePhoto?.discard();

  let index = Math.max(0, Math.min(urls.length - 1, Math.floor(startIndex) || 0));
  let zoomed = false;

  const dialog = document.createElement('dialog');
  const mobile = window.matchMedia?.('(max-width: 1023px)').matches === true;
  const animated = mobile && typeof dialog.animate === 'function' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const previousFocus = document.activeElement;
  dialog.setAttribute('data-sfeed-photo-viewer', '');
  dialog.setAttribute('aria-label', t('사진 크게 보기', "Open photo"));
  dialog.setAttribute('aria-modal', 'true');
  dialog.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;height:100dvh;max-width:100vw;max-height:100vh;max-height:100dvh;margin:0;padding:0;border:0;background:rgba(2,6,23,0.92);backdrop-filter:blur(6px);color:#f8fafc;overflow:hidden;display:flex;flex-direction:column;user-select:none;z-index:9999';
  // 휴대폰에서는 화면 전체 대신 사진만 확대하므로 터치를 사진 보기가 모두 맡는다.
  dialog.style.touchAction = mobile ? 'none' : 'pan-y';

  // 홈 화면 앱에서는 화면 위쪽 상태 표시줄·노치 아래로 닫기 단추를 내린다.
  const header = document.createElement('div');
  header.style.cssText = 'height:calc(52px + env(safe-area-inset-top));box-sizing:border-box;padding:env(safe-area-inset-top) calc(16px + env(safe-area-inset-right)) 0 calc(16px + env(safe-area-inset-left));display:flex;align-items:center;justify-content:space-between;gap:12px;flex-shrink:0;background:linear-gradient(to bottom,rgba(2,6,23,0.75),transparent);z-index:2';

  const counter = document.createElement('span');
  counter.setAttribute('data-photo-counter', '');
  counter.style.cssText = 'font-size:14px;font-weight:600;color:#cbd5e1;font-variant-numeric:tabular-nums';

  const controls = document.createElement('div');
  controls.style.cssText = 'display:flex;align-items:center;gap:8px';

  const btnStyle = 'height:36px;padding:0 12px;border-radius:9999px;border:1px solid rgba(255,255,255,0.2);background:rgba(15,23,42,0.75);color:#fff;font-size:13px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;justify-content:center';
  const zoomBtn = document.createElement('button');
  zoomBtn.type = 'button';
  zoomBtn.setAttribute('data-photo-zoom', '');
  zoomBtn.style.cssText = btnStyle;

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.setAttribute('data-photo-close', '');
  closeBtn.setAttribute('aria-label', t('사진 닫기', "Close photo"));
  closeBtn.title = t('닫기 (ESC)', "Close (Esc)");
  closeBtn.style.cssText = `${btnStyle};width:36px;padding:0;font-size:16px`;
  closeBtn.textContent = '✕';

  // 휴대폰은 두 손가락으로 확대하므로 확대 단추를 두지 않는다.
  if (mobile) controls.append(closeBtn); else controls.append(zoomBtn, closeBtn);
  header.append(counter, controls);

  const stage = document.createElement('div');
  stage.setAttribute('data-photo-stage', '');
  stage.style.cssText = 'flex:1;min-height:0;width:100%;overflow:auto;overscroll-behavior:contain;touch-action:pan-y;display:flex;align-items:center;justify-content:center;padding:8px 16px calc(24px + env(safe-area-inset-bottom))';

  const img = document.createElement('img');
  img.setAttribute('data-photo-img', '');
  img.alt = '';
  img.referrerPolicy = 'no-referrer';
  stage.append(img);
  if (mobile) stage.style.overflow = 'hidden';
  const pinch = mobile ? bindPhotoZoom(stage, img, { edge: 32 }) : null;
  if (pinch) stage.style.touchAction = 'none';
  const zoomedIn = () => pinch ? pinch.zoomed() : zoomed;

  const navBtnStyle = 'position:fixed;top:50%;transform:translateY(-50%);width:44px;height:44px;border-radius:9999px;border:1px solid rgba(255,255,255,0.2);background:rgba(15,23,42,0.75);color:#fff;font-size:26px;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;z-index:3';
  const prevBtn = document.createElement('button');
  prevBtn.type = 'button';
  prevBtn.setAttribute('data-photo-prev', '');
  prevBtn.setAttribute('aria-label', t('이전 사진', "Previous photo"));
  prevBtn.style.cssText = `${navBtnStyle};left:16px`;
  prevBtn.textContent = '‹';

  const nextBtn = document.createElement('button');
  nextBtn.type = 'button';
  nextBtn.setAttribute('data-photo-next', '');
  nextBtn.setAttribute('aria-label', t('다음 사진', "Next photo"));
  nextBtn.style.cssText = `${navBtnStyle};right:16px`;
  nextBtn.textContent = '›';

  const render = () => {
    img.src = urls[index];
    counter.textContent = urls.length > 1 ? `${index + 1} / ${urls.length}` : '';
    stage.style.alignItems = zoomed ? 'flex-start' : 'center';
    img.style.cssText = zoomed
      ? 'width:min(94vw,1080px);max-width:none;max-height:none;height:auto;border-radius:8px;cursor:zoom-out;margin:0 auto;display:block'
      : 'max-width:min(92vw,1200px);max-height:calc(100dvh - 84px - env(safe-area-inset-top) - env(safe-area-inset-bottom));width:auto;height:auto;object-fit:contain;border-radius:8px;cursor:zoom-in;display:block';
    pinch?.reset();
    zoomBtn.textContent = zoomed ? t('화면 맞춤', "Fit to screen") : t('확대 보기', "Zoom in");
    if (urls.length > 1) {
      prevBtn.disabled = index === 0;
      nextBtn.disabled = index === urls.length - 1;
      prevBtn.style.opacity = index === 0 ? '0.25' : '1';
      nextBtn.style.opacity = index === urls.length - 1 ? '0.25' : '1';
      prevBtn.style.cursor = index === 0 ? 'default' : 'pointer';
      nextBtn.style.cursor = index === urls.length - 1 ? 'default' : 'pointer';
    }
  };

  let closed = false, closing = false;
  let animation: Animation | undefined;
  const page = window.location?.href;
  const history = window.history;
  const currentState = history?.state;
  const previousState = currentState?.[PHOTO_HISTORY] ? currentState[PHOTO_HISTORY].previous : currentState;
  const marker = mobile ? { previous: previousState } : null;
  if (marker && !currentState?.[PHOTO_HISTORY]) history.pushState({ ...currentState, [PHOTO_HISTORY]: marker }, '');
  let finishClosing: (() => void) | undefined;
  const removeViewer = () => {
    if (closed) return;
    closed = true;
    if (activePhoto === viewer) activePhoto = null;
    animation?.cancel();
    if (typeof dialog.close === 'function' && dialog.open) dialog.close();
    dialog.remove();
    pinch?.destroy();
    if (mobile && previousFocus instanceof window.HTMLElement && previousFocus.tagName !== 'IFRAME') previousFocus.focus({ preventScroll: true });
  };
  const discard = () => {
    window.removeEventListener('popstate', onPop, true);
    window.removeEventListener('pagehide', onHide);
    finishClosing?.();
    removeViewer();
  };
  const viewer = { discard };
  const onPop = (event: PopStateEvent) => {
    if (!marker || window.location.href !== page || event.state?.[PHOTO_HISTORY]) { discard(); return; }
    const previous = previousState?.sfeedNavigation, next = event.state?.sfeedNavigation;
    const sameEntry = next?.index === previous?.index && next?.account === previous?.account;
    const skipped = previous && (!next || (next.account === previous.account && next.index < previous.index));
    if (!sameEntry && !skipped) { discard(); return; }
    event.stopImmediatePropagation();
    if (skipped) {
      // iOS는 프레임의 메시지로 연 사진의 기록을 건너뛸 수 있다. 이 경우 보고 있던 글의 기록을 복원한다.
      history.pushState(previousState, '');
    }
    if (closing) discard();
    else dismiss('slide', discard);
  };
  const onHide = () => {
    if (marker && history.state?.[PHOTO_HISTORY]) history.replaceState(previousState, '');
    discard();
  };
  const releaseHistory = () => {
    if (!marker || !history.state?.[PHOTO_HISTORY]) { discard(); return; }
    // 기록이 돌아오기 전에 다시 눌러도 이전 닫기가 새 사진을 닫지 않게 한다.
    photoClosing = new Promise<void>((resolve) => {
      const timeout = window.setTimeout(() => {
        if (history.state?.[PHOTO_HISTORY]) history.replaceState(previousState, '');
        discard();
      }, 500);
      finishClosing = () => { window.clearTimeout(timeout); photoClosing = null; resolve(); };
    });
    removeViewer();
    history.back();
  };
  const dismiss = (motion: 'fade' | 'slide', done: () => void) => {
    if (closed || closing) return;
    closing = true;
    if (!animated || !dialog.open) { done(); return; }
    animation?.cancel();
    animation = dialog.animate([{ opacity: 1, transform: 'translateX(0)' }, motion === 'slide'
      ? { opacity: 0, transform: 'translateX(25vw)' } : { opacity: 0, transform: 'scale(.98)' }],
    { duration: 180, easing: 'ease-out', fill: 'forwards' });
    void animation.finished.then(done, () => {});
  };
  const close = () => dismiss('fade', releaseHistory);
  const step = (delta: number) => {
    const next = index + delta;
    if (next < 0 || next >= urls.length) return;
    index = next;
    zoomed = false;
    stage.scrollTop = 0;
    stage.scrollLeft = 0;
    render();
  };
  const toggleZoom = () => {
    zoomed = !zoomed;
    render();
  };

  closeBtn.addEventListener('click', close);
  zoomBtn.addEventListener('click', () => toggleZoom());
  img.addEventListener('click', (e) => {
    e.stopPropagation();
    // 휴대폰에서 사진을 눌러도 크기를 바꾸지 않는다. 확대는 두 손가락으로만 한다.
    if (!pinch) toggleZoom();
  });
  stage.addEventListener('click', (e) => {
    if (e.target !== stage || (pinch && !pinch.clickAllowed())) return;
    // 확대한 사진 바깥을 누르면 먼저 원래 크기로 돌아간다.
    if (pinch?.zoomed()) pinch.reset(true); else close();
  });
  header.addEventListener('click', (e) => { if (e.target === header) close(); });
  prevBtn.addEventListener('click', (e) => { e.stopPropagation(); step(-1); });
  nextBtn.addEventListener('click', (e) => { e.stopPropagation(); step(1); });
  dialog.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  // 브라우저 기본 닫기나 기록 이동에서도 닫힌 레이어가 목록 위에 남지 않게 한다.
  dialog.addEventListener('close', close);
  window.addEventListener('popstate', onPop, true);
  window.addEventListener('pagehide', onHide, { once: true });
  activePhoto = viewer;
  dialog.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); step(-1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); step(1); }
  });

  let touchStart: { x: number; y: number; time: number } | null = null;
  dialog.addEventListener('touchstart', (e) => {
    const touch = e.touches[0];
    touchStart = e.touches.length === 1 ? { x: touch.clientX, y: touch.clientY, time: e.timeStamp } : null;
    // iOS의 화면 가장자리 동작을 시작점에서 막아 사진 아래의 글로 전달되지 않게 한다.
    if (mobile && touchStart && touchStart.x <= 32 && e.cancelable) e.preventDefault();
  }, { passive: false });
  dialog.addEventListener('touchcancel', () => { touchStart = null; }, { passive: true });
  dialog.addEventListener('touchmove', (e) => {
    const start = touchStart, touch = e.touches[0];
    if (!mobile || !start || !touch || e.touches.length !== 1 || !e.cancelable) return;
    const dx = touch.clientX - start.x;
    if ((start.x <= 32 || (urls.length === 1 && !zoomedIn())) && dx > 12 && dx > Math.abs(touch.clientY - start.y) * 1.5) e.preventDefault();
  }, { passive: false });
  dialog.addEventListener('touchend', (e) => {
    const start = touchStart, touch = e.changedTouches[0];
    touchStart = null;
    if (!start || !touch || e.changedTouches.length !== 1) return;
    const dx = touch.clientX - start.x, dy = touch.clientY - start.y;
    const backSwipe = isBackSwipe(start, { x: touch.clientX, y: touch.clientY, time: e.timeStamp }) || (dx >= window.innerWidth * COMMIT_SHARE && dx > Math.abs(dy) * 1.8);
    if (mobile && (start.x <= 32 || (urls.length === 1 && !zoomedIn())) && backSwipe) {
      if (e.cancelable) e.preventDefault();
      dismiss('slide', releaseHistory);
      return;
    }
    if (zoomedIn() || !stage.contains(e.target as Node)) return;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) step(dx < 0 ? 1 : -1);
    // 휴대폰에서는 사진을 아래로 끌어내려 닫는다.
    else if (dy > 90 && dy > Math.abs(dx) * 1.5) close();
  }, { passive: false });

  dialog.append(header, stage);
  if (urls.length > 1) dialog.append(prevBtn, nextBtn);
  document.body.append(dialog);
  render();
  // iOS에서 showModal의 비활성 영역이 닫은 뒤에도 웹뷰의 스크롤을 막을 수 있다.
  if (mobile) { dialog.setAttribute('open', ''); closeBtn.focus({ preventScroll: true }); }
  else if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
  if (animated) animation = dialog.animate([{ opacity: 0, transform: 'scale(.98)' }, { opacity: 1, transform: 'scale(1)' }], { duration: 160, easing: 'ease-out' });
  return () => { if (mobile) { if (!closing && !closed) { closing = true; releaseHistory(); } } else close(); };
}

/** X 프로필을 앱 안 프로필 화면에 띄우라고 App에 알리는 이벤트. detail은 프로필 주소다. */
export const X_PROFILE_EVENT = 'feedex:x-profile';

export interface XQuoteHint {
  text: string;
  name?: string;
  handle?: string;
}

export function useXPostFrame(frame: RefObject<HTMLIFrameElement | null>, onOpen?: (url: string, hint?: XQuoteHint) => void, resetKey = '') {
  const open = useRef(onOpen); open.current = onOpen;
  useEffect(() => {
    let closePhoto: (() => void) | undefined;
    const message = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return;
      const photos = event.data?.sfeedXPhotos;
      if (photos && Array.isArray(photos.urls)) {
        closePhoto = openPhotoViewer(photos.urls, Number(photos.index) || 0);
        return;
      }
      // X 아티클 카드의 번호는 글 번호다. 그 글을 앱 안 X 글 화면으로 연다(서버가 아티클 본문을 펼쳐 준다).
      // 카드가 아닌 아티클 주소(x.com/계정/article/번호)는 X 앱이 받게 연다(모바일 웹은 아티클을 지원하지 않는다).
      const article = event.data?.sfeedXArticle;
      if (typeof article === 'string' && isXArticleUrl(article)) {
        // 카드 링크에는 글 번호만 있다. 카드를 단 글의 계정으로 주소를 만들어, 불러오는 동안에도 글쓴이를 보여 준다.
        const handle = typeof event.data?.quoteHandle === 'string' && /^[a-z\d_]{1,15}$/i.test(event.data.quoteHandle) ? event.data.quoteHandle : '';
        const card = event.data?.card === true ? xArticleCardTarget(article) : null;
        const post = card && handle ? card.replace('/i/status/', `/${handle}/status/`) : card;
        const name = typeof event.data?.quoteName === 'string' ? event.data.quoteName : '';
        const title = typeof event.data?.quoteText === 'string' ? event.data.quoteText : '';
        if (post && open.current) open.current(post, handle ? { text: title, name, handle } : undefined);
        else openInApp(post || article.replace(/^http:/i, 'https:'), opensOriginalSeparately());
        return;
      }
      // 작성자·멘션 프로필은 X 글 화면처럼 앱이 그린 프로필 화면으로 연다(App → XProfilePanel).
      const profile = event.data?.sfeedXProfile;
      if (typeof profile === 'string') {
        const account = xProfile(profile);
        if (account) window.dispatchEvent(new CustomEvent(X_PROFILE_EVENT, { detail: account.url }));
        else openInApp(profile.replace(/^http:/i, 'https:'), opensOriginalSeparately());
        return;
      }
      const url = event.data?.sfeedXPost;
      if (typeof url === 'string' && isXStatusUrl(url)) {
        const text = typeof event.data?.quoteText === 'string' ? event.data.quoteText : '';
        const name = typeof event.data?.quoteName === 'string' ? event.data.quoteName : '';
        const handle = typeof event.data?.quoteHandle === 'string' ? event.data.quoteHandle.replace(/^@/, '') : '';
        open.current?.(url, text ? { text, name, handle } : undefined);
      }
    };
    window.addEventListener('message', message);
    return () => { window.removeEventListener('message', message); closePhoto?.(); };
  }, [frame, resetKey]);
}

/**
 * X 글은 미리보기를 먼저 보여 주고 완성된 대화로 바꾼다. 미리보기에서 내려 읽던 자리를 완성본에 넘겨,
 * 바뀌는 순간 글 맨 위로 돌아가지 않게 한다. `waiting`은 `frame`이 지금 미리보기인지다.
 */
export function useXReadingCarry(frame: RefObject<HTMLIFrameElement | null>, waiting: boolean, key: string) {
  const latest = useRef({ waiting, key }); latest.current = { waiting, key };
  const reading = useRef<{ key: string; offset: number } | null>(null);
  useEffect(() => {
    reading.current = null;
    const message = (event: MessageEvent) => {
      const source = frame.current?.contentWindow;
      if (!source || event.source !== source) return;
      const { waiting, key } = latest.current;
      const offset = event.data?.sfeedXReading;
      if (waiting && typeof offset === 'number' && Number.isFinite(offset)) { reading.current = { key, offset }; return; }
      if (!waiting && event.data?.sfeedReady && reading.current?.key === key) {
        if (reading.current.offset > 0) source.postMessage({ sfeedXResume: reading.current.offset }, '*');
        reading.current = null;
      }
    };
    window.addEventListener('message', message);
    return () => window.removeEventListener('message', message);
  }, [frame, key]);
}

export interface ActiveYouTubeEmbed {
  id: string;
  start: number;
  rect: [number, number, number, number];
}

/** 웹 사본 안의 YouTube 카드를 누르면 그 자리 위에 실제 YouTube 플레이어를 포개어 띄운다. */
export function useYouTubeCopyFrame(frame: RefObject<HTMLIFrameElement | null>, webZoom: number, resetKey: string) {
  const [active, setActive] = useState<ActiveYouTubeEmbed | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const rectRef = useRef<[number, number, number, number] | null>(null);
  const zoomRef = useRef(webZoom);
  zoomRef.current = webZoom;

  const applyRect = (rect: [number, number, number, number], zoom: number) => {
    const el = overlayRef.current;
    if (!el) return;
    el.style.left = `${rect[0] * zoom}px`;
    el.style.top = `${rect[1] * zoom}px`;
    el.style.width = `${rect[2] * zoom}px`;
    el.style.height = `${rect[3] * zoom}px`;
  };

  useEffect(() => {
    setActive(null);
    rectRef.current = null;
  }, [resetKey]);

  useEffect(() => {
    if (rectRef.current) applyRect(rectRef.current, webZoom);
  }, [webZoom, active]);

  useEffect(() => {
    const parseRect = (raw: unknown): [number, number, number, number] | null => {
      if (!Array.isArray(raw) || raw.length < 4) return null;
      return [
        Number(raw[0]) || 0,
        Number(raw[1]) || 0,
        Math.max(120, Number(raw[2]) || 560),
        Math.max(68, Number(raw[3]) || 315),
      ];
    };
    const message = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return;
      const yt = event.data?.sfeedYouTube;
      if (yt && typeof yt.id === 'string' && /^[\w-]{11}$/.test(yt.id)) {
        const rect = parseRect(yt.rect);
        if (!rect) return;
        rectRef.current = rect;
        setActive({ id: yt.id, start: Math.max(0, Math.floor(Number(yt.start) || 0)), rect });
        applyRect(rect, zoomRef.current);
        return;
      }
      const rect = parseRect(event.data?.sfeedYouTubeRect);
      if (rect) {
        rectRef.current = rect;
        applyRect(rect, zoomRef.current);
      }
    };
    window.addEventListener('message', message);
    return () => window.removeEventListener('message', message);
  }, [frame]);

  return { activeYouTube: active, ytOverlayRef: overlayRef, closeYouTube: () => { setActive(null); rectRef.current = null; } };
}
