import React from 'react';

const SLAP_AVATAR_COLORS = ['bg-emerald-600', 'bg-sky-600', 'bg-violet-600', 'bg-amber-600', 'bg-rose-600', 'bg-teal-600', 'bg-indigo-600', 'bg-fuchsia-600'];

/** Slap 메시지를 보낸 사람의 머리글자 동그라미. 같은 이름은 늘 같은 색이다. */
export function SlapAvatar({ name, className = '' }: { name: string | null; className?: string }) {
  const label = (name || 'Slap').trim();
  let hash = 0;
  for (const char of label) hash = (hash * 31 + char.codePointAt(0)!) >>> 0;
  return (
    <div aria-hidden="true" className={`feedex-slap-avatar shrink-0 rounded-full flex items-center justify-center font-bold text-white ${SLAP_AVATAR_COLORS[hash % SLAP_AVATAR_COLORS.length]} ${className}`}>
      {Array.from(label)[0]?.toUpperCase()}
    </div>
  );
}
