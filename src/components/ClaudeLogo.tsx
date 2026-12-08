/** Claude 공식 테라코타 오렌지 둥근 사각 앱 아이콘. */
export function ClaudeLogo({ size = 16, className = '' }: { size?: number | string; className?: string }) {
  const rays = [[0, 19], [30, 15.6], [60, 18], [90, 14.4], [120, 18.6], [150, 15.2], [180, 17.6], [210, 14.8], [240, 19], [270, 16], [300, 17.2], [330, 14]];
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" className={className}>
      <rect width="64" height="64" rx="16" fill="#d97757" />
      <g fill="none" stroke="#ffffff" strokeWidth="4" strokeLinecap="round">
        {rays.map(([angle, length]) => (
          <line key={angle} x1="32" y1="32" x2="32" y2={32 - length} transform={`rotate(${angle} 32 32)`} />
        ))}
      </g>
    </svg>
  );
}
