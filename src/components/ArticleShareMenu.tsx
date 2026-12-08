import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link2, Mail, Pencil, Share2, X } from 'lucide-react';
import type { ArticleItem } from '../client/api';
import { openShareLink, shareToSlap, shareToTelegram } from '../client/articleShare';
import { nativeBridge, nativePlatform } from '../client/nativeApp';
import { opensOriginalSeparately } from '../client/originalWindow';
import { askLink, openAsk, shareLinks, type AskService } from '../client/share';
import { orderShareItems, readShareMenu, saveShareMenu } from '../client/shareMenu';
import { t } from '../shared/i18n';
import { ChatGptLogo } from './ChatGptLogo';
import { ClaudeLogo } from './ClaudeLogo';
import { GeminiLogo } from './GeminiLogo';
import { GrokLogo } from './GrokLogo';
import { ShareMenuEditor, type ShareMenuItem } from './ShareMenuEditor';
import { TelegramLogo, ThreadsLogo, XBrandLogo } from './ShareBrandLogos';
import { SlapLogo } from './SlapLogo';

/** 공유 창에서 보이는 순서대로 1~9, 10번째는 0 단축키를 매긴다. */
export const shareShortcutForIndex = (index: number): string | null =>
  index >= 0 && index < 9 ? String(index + 1) : index === 9 ? '0' : null;

interface ArticleShareMenuProps {
  article: ArticleItem;
  isDark: boolean;
  isMobile: boolean;
  popover?: boolean;
  onClose: () => void;
  onCopyLink: () => void;
  onNotice: (text: string) => void;
}

export function ArticleShareMenu({ article, isDark, isMobile, popover = false, onClose, onCopyLink, onNotice }: ArticleShareMenuProps) {
  const title = article.title.replace(/^(?:RT by|R to) @[a-z\d_]{1,15}:\s*/i, '');
  const [shareMenu, setShareMenu] = useState(readShareMenu);
  const [shareEditing, setShareEditing] = useState(false);
  const shareDialogRef = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = shareDialogRef.current;
    if (!dialog) return;
    dialog.showModal();
    // 첫 버튼 대신 창 자체에 초점을 둔다.
    dialog.focus();
    return () => { dialog.close(); };
  }, [popover]);

  /**
   * 휴대폰의 시스템 공유(카카오톡 등). 누른 그 순간에 바로 열어야 하므로 메뉴를 닫기 전에 부른다.
   * 열지 못하면(지원하지 않거나 막힌 경우) 아무 일도 없던 것처럼 끝내지 않고 링크를 복사해 둔다.
   */
  const shareWithDevice = (close: () => void) => {
    let shared: Promise<void>;
    try { shared = navigator.share({ title, url: article.url }); }
    catch (error) { shared = Promise.reject(error); }
    close();
    void shared.catch((error) => {
      if (error instanceof Error && error.name === 'AbortError') return;
      onCopyLink();
    });
  };
  /**
   * Grok에 묻기. 질문을 채운 grok.com 웹을 연다. 휴대폰에서 grok.com을 바로 열면 Grok 앱으로 넘어가며 질문이 빠지므로
   * 피드엑스의 중간 페이지(/grok.html)를 열고, 그 페이지가 스크립트로 grok.com에 넘긴다(앱으로 가로채이지 않는다).
   */
  // AI에 묻기. 컴퓨터와 맥·윈도우 앱은 질문을 채운 주소를 열고, 휴대폰은 앱으로 넘기는 방식을 쓴다(client/share.ts의 openAsk).
  const askAI = (service: AskService, close: () => void) => {
    const phone = isMobile && window.matchMedia?.('(pointer: coarse)').matches === true;
    if (!phone || nativeBridge()) { openShareLink(askLink(service, article.url, false), close); return; }
    openAsk(service, article.url, true, opensOriginalSeparately());
    close();
  };
  const visibleIdsRef = useRef<string[]>([]);
  const actionLinks = shareLinks({ title, url: article.url });
  const shortcutActions = useRef<Record<string, () => void>>({});
  shortcutActions.current = {
    'copy-link': () => { onCopyLink(); onClose(); },
    slap: () => { void shareToSlap(article, onNotice, onClose, { preventDefault() {} }); },
    x: () => openShareLink(actionLinks.x, onClose),
    grok: () => askAI('grok', onClose),
    chatgpt: () => askAI('chatgpt', onClose),
    claude: () => askAI('claude', onClose),
    gemini: () => askAI('gemini', onClose),
    threads: () => openShareLink(actionLinks.threads, onClose),
    telegram: () => shareToTelegram(actionLinks, onClose),
    email: () => openShareLink(actionLinks.email, onClose),
  };
  useEffect(() => {
    if (shareEditing) return;
    // 공유 창이 열려 있는 동안 현재 보이는 순서대로 숫자 키(1~9, 0)를 받아 바로 실행한다.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return;
      const digit = /^(?:Digit|Numpad)([0-9])$/.exec(event.code)?.[1] ?? (/^[0-9]$/.test(event.key) ? event.key : '');
      const index = digit === '0' ? 9 : digit ? Number(digit) - 1 : -1;
      const id = index >= 0 ? visibleIdsRef.current[index] : undefined;
      const action = id ? shortcutActions.current[id] : undefined;
      if (!action) return;
      event.preventDefault();
      event.stopPropagation();
      action();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [shareEditing]);
  /**
   * 공유 방법: 링크 복사 → Slap과 공유 사이트 → 이메일. 휴대폰(터치 화면)에서는 시스템 공유를 맨 위에 둔다.
   * 컴퓨터의 시스템 공유는 이메일 정도만 떠서 쓸모가 없으므로 데스크톱과 데스크톱 앱에서는 보이지 않는다.
   * 맥 앱은 메일 주소(mailto)를 열지 않으므로 이메일 공유를 뺀다.
   */
  const shareOptions = (close: () => void) => {
    const option = 'flex w-full items-center gap-2 whitespace-nowrap rounded-lg px-3 py-2 text-left hover:bg-emerald-500/10';
    // 브랜드 앱 아이콘은 원 안에 가두지 않고 둥근 사각 타일 전체를 채운다.
    const icon = (glyph: React.ReactNode, brand = false) => (
      <span className="feedex-share-action-icon" data-brand={brand || undefined} aria-hidden="true">{glyph}</span>
    );
    const slapLogo = <SlapLogo size={16} className="shrink-0" />;
    const xLogo = <XBrandLogo size={16} className="shrink-0" />;
    const grokLogo = <GrokLogo size={16} className="shrink-0" />;
    const chatGptLogo = <ChatGptLogo size={16} className="shrink-0" />;
    const claudeLogo = <ClaudeLogo size={16} className="shrink-0" />;
    const geminiLogo = <GeminiLogo size={16} className="shrink-0" />;
    const threadsLogo = <ThreadsLogo size={16} className="shrink-0" />;
    const telegramLogo = <TelegramLogo size={16} className="shrink-0" />;
    const links = actionLinks;
    const phoneShare = isMobile && typeof navigator !== 'undefined' && typeof navigator.share === 'function'
      && typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches === true;
    const visibleOrder = orderShareItems(
      [phoneShare && 'device', 'copy-link', 'slap', 'x', 'grok', 'chatgpt', 'claude', 'gemini', 'threads', 'telegram', nativePlatform() !== 'mac' && 'email']
        .filter((id): id is string => Boolean(id))
        .map((id) => ({ id })),
      shareMenu.order,
    ).filter((item) => !shareMenu.hidden.includes(item.id));
    const shortcutById = new Map(visibleOrder.map((item, index) => [item.id, shareShortcutForIndex(index)]));
    const keyBadge = (id: string) => {
      const key = shortcutById.get(id);
      return !popover && key ? <kbd className="feedex-share-key" aria-hidden="true">{key}</kbd> : null;
    };
    const shortcutAttr = (id: string) => shortcutById.get(id) ?? undefined;
    // 공유 방법 목록. 순서와 숨김은 사용자가 '편집'에서 바꾸고 이 기기에 남는다(client/shareMenu.ts).
    // 휴대폰(터치 화면)만 시스템 공유를 둔다. 컴퓨터의 시스템 공유는 이메일 정도만 떠서 쓸모가 없다. 맥 앱은 메일 주소를 열지 않으므로 이메일을 뺀다.
    // 기사 공유 메뉴의 버튼이 소셜 위젯을 숨기는 링크 선택자에 걸리지 않게 X 등은 버튼으로 둔다.
    const entries = ([
      phoneShare && { id: 'device', label: t('다른 앱으로 공유', 'Share to another app'), icon: <Share2 size={16} aria-hidden="true" />,
        node: <button type="button" className={option} onClick={() => shareWithDevice(close)}>{icon(<Share2 size={18} aria-hidden="true" />)}{t('다른 앱으로 공유', 'Share to another app')}</button> },
      { id: 'copy-link', label: t('링크 복사', 'Copy link'), icon: <Link2 size={16} aria-hidden="true" />,
        node: <button type="button" className={option} aria-keyshortcuts={shortcutAttr('copy-link')} onClick={() => { onCopyLink(); close(); }}>{icon(<Link2 size={18} aria-hidden="true" />)}<span>{t('링크 복사', 'Copy link')}</span>{keyBadge('copy-link')}</button> },
      { id: 'slap', label: t('Slap에 공유', 'Share to Slap'), icon: slapLogo,
        node: <a className={option} href={links.slap} target="_blank" rel="noopener noreferrer" aria-keyshortcuts={shortcutAttr('slap')} onClick={(event) => void shareToSlap(article, onNotice, close, event)}>{icon(slapLogo, true)}<span>{t('Slap에 공유', 'Share to Slap')}</span>{keyBadge('slap')}</a> },
      { id: 'x', label: t('X에 공유', 'Share to X'), icon: xLogo,
        node: <button type="button" className={option} aria-keyshortcuts={shortcutAttr('x')} onClick={() => openShareLink(links.x, close)}>{icon(xLogo, true)}<span>{t('X에 공유', 'Share to X')}</span>{keyBadge('x')}</button> },
      { id: 'grok', label: t('Grok에 묻기', 'Ask Grok'), icon: grokLogo,
        node: <button type="button" className={option} aria-keyshortcuts={shortcutAttr('grok')} onClick={() => askAI('grok', close)}>{icon(grokLogo, true)}<span>{t('Grok에 묻기', 'Ask Grok')}</span>{keyBadge('grok')}</button> },
      { id: 'chatgpt', label: t('ChatGPT에 묻기', 'Ask ChatGPT'), icon: chatGptLogo,
        node: <button type="button" className={option} aria-keyshortcuts={shortcutAttr('chatgpt')} onClick={() => askAI('chatgpt', close)}>{icon(chatGptLogo, true)}<span>{t('ChatGPT에 묻기', 'Ask ChatGPT')}</span>{keyBadge('chatgpt')}</button> },
      { id: 'claude', label: t('Claude에 묻기', 'Ask Claude'), icon: claudeLogo,
        node: <button type="button" className={option} aria-keyshortcuts={shortcutAttr('claude')} onClick={() => askAI('claude', close)}>{icon(claudeLogo, true)}<span>{t('Claude에 묻기', 'Ask Claude')}</span>{keyBadge('claude')}</button> },
      { id: 'gemini', label: t('Gemini에 묻기', 'Ask Gemini'), icon: geminiLogo,
        node: <button type="button" className={option} aria-keyshortcuts={shortcutAttr('gemini')} onClick={() => askAI('gemini', close)}>{icon(geminiLogo, true)}<span>{t('Gemini에 묻기', 'Ask Gemini')}</span>{keyBadge('gemini')}</button> },
      { id: 'threads', label: t('Threads에 공유', 'Share to Threads'), icon: threadsLogo,
        node: <a className={option} href={links.threads} target="_blank" rel="noopener noreferrer" aria-keyshortcuts={shortcutAttr('threads')} onClick={(event) => openShareLink(links.threads, close, event)}>{icon(threadsLogo, true)}<span>{t('Threads에 공유', 'Share to Threads')}</span>{keyBadge('threads')}</a> },
      { id: 'telegram', label: t('텔레그램으로 공유', 'Share to Telegram'), icon: telegramLogo,
        node: <button type="button" className={option} aria-keyshortcuts={shortcutAttr('telegram')} onClick={() => shareToTelegram(links, close)}>{icon(telegramLogo, true)}<span>{t('텔레그램으로 공유', 'Share to Telegram')}</span>{keyBadge('telegram')}</button> },
      nativePlatform() !== 'mac' && { id: 'email', label: t('이메일로 공유', 'Share by email'), icon: <Mail size={16} aria-hidden="true" />,
        node: <a className={option} href={links.email} aria-keyshortcuts={shortcutAttr('email')} onClick={(event) => openShareLink(links.email, close, event)}>{icon(<Mail size={18} aria-hidden="true" />)}<span>{t('이메일로 공유', 'Share by email')}</span>{keyBadge('email')}</a> },
    ] as (false | (ShareMenuItem & { node: React.ReactNode }))[]).filter((entry): entry is ShareMenuItem & { node: React.ReactNode } => Boolean(entry));
    const ordered = orderShareItems(entries, shareMenu.order);
    const visible = ordered.filter((entry) => !shareMenu.hidden.includes(entry.id));
    visibleIdsRef.current = visible.map((entry) => entry.id);
    if (shareEditing) return <ShareMenuEditor items={ordered} hidden={shareMenu.hidden}
      onChange={(order, hidden) => { const next = { order, hidden }; setShareMenu(next); saveShareMenu(next); }} onDone={() => setShareEditing(false)} />;
    return visible.map((entry) => <React.Fragment key={entry.id}>{entry.node}</React.Fragment>);
  };

  return popover ? (
    <div className="feedex-mobile-share-wrap">
      {/* 편집 아이콘은 메뉴 상자 바깥 위에 작게 띄워 항목 줄과 섞이지 않게 한다. */}
      {!shareEditing && <button type="button" className="feedex-mobile-share-edit" aria-label={t('공유 메뉴 편집', 'Edit share menu')} title={t('공유 메뉴 편집', 'Edit share menu')} onClick={() => setShareEditing(true)}><Pencil size={14} aria-hidden="true" /></button>}
      <div role="group" className="feedex-mobile-reader-menu feedex-mobile-assist-menu feedex-mobile-share-menu" aria-label={t('공유 방법', 'Share options')}>
        {shareOptions(onClose)}
      </div>
    </div>
  ) : (
    <dialog ref={shareDialogRef} tabIndex={-1} aria-label={t('공유 방법', 'Share options')} onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
      className={`feedex-desktop-share-menu fixed inset-0 m-auto max-h-[calc(100dvh-24px)] w-[calc(100%-24px)] max-w-md overflow-y-auto rounded-2xl border text-sm shadow-2xl backdrop:bg-black/45 ${isDark ? 'border-slate-700 bg-slate-900 text-slate-100' : 'border-slate-200 bg-white text-slate-900'}`}>
      <div className="p-5">
        <div className="mb-3 flex items-center gap-1">
          <h2 className="mr-auto text-base font-semibold">{shareEditing ? t('공유 메뉴 편집', 'Edit share menu') : t('글 공유', 'Share article')}</h2>
          {/* 편집은 메뉴 항목과 섞이지 않게 제목 줄에 작은 아이콘으로 둔다. */}
          {!shareEditing && <button type="button" aria-label={t('공유 메뉴 편집', 'Edit share menu')} title={t('공유 메뉴 편집', 'Edit share menu')} className="feedex-share-head-icon" onClick={() => setShareEditing(true)}><Pencil size={15} aria-hidden="true" /></button>}
          <button type="button" aria-label={t('공유 닫기', 'Close share')} className="feedex-share-head-icon" onClick={onClose}><X size={17} /></button>
        </div>
        {/* 무엇을 공유하는지 보이게 글 제목과 사이트를 먼저 보여 준다. */}
        {!shareEditing && <div className="feedex-share-preview">
          {article.thumbnail_url && <img src={article.thumbnail_url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={(event) => { event.currentTarget.style.display = 'none'; }} />}
          <div>
            <strong>{title}</strong>
            <small>{(() => { try { return new URL(article.url).hostname.replace(/^www\./, ''); } catch { return article.feed_title; } })()}</small>
          </div>
        </div>}
        <div className={shareEditing ? 'grid gap-1' : 'feedex-share-tiles'}>{shareOptions(onClose)}</div>
      </div>
    </dialog>
  );
}
