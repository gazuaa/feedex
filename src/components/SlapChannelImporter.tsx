import React, { useEffect, useState } from 'react';
import { Hash, Loader2, Lock, MessageCircle, RefreshCw } from 'lucide-react';
import { apiRequest, type SubscriptionItem } from '../client/api';
import { slapChannelFeedUrl, type SlapChannelInfo, type SlapWorkspaceInfo } from '../shared/slapFeed';
import { SlapLogo } from './SlapLogo';
import { t } from '../shared/i18n';

interface Props {
  isDark: boolean;
  subscriptions: SubscriptionItem[];
  onBusyChange: (busy: boolean) => void;
  onSubscribed: () => Promise<void>;
}

const keyOf = (teamId: string, channelId: string) => `${teamId}:${channelId}`;

export function SlapChannelImporter({ isDark, subscriptions, onBusyChange, onSubscribed }: Props) {
  const [workspaces, setWorkspaces] = useState<SlapWorkspaceInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [folderMode, setFolderMode] = useState<'workspace' | 'single'>('workspace');
  const [singleFolder, setSingleFolder] = useState('Slap');
  const [report, setReport] = useState<{
    subscribed: number;
    existing: number;
    failed: Array<{ teamId: string; channelId: string; error: string }>;
  } | null>(null);

  const subscribedUrls = new Set(subscriptions.map((sub) => sub.xml_url.toLowerCase()));
  const isSubscribed = (channel: SlapChannelInfo) =>
    subscribedUrls.has(slapChannelFeedUrl(channel.teamId, channel.id).toLowerCase());

  const loadChannels = async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await apiRequest<{ workspaces: SlapWorkspaceInfo[] }>('/api/slap/channels');
      setWorkspaces(result.workspaces || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Slap 채널 목록을 불러오지 못했습니다.', 'Could not load Slap channels.'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadChannels();
  }, []);

  const normalizedQuery = query.trim().toLocaleLowerCase();
  const filteredWorkspaces = workspaces
    .map((ws) => ({
      ...ws,
      channels: ws.channels.filter((ch) => {
        if (!normalizedQuery) return true;
        return [ws.name, ch.name, ch.topic].some((v) => v.toLocaleLowerCase().includes(normalizedQuery));
      }),
    }))
    .filter((ws) => ws.channels.length > 0);

  const allEligible = workspaces.flatMap((ws) => ws.channels.filter((ch) => !isSubscribed(ch)));
  const selectedChannels = allEligible.filter((ch) => selected.has(keyOf(ch.teamId, ch.id)));
  const toggleChannel = (ch: SlapChannelInfo) => {
    const key = keyOf(ch.teamId, ch.id);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };
  const toggleWorkspace = (ws: SlapWorkspaceInfo) => {
    const eligible = ws.channels.filter((ch) => !isSubscribed(ch));
    const allPicked = eligible.length > 0 && eligible.every((ch) => selected.has(keyOf(ch.teamId, ch.id)));
    setSelected((prev) => {
      const next = new Set(prev);
      for (const ch of eligible) {
        const key = keyOf(ch.teamId, ch.id);
        if (allPicked) next.delete(key);
        else next.add(key);
      }
      return next;
    });
  };

  const subscribeSelected = async () => {
    if (busy || !selectedChannels.length) return;
    setBusy(true);
    onBusyChange(true);
    setError(null);
    setReport(null);
    try {
      const res = await apiRequest<{
        subscribed: number;
        existing: number;
        failed: Array<{ teamId: string; channelId: string; error: string }>;
      }>('/api/slap/subscribe', {
        method: 'POST',
        body: JSON.stringify({
          channels: selectedChannels.map((ch) => ({ teamId: ch.teamId, channelId: ch.id })),
          folderMode,
          folderName: folderMode === 'single' ? singleFolder.trim() : undefined,
        }),
      });
      setReport(res);
      setSelected((prev) => {
        const next = new Set(prev);
        const failedSet = new Set(res.failed.map((f) => keyOf(f.teamId, f.channelId)));
        for (const ch of selectedChannels) {
          const key = keyOf(ch.teamId, ch.id);
          if (!failedSet.has(key)) next.delete(key);
        }
        return next;
      });
      await onSubscribed();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Slap 채널을 연결하지 못했습니다.', 'Could not connect Slap channels.'));
    } finally {
      setBusy(false);
      onBusyChange(false);
    }
  };

  const surface = isDark ? 'bg-slate-950/50 border-slate-800' : 'bg-slate-50 border-slate-200';
  const input = `w-full rounded-xl border p-3 text-sm ${isDark ? 'bg-slate-950 border-slate-700 text-white' : 'bg-white border-slate-300 text-slate-900'}`;
  const kindIcon = (kind: string) => {
    if (kind === 'dm') return <MessageCircle className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />;
    if (kind === 'private') return <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />;
    return <Hash className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />;
  };

  return (
    <section aria-label={t('Slap 채널 연결', 'Connect Slap channels')} className="space-y-4">
      <div className={`rounded-2xl border p-4 flex items-start justify-between gap-3 ${surface}`}>
        <div className="space-y-1.5">
          <h3 className="flex items-center gap-2 font-bold text-sm">
            <SlapLogo className="w-4 h-4 shrink-0" />
            <span>{t('Slap 워크스페이스·채널 연결', 'Connect Slap workspaces & channels')}</span>
          </h3>
          <p className="text-xs text-slate-400 leading-relaxed">
            {t('같은 계정으로 참여 중인 Slap 워크스페이스의 채널을 골라 FeedEx 피드처럼 받아 보세요.', 'Choose channels from Slap workspaces you belong to with this account and read them like feeds in FeedEx.')}
          </p>
        </div>
        <button
          type="button"
          disabled={loading || busy}
          onClick={() => void loadChannels()}
          aria-label={t('Slap 채널 새로고침', 'Refresh Slap channels')}
          className={`shrink-0 p-2 rounded-xl border cursor-pointer disabled:opacity-40 ${isDark ? 'border-slate-700 hover:bg-slate-800' : 'border-slate-200 hover:bg-white'}`}
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {error && <p role="alert" className="text-xs text-rose-500">{error}</p>}

      {loading ? (
        <div role="status" className="py-10 flex items-center justify-center gap-2 text-sm text-slate-400">
          <Loader2 className="w-5 h-5 animate-spin" />
          <span>{t('Slap 채널 목록을 불러오는 중입니다…', 'Loading your Slap channels…')}</span>
        </div>
      ) : workspaces.length === 0 ? (
        <div className={`rounded-2xl border p-6 text-center text-sm text-slate-400 ${surface}`}>
          {t('현재 계정으로 접근할 수 있는 Slap 워크스페이스가 없습니다.', 'No Slap workspaces were found for this account.')}
        </div>
      ) : (
        <>
          <input
            aria-label={t('Slap 채널 검색', 'Search Slap channels')}
            placeholder={t('워크스페이스, 채널 이름 또는 주제 검색', 'Search workspace, channel name, or topic')}
            value={query}
            disabled={busy}
            onChange={(event) => setQuery(event.target.value)}
            className={input}
          />

          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>{t(`${selectedChannels.length}개 채널 선택됨`, `${selectedChannels.length} channels selected`)}</span>
            {allEligible.length > 0 && (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  setSelected(
                    selectedChannels.length === allEligible.length
                      ? new Set()
                      : new Set(allEligible.map((ch) => keyOf(ch.teamId, ch.id))),
                  )
                }
                className="text-emerald-500 hover:text-emerald-400 font-medium cursor-pointer"
              >
                {selectedChannels.length === allEligible.length ? t('전체 선택 해제', 'Deselect all') : t('전체 선택', 'Select all')}
              </button>
            )}
          </div>

          <div className="space-y-3 max-h-80 overflow-y-auto pr-1">
            {filteredWorkspaces.map((ws) => {
              const eligible = ws.channels.filter((ch) => !isSubscribed(ch));
              const wsAllPicked = eligible.length > 0 && eligible.every((ch) => selected.has(keyOf(ch.teamId, ch.id)));
              return (
                <div key={ws.id} className={`rounded-2xl border overflow-hidden ${isDark ? 'border-slate-800' : 'border-slate-200'}`}>
                  <div className={`px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs font-bold border-b ${isDark ? 'bg-slate-950/70 border-slate-800 text-slate-200' : 'bg-slate-100/80 border-slate-200 text-slate-800'}`}>
                    <span className="truncate">{ws.name}</span>
                    {eligible.length > 0 && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => toggleWorkspace(ws)}
                        className="text-emerald-500 hover:text-emerald-400 font-semibold shrink-0 cursor-pointer"
                      >
                        {wsAllPicked ? t('폴더 선택 해제', 'Deselect workspace') : t('이 프로젝트 모두 선택', 'Select all in workspace')}
                      </button>
                    )}
                  </div>
                  <ul className={`divide-y ${isDark ? 'divide-slate-800/80' : 'divide-slate-200'}`}>
                    {ws.channels.map((ch) => {
                      const already = isSubscribed(ch);
                      const checked = already || selected.has(keyOf(ch.teamId, ch.id));
                      return (
                        <li key={ch.id}>
                          <label className={`flex items-center gap-3 px-3.5 py-2.5 text-sm ${already ? 'opacity-60' : 'cursor-pointer hover:bg-emerald-500/5'}`}>
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={busy || already}
                              onChange={() => toggleChannel(ch)}
                              className="accent-emerald-500 shrink-0"
                            />
                            {kindIcon(ch.kind)}
                            <span className="min-w-0 flex-1">
                              <span className="flex items-center gap-2">
                                <strong className="truncate font-semibold">{ch.kind === 'dm' ? `DM · ${ch.name}` : ch.name}</strong>
                                {ch.archived && (
                                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-500/20 text-slate-400">
                                    {t('보관됨', 'Archived')}
                                  </span>
                                )}
                                {already && (
                                  <span className="text-[11px] text-emerald-500 font-medium">
                                    {t('구독 중', 'Subscribed')}
                                  </span>
                                )}
                              </span>
                              {ch.topic && <span className="block text-xs text-slate-400 truncate">{ch.topic}</span>}
                            </span>
                            <span className="text-xs text-slate-500 shrink-0 tabular-nums">
                              {t(`${ch.messageCount.toLocaleString()}개`, `${ch.messageCount.toLocaleString()} msgs`)}
                            </span>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })}
            {filteredWorkspaces.length === 0 && (
              <p className="py-8 text-center text-sm text-slate-400">
                {t('검색어와 일치하는 채널이 없습니다.', 'No channels match your search.')}
              </p>
            )}
          </div>

          <div className={`rounded-2xl border p-3.5 space-y-2.5 text-xs ${surface}`}>
            <span className="block font-semibold">{t('폴더 정리 방식', 'Folder organization')}</span>
            <div className="flex flex-wrap gap-3">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="radio"
                  name="slap-folder-mode"
                  checked={folderMode === 'workspace'}
                  disabled={busy}
                  onChange={() => setFolderMode('workspace')}
                  className="accent-emerald-500"
                />
                <span>{t('워크스페이스별 폴더로 정리', 'One folder per workspace')}</span>
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="radio"
                  name="slap-folder-mode"
                  checked={folderMode === 'single'}
                  disabled={busy}
                  onChange={() => setFolderMode('single')}
                  className="accent-emerald-500"
                />
                <span>{t('하나의 폴더에 모으기', 'Single folder')}</span>
              </label>
            </div>
            {folderMode === 'single' && (
              <input
                aria-label={t('저장할 폴더 이름', 'Folder name')}
                value={singleFolder}
                maxLength={100}
                disabled={busy}
                onChange={(event) => setSingleFolder(event.target.value)}
                placeholder={t('비우면 미분류로 추가', 'Leave blank for unfiled')}
                className={input}
              />
            )}
          </div>

          <button
            type="button"
            disabled={busy || selectedChannels.length === 0}
            onClick={() => void subscribeSelected()}
            className="w-full rounded-xl bg-emerald-500 hover:bg-emerald-400 px-4 py-3 text-slate-950 text-sm font-bold cursor-pointer disabled:opacity-40 inline-flex items-center justify-center gap-2"
          >
            {busy && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>{t(`선택한 ${selectedChannels.length}개 채널 연결`, `Connect ${selectedChannels.length} selected channels`)}</span>
          </button>

          {report && (
            <div role="status" className="text-xs text-emerald-400 space-y-1">
              <p>{t(`연결 ${report.subscribed}개 · 기존 ${report.existing}개 · 실패 ${report.failed.length}개`, `${report.subscribed} connected · ${report.existing} already subscribed · ${report.failed.length} failed`)}</p>
              {report.failed.length > 0 && (
                <ul className="text-rose-400 space-y-0.5">
                  {report.failed.map((f) => (
                    <li key={keyOf(f.teamId, f.channelId)}>{f.channelId}: {f.error}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
