import React, { useLayoutEffect, useRef, useState } from 'react';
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
    const links = shareLinks({ title, url: article.url });
    const phoneShare = isMobile && typeof navigator !== 'undefined' && typeof navigator.share === 'function'
      && typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches === true;
    // 공유 방법 목록. 순서와 숨김은 사용자가 '편집'에서 바꾸고 이 기기에 남는다(client/shareMenu.ts).
    // 휴대폰(터치 화면)만 시스템 공유를 둔다. 컴퓨터의 시스템 공유는 이메일 정도만 떠서 쓸모가 없다. 맥 앱은 메일 주소를 열지 않으므로 이메일을 뺀다.
    // 기사 공유 메뉴의 버튼이 소셜 위젯을 숨기는 링크 선택자에 걸리지 않게 X 등은 버튼으로 둔다.
    const entries = ([
      phoneShare && { id: 'device', label: t('다른 앱으로 공유', 'Share to another app'), icon: <Share2 size={16} aria-hidden="true" />,
        node: <button type="button" className={option} onClick={() => shareWithDevice(close)}>{icon(<Share2 size={18} aria-hidden="true" />)}{t('다른 앱으로 공유', 'Share to another app')}</button> },
      { id: 'copy-link', label: t('링크 복사', 'Copy link'), icon: <Link2 size={16} aria-hidden="true" />,
        node: <button type="button" className={option} onClick={() => { onCopyLink(); close(); }}>{icon(<Link2 size={18} aria-hidden="true" />)}{t('링크 복사', 'Copy link')}</button> },
      { id: 'slap', label: t('Slap에 공유', 'Share to Slap'), icon: slapLogo,
        node: <a className={option} href={links.slap} target="_blank" rel="noopener noreferrer" onClick={(event) => void shareToSlap(article, onNotice, close, event)}>{icon(slapLogo, true)}{t('Slap에 공유', 'Share to Slap')}</a> },
      { id: 'x', label: t('X에 공유', 'Share to X'), icon: xLogo,
        node: <button type="button" className={option} onClick={() => openShareLink(links.x, close)}>{icon(xLogo, true)}{t('X에 공유', 'Share to X')}</button> },
      { id: 'grok', label: t('Grok에 묻기', 'Ask Grok'), icon: grokLogo,
        node: <button type="button" className={option} onClick={() => askAI('grok', close)}>{icon(grokLogo, true)}{t('Grok에 묻기', 'Ask Grok')}</button> },
      { id: 'chatgpt', label: t('ChatGPT에 묻기', 'Ask ChatGPT'), icon: chatGptLogo,
        node: <button type="button" className={option} onClick={() => askAI('chatgpt', close)}>{icon(chatGptLogo, true)}{t('ChatGPT에 묻기', 'Ask ChatGPT')}</button> },
      { id: 'claude', label: t('Claude에 묻기', 'Ask Claude'), icon: claudeLogo,
        node: <button type="button" className={option} onClick={() => askAI('claude', close)}>{icon(claudeLogo, true)}{t('Claude에 묻기', 'Ask Claude')}</button> },
      { id: 'gemini', label: t('Gemini에 묻기', 'Ask Gemini'), icon: geminiLogo,
        node: <button type="button" className={option} onClick={() => askAI('gemini', close)}>{icon(geminiLogo, true)}{t('Gemini에 묻기', 'Ask Gemini')}</button> },
      { id: 'threads', label: t('Threads에 공유', 'Share to Threads'), icon: threadsLogo,
        node: <a className={option} href={links.threads} target="_blank" rel="noopener noreferrer" onClick={(event) => openShareLink(links.threads, close, event)}>{icon(threadsLogo, true)}{t('Threads에 공유', 'Share to Threads')}</a> },
      { id: 'telegram', label: t('텔레그램으로 공유', 'Share to Telegram'), icon: telegramLogo,
        node: <button type="button" className={option} onClick={() => shareToTelegram(links, close)}>{icon(telegramLogo, true)}{t('텔레그램으로 공유', 'Share to Telegram')}</button> },
      nativePlatform() !== 'mac' && { id: 'email', label: t('이메일로 공유', 'Share by email'), icon: <Mail size={16} aria-hidden="true" />,
        node: <a className={option} href={links.email} onClick={(event) => openShareLink(links.email, close, event)}>{icon(<Mail size={18} aria-hidden="true" />)}{t('이메일로 공유', 'Share by email')}</a> },
    ] as (false | (ShareMenuItem & { node: React.ReactNode }))[]).filter((entry): entry is ShareMenuItem & { node: React.ReactNode } => Boolean(entry));
    const ordered = orderShareItems(entries, shareMenu.order);
    if (shareEditing) return <ShareMenuEditor items={ordered} hidden={shareMenu.hidden}
      onChange={(order, hidden) => { const next = { order, hidden }; setShareMenu(next); saveShareMenu(next); }} onDone={() => setShareEditing(false)} />;
    return ordered.filter((entry) => !shareMenu.hidden.includes(entry.id)).map((entry) => <React.Fragment key={entry.id}>{entry.node}</React.Fragment>);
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
