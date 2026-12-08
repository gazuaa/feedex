/** ChatGPT(OpenAI) 시그니처 그린 둥근 사각 앱 아이콘. */
export function ChatGptLogo({ size = 16, className = '' }: { size?: number | string; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" className={className}>
      <rect width="64" height="64" rx="16" fill="#10a37f" />
      <g fill="none" stroke="#ffffff" strokeWidth="3.3" strokeLinecap="round" strokeLinejoin="round">
        {[0, 60, 120, 180, 240, 300].map((angle) => (
          <path
            key={angle}
            d="M27.38 29.33V16.52a7.4 7.4 0 1 1 11.1 6.41L32 26.67"
            transform={`rotate(${angle} 32 32)`}
          />
        ))}
      </g>
    </svg>
  );
}
