import React, { useCallback, useEffect, useState } from 'react';
import { History } from 'lucide-react';
import { apiRequest } from '../client/api';
import { t } from '../shared/i18n';

interface Summary { total: number; done: number; active: number; failed: number; added: number; pausedUntil: number | null }

interface FeedlyHistoryStatusProps {
  isDark: boolean;
  /** 값이 바뀌면 바로 다시 읽는다. 가져오기가 끝났을 때 올린다. */
  refreshKey?: number;
}

/**
 * 새로 구독한 피드의 과거 글을 서버가 Feedly에서 채우는 진행 상황.
 * 서버가 5분마다 조금씩 받으므로 진행 중일 때만 30초마다 다시 읽는다. 대상이 없으면 아무것도 그리지 않는다.
 */
export const FeedlyHistoryStatus: React.FC<FeedlyHistoryStatusProps> = ({ isDark, refreshKey }) => {
  const [summary, setSummary] = useState<Summary | null>(null);

  const load = useCallback(async () => {
    try { setSummary(await apiRequest<Summary>('/api/feedly-history')); }
    catch { /* 부가 기능이다. 못 읽으면 표시만 숨긴다. */ }
  }, []);

  useEffect(() => { void load(); }, [load, refreshKey]);
  useEffect(() => {
    if (!summary?.active) return;
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 30_000);
    return () => window.clearInterval(timer);
  }, [load, summary?.active]);

  if (!summary || summary.total === 0) return null;
  const finished = summary.done + summary.failed;
  const added = summary.added.toLocaleString();
  const resumeAt = summary.pausedUntil ? new Date(summary.pausedUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : null;

  return (
    <div role="status" className={`p-4 rounded-2xl border space-y-2 text-xs ${isDark ? 'bg-slate-950/60 border-slate-800' : 'bg-slate-50 border-slate-200'}`}>
      <div className="flex justify-between gap-2 font-semibold">
        <span className="inline-flex items-center gap-1.5">
          <History className="w-3.5 h-3.5 text-emerald-400" />
          {summary.active ? t('Feedly에서 과거 글 채우는 중', 'Filling in older articles from Feedly') : t('Feedly 과거 글 채우기 완료', 'Older articles from Feedly are in')}
        </span>
        <span>{finished} / {summary.total}</span>
      </div>
      <progress aria-label={t('과거 글 채우기 진행률', 'Older article progress')} className="block w-full h-2 accent-emerald-500" max={summary.total} value={finished} />
      <p className="text-slate-400 leading-relaxed">
        {t(`피드 ${summary.total}개 중 ${finished}개 끝 · 과거 글 ${added}개 추가`, `${finished} of ${summary.total} feeds done · ${added} older articles added`)}
        {summary.failed > 0 && t(` · ${summary.failed}개는 받지 못함`, ` · ${summary.failed} could not be loaded`)}
      </p>
      {summary.active > 0 && (
        <p className="text-slate-400">
          {resumeAt
            ? t(`Feedly 요청 한도에 걸려 쉬고 있습니다. ${resumeAt}쯤 이어서 받습니다.`, `Feedly asked us to slow down. Resuming around ${resumeAt}.`)
            : t('서버가 천천히 받고 있어 피드가 많으면 몇 시간 걸릴 수 있습니다. 이 화면을 닫아도 계속됩니다.', 'The server fetches slowly, so many feeds can take a few hours. It continues after you close this screen.')}
        </p>
      )}
    </div>
  );
};
