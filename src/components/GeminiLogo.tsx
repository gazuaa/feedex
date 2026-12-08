import { useId } from 'react';

/** Gemini 공식 둥근 사각 앱 아이콘. */
export function GeminiLogo({ size = 16, className = '' }: { size?: number | string; className?: string }) {
  const id = useId().replace(/:/g, '');
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={`${id}-a`} x1="15" y1="49" x2="49" y2="15" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#34a853" />
          <stop offset=".35" stopColor="#4285f4" />
          <stop offset="1" stopColor="#4285f4" />
        </linearGradient>
        <radialGradient id={`${id}-b`} cx="21" cy="21" r="19" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#ea4335" />
          <stop offset=".5" stopColor="#fbbc04" stopOpacity=".85" />
          <stop offset="1" stopColor="#fbbc04" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="64" height="64" rx="16" fill="#ffffff" />
      <path d="M32 11c1.3 11.1 9.9 19.7 21 21-11.1 1.3-19.7 9.9-21 21-1.3-11.1-9.9-19.7-21-21 11.1-1.3 19.7-9.9 21-21z" fill={`url(#${id}-a)`} />
      <path d="M32 11c1.3 11.1 9.9 19.7 21 21-11.1 1.3-19.7 9.9-21 21-1.3-11.1-9.9-19.7-21-21 11.1-1.3 19.7-9.9 21-21z" fill={`url(#${id}-b)`} />
    </svg>
  );
}
