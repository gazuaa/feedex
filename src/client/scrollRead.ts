import { rebuildingScroll } from './mobileScrollRecovery';
import { useEffect, useRef, type RefObject } from 'react';

type ScrollReadOptions = { onRead: (ids: string[]) => void; canRead: () => boolean };

const suppressedUntil = new WeakMap<HTMLElement, number>();

/**
 * 앵커 보정·선택 이동·위치 복원 같은 코드에 의한 스크롤을
 * 사용자의 아래 스크롤로 오인해 읽음 처리하지 않도록 잠시 억제한다.
 */
export function suppressScrollRead(root: HTMLElement | null | undefined, ms = 400) {
  if (!root) return;
  const until = Date.now() + ms;
  suppressedUntil.set(root, Math.max(suppressedUntil.get(root) ?? 0, until));
}

export function bindScrollRead(root: HTMLElement, options: ScrollReadOptions) {
  if (typeof IntersectionObserver === 'undefined') return () => {};
  const doc = root.ownerDocument, view = doc.defaultView!;
  const observed = new Set<HTMLElement>(), seen = new Set<HTMLElement>(), pending = new Set<string>();
  let top = Math.max(0, root.scrollTop), intentUntil = 0, downward = false, movedDown = 0, frame = 0;
  let lastTouchY: number | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const isSuppressed = () => (suppressedUntil.get(root) ?? 0) > Date.now();
  const allowed = () => !isSuppressed() && !rebuildingScroll(root) && options.canRead() && doc.visibilityState !== 'hidden' && !root.closest('[inert], [aria-hidden="true"]') && !doc.querySelector('dialog[open], .feedex-mobile-settings[open], .feedex-desktop-settings[open]');
  const flush = () => {
    timer = undefined;
    if (!allowed()) { pending.clear(); return; }
    const ids = [...pending].slice(0, 50);
    ids.forEach((id) => pending.delete(id));
    if (ids.length) options.onRead(ids);
    if (pending.size) timer = setTimeout(flush, 250);
  };
  const inspect = () => {
    frame = 0;
    const shouldRead = downward && movedDown > 0 && allowed();
    downward = false;
    movedDown = 0;
    const bounds = root.getBoundingClientRect();
    for (const row of seen) {
      if (!row.isConnected) { seen.delete(row); continue; }
      const box = row.getBoundingClientRect();
      // 접히거나 숨겨져 높이가 0 이하인 행은 위로 지나간 것으로 치지 않는다.
      if (box.bottom <= box.top) { seen.delete(row); continue; }
      if (box.bottom <= bounds.top + 1) {
        if (shouldRead && row.dataset.articleRead !== 'true' && row.dataset.articleId) pending.add(row.dataset.articleId);
        seen.delete(row);
      } else if (box.top >= bounds.bottom) seen.delete(row);
    }
    if (pending.size && !timer) timer = setTimeout(flush, 250);
  };
  const schedule = () => { if (!frame) frame = view.requestAnimationFrame(inspect); };
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const row = entry.target as HTMLElement;
      if (entry.isIntersecting) seen.add(row);
      else if (seen.has(row)) schedule();
    }
  }, { root, threshold: 0 });
  const sync = () => {
    const rows = new Set(root.querySelectorAll<HTMLElement>('[data-article-id]'));
    for (const row of observed) if (!rows.has(row)) { observer.unobserve(row); observed.delete(row); seen.delete(row); }
    for (const row of rows) if (!observed.has(row)) { observed.add(row); observer.observe(row); }
  };
  const mutation = typeof MutationObserver !== 'undefined' ? new MutationObserver(sync) : null;
  mutation?.observe(root, { childList: true, subtree: true });
  sync();
  const intent = () => { if (allowed()) intentUntil = Date.now() + 1000; };
  const wheel = (event: Event) => {
    const dy = (event as WheelEvent).deltaY;
    if (typeof dy === 'number') {
      if (dy < 0) { intentUntil = 0; downward = false; movedDown = 0; return; }
      if (dy === 0) return;
    }
    intent();
  };
  const touchStart = (event: Event) => {
    const y = (event as TouchEvent).touches?.[0]?.clientY;
    lastTouchY = typeof y === 'number' ? y : null;
  };
  const touchMove = (event: Event) => {
    const y = (event as TouchEvent).touches?.[0]?.clientY;
    if (typeof y === 'number') {
      if (lastTouchY !== null) {
        if (y > lastTouchY + 2) { lastTouchY = y; intentUntil = 0; downward = false; movedDown = 0; return; }
        // 2px 안쪽의 작은 움직임은 기준점을 그대로 두고 쌓는다. 매번 기준을 옮기면 천천히 끌 때(120Hz 화면은 한 번에 1~2px) 영영 읽는 중으로 치지 않는다.
        if (y >= lastTouchY - 2) return;
      }
      lastTouchY = y;
    }
    intent();
  };
  const key = (event: KeyboardEvent) => { if (['ArrowDown', 'PageDown', 'End', ' '].includes(event.key) && !/INPUT|TEXTAREA|SELECT/.test((event.target as HTMLElement)?.tagName)) intent(); };
  const pointer = (event: PointerEvent) => { if (event.clientX >= root.getBoundingClientRect().right - 20) intent(); };
  const scroll = () => {
    const next = Math.max(0, root.scrollTop);
    if (isSuppressed()) {
      top = next;
      downward = false;
      movedDown = 0;
      intentUntil = 0;
      schedule();
      return;
    }
    const delta = next - top;
    if (delta < 0) {
      downward = false;
      movedDown = 0;
      intentUntil = 0;
    } else if (delta > 0 && Date.now() < intentUntil) {
      downward = true;
      movedDown += delta;
      // 관성 스크롤만 이어지도록 짧게 연장한다.
      intentUntil = Math.max(intentUntil, Date.now() + 350);
    }
    top = next;
    schedule();
  };
  root.addEventListener('wheel', wheel, { passive: true });
  root.addEventListener('touchstart', touchStart, { passive: true });
  root.addEventListener('touchmove', touchMove, { passive: true });
  root.addEventListener('keydown', key);
  root.addEventListener('pointerdown', pointer);
  root.addEventListener('scroll', scroll, { passive: true });
  return () => {
    observer.disconnect(); mutation?.disconnect(); view.cancelAnimationFrame(frame); clearTimeout(timer);
    root.removeEventListener('wheel', wheel); root.removeEventListener('touchstart', touchStart); root.removeEventListener('touchmove', touchMove); root.removeEventListener('keydown', key); root.removeEventListener('pointerdown', pointer); root.removeEventListener('scroll', scroll);
    pending.clear(); seen.clear();
  };
}

export function useScrollRead(ref: RefObject<HTMLElement | null>, enabled: boolean, resetKey: string, onRead: (ids: string[]) => void) {
  const latest = useRef({ enabled, onRead });
  latest.current = { enabled, onRead };
  useEffect(() => {
    if (!enabled || !ref.current) return;
    return bindScrollRead(ref.current, { canRead: () => latest.current.enabled, onRead: (ids) => latest.current.onRead(ids) });
  }, [ref, enabled, resetKey]);
}
