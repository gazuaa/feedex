import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ExternalLink } from 'lucide-react';
import { nativeBridge, useNativeArticle } from '../client/nativeApp';
import { t } from '../shared/i18n';

export interface XProfileTarget { articleId: string; url: string }

/**
 * X는 화면 폭이 넓어야 데스크톱 배치(이름이 붙은 왼쪽 메뉴, 가운데 글, 오른쪽 검색·추천 칸)로 그린다. 글 자리는 그보다 좁아
 * 좁은 화면 배치가 되므로, 이 폭으로 배치하고 자리에 맞게 줄인다. 너무 작아지지 않게 아래 한도를 둔다.
 */
export const X_DESKTOP_WIDTH = 1280;
export const xDesktopZoom = (width: number) => width > 0 ? Math.max(0.55, Math.min(1, Math.round(width / X_DESKTOP_WIDTH * 100) / 100)) : 1;

/**
 * X 글 화면에서 누른 프로필을 데스크톱 앱 안에서 보여 준다. 이 자리에 앱이 원문 화면을 겹쳐 x.com 프로필을 띄우므로
 * 앱에 로그인해 둔 X 계정 그대로 보인다. 데스크톱 배치로 그리고(xDesktopZoom), 돌아가기를 누르면 보던 글로 돌아간다.
 */
export function XProfilePanel({ target, onBack, isDark }: { target: XProfileTarget; onBack: () => void; isDark: boolean }) {
  const slot = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    const element = slot.current;
    if (!element) return;
    const measure = () => setZoom(xDesktopZoom(element.getBoundingClientRect().width));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useNativeArticle(slot, target.url, zoom);
  const handle = target.url.split('/')[3] || 'X';
  return <section aria-label={t(`@${handle} X 프로필`, `@${handle} on X`)} className={`feedex-article-reader fixed inset-0 z-50 lg:relative lg:inset-auto lg:z-auto flex h-full min-h-0 min-w-0 w-full flex-col ${isDark ? 'bg-slate-950 text-slate-100' : 'bg-white text-slate-900'}`}>
    <header className={`feedex-linked-post-header flex items-center gap-2 border-b px-3 py-3 ${isDark ? 'bg-slate-950 border-slate-800' : 'bg-white border-slate-200'}`}>
      <button type="button" className="inline-flex min-h-11 items-center gap-1 rounded-xl px-2" onClick={onBack}><ChevronLeft size={21} /><span>{t('원래 글', 'Back')}</span></button>
      <span className="min-w-0 flex-1 truncate text-sm text-slate-500">@{handle}</span>
      <button type="button" aria-label={t('브라우저에서 열기', 'Open in browser')} title={t('브라우저에서 열기', 'Open in browser')} className="p-3"
        onClick={() => nativeBridge()?.postMessage({ type: 'openExternal', url: target.url })}><ExternalLink size={19} /></button>
    </header>
    <div ref={slot} data-native-article className="relative flex-1 min-h-0 bg-white" />
  </section>;
}
