/** Grok 공식 검정 둥근 사각 앱 아이콘. */
export function GrokLogo({ size = 16, className = '' }: { size?: number | string; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" className={className}>
      <rect width="64" height="64" rx="16" fill="#0f1419" />
      <g transform="translate(10.5 10.5) scale(1.79)" fill="#ffffff">
        <path d="M14.9 4.3A8.4 8.4 0 0 0 5.2 17.8l1.7-1.7A6 6 0 0 1 13.6 6.6z" />
        <path d="M19.6 8.6l-1.9 1.9a6 6 0 0 1-7.6 7.2L8.3 19.5a8.4 8.4 0 0 0 11.3-10.9z" />
        <path d="M2.6 21.4 21.4 2.6 22.6 3.8 3.8 22.6z" />
      </g>
    </svg>
  );
}
