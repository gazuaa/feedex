import React from 'react';

interface BrandLogoProps {
  size?: number | string;
  className?: string;
}

/** X 공식 검정 둥근 사각 앱 아이콘. */
export function XBrandLogo({ size = 16, className = '' }: BrandLogoProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" className={className}>
      <rect width="64" height="64" rx="16" fill="#0f1419" />
      <g transform="translate(13 13) scale(1.58)" fill="#ffffff">
        <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
      </g>
    </svg>
  );
}

/** Threads 공식 검정 둥근 사각 앱 아이콘. */
export function ThreadsLogo({ size = 16, className = '' }: BrandLogoProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" className={className}>
      <rect width="64" height="64" rx="16" fill="#101010" />
      <path
        d="M41.5 20.5C38.6 16.5 34.1 14.5 29.2 14.5C19.6 14.5 13.6 22 13.6 32C13.6 42.4 20.5 49.5 32.1 49.5C37.6 49.5 41.6 48 44.6 46.2C48.4 43.9 49.2 39.2 46 36.4C42.5 33.4 33.5 30.8 28 32C23.5 33 23.8 39.6 28.4 41C32.8 42.3 37.6 40.4 37.6 35.6L37.6 29.2C37.6 22.1 30.2 21.3 25.8 24.4"
        fill="none"
        stroke="#ffffff"
        strokeWidth="4.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Telegram 공식 하늘색 둥근 사각 앱 아이콘. */
export function TelegramLogo({ size = 16, className = '' }: BrandLogoProps) {
  const id = React.useId().replace(/:/g, '');
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={`${id}-tg`} x1="32" y1="0" x2="32" y2="64" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#37aee2" />
          <stop offset="1" stopColor="#1e96c8" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="16" fill={`url(#${id}-tg)`} />
      <g transform="translate(0 -1.2)">
        <path
          d="M49.4 17.6 13.2 31.5c-1.8.7-1.8 2-.2 2.5l9.1 2.9 21.1-13.2c.9-.6 1.7-.3 1 .4L27.1 39.4l-.6 8.8 5.9-5.7 9.4 6.9c1.6.9 2.8.4 3.2-1.6l6-28c.5-2.1-.7-2.9-1.6-2.2z"
          fill="#ffffff"
        />
        <path
          d="M22.1 36.9 26.5 48.2 27.1 39.4 44.2 24.1c.7-.7-.1-1-1-.4L22.1 36.9z"
          fill="#b8dff4"
        />
      </g>
    </svg>
  );
}
