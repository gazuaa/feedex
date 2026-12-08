import React from 'react';

/** Slap 아이콘. 사이드바·보관함·피드 추가의 Slap 구역에 쓴다. */
export function SlapLogo({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" aria-hidden="true" className={className}>
      <rect width="64" height="64" rx="18" fill="#552d67" />
      <path d="M21 14h28L29 29h17L17 51l11-19H15z" fill="#e5fd83" />
    </svg>
  );
}
