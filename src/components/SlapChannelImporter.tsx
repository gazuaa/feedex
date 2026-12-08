import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, FolderOpen, Hash, Loader2, Lock, MessageCircle, RefreshCw } from 'lucide-react';
import { apiRequest, type FolderItem, type SubscriptionItem } from '../client/api';
import { slapChannelFeedUrl, type SlapChannelInfo, type SlapWorkspaceInfo } from '../shared/slapFeed';
import { SlapLogo } from './SlapLogo';
import { t } from '../shared/i18n';

interface Props {
  isDark: boolean;
  subscriptions: SubscriptionItem[];
  folders: FolderItem[];
  onBusyChange: (busy: boolean) => void;
  onSubscribed: () => Promise<void>;
  // 연결한 채널을 바로 열 때 쓴다. 없으면 여는 단추를 숨긴다.
  onOpenScope?: (scope: 'folder' | 'feed', id: string) => void;
  // 이미 연결한 채널의 구독을 지운다. 없으면 연결 해제 단추를 숨긴다.
  onUnsubscribe?: (subscriptionId: string) => Promise<void>;
}

type Report = {
  subscribed: number;
  existing: number;
  failed: Array<{ teamId: string; channelId: string; error: string }>;
  connected: string[];
};

const keyOf = (teamId: string, channelId: string) => `${teamId}:${channelId}`;

export function SlapChannelImporter({ isDark, subscriptions, folders, onBusyChange, onSubscribed, onOpenScope, onUnsubscribe }: Props) {
  const [workspaces, setWorkspaces] = useState<SlapWorkspaceInfo[]>([]);
  const [accountEmail, setAccountEmail] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [folderMode, setFolderMode] = useState<'workspace' | 'single'>('workspace');
  const [singleFolder, setSingleFolder] = useState('Slap');
  const [report, setReport] = useState<Report | null>(null);
  // 연결 해제는 한 번 더 눌러야 실행한다. 확인을 기다리는 채널 키를 둔다.
  const [confirmingKey, setConfirmingKey] = useState<string | null>(null);
  const [removingKey, setRemovingKey] = useState<string | null>(null);

  const subscriptionByUrl = new Map(subscriptions.map((sub) => [sub.xml_url.toLowerCase(), sub]));
  const subscriptionOf = (channel: SlapChannelInfo) =>
    subscriptionByUrl.get(slapChannelFeedUrl(channel.teamId, channel.id).toLowerCase()) ?? null;
  const isSubscribed = (channel: SlapChannelInfo) => subscriptionOf(channel) !== null;

  const loadChannels = async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await apiRequest<{ workspaces: SlapWorkspaceInfo[]; email?: string }>('/api/slap/channels');
      setWorkspaces(result.workspaces || []);
      setAccountEmail(result.email || null);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Slap 채널 목록을 불러오지 못했습니다.', 'Could not load Slap channels.'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadChannels();
  }, []);

  // 보관된 채널은 거의 쓰지 않으므로 워크스페이스 안에서 맨 아래로 보낸다.
  const sortedChannels = (channels: SlapChannelInfo[]) =>
    [...channels].sort((a, b) => Number(a.archived) - Number(b.archived));

  const normalizedQuery = query.trim().toLocaleLowerCase();
  const filteredWorkspaces = workspaces
    .map((ws) => ({
      ...ws,
      channels: sortedChannels(ws.channels.filter((ch) => {
        if (!normalizedQuery) return true;
        return [ws.name, ch.name, ch.topic].some((v) => v.toLocaleLowerCase().includes(normalizedQuery));
      })),
    }))
    .filter((ws) => ws.channels.length > 0);

  const channelByKey = new Map(workspaces.flatMap((ws) => ws.channels.map((ch) => [keyOf(ch.teamId, ch.id), ch] as const)));
  const channelLabel = (teamId: string, channelId: string) => {
    const ch = channelByKey.get(keyOf(teamId, channelId));
    if (!ch) return channelId;
    return ch.kind === 'dm' ? `${ch.teamName} · DM ${ch.name}` : `${ch.teamName} · #${ch.name}`;
  };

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
      const res = await apiRequest<Omit<Report, 'connected'>>('/api/slap/subscribe', {
        method: 'POST',
        body: JSON.stringify({
          channels: selectedChannels.map((ch) => ({ teamId: ch.teamId, channelId: ch.id })),
          folderMode,
          folderName: folderMode === 'single' ? singleFolder.trim() : undefined,
        }),
      });
      const failedSet = new Set(res.failed.map((f) => keyOf(f.teamId, f.channelId)));
      const connected = selectedChannels
        .map((ch) => keyOf(ch.teamId, ch.id))
        .filter((key) => !failedSet.has(key));
      setReport({ ...res, connected });
      setSelected((prev) => {
        const next = new Set(prev);
        for (const key of connected) next.delete(key);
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

  const unsubscribeChannel = async (ch: SlapChannelInfo) => {
    const sub = subscriptionOf(ch);
    if (!sub || !onUnsubscribe || busy) return;
    const key = keyOf(ch.teamId, ch.id);
    setRemovingKey(key);
    setBusy(true);
    onBusyChange(true);
    setError(null);
    try {
      await onUnsubscribe(sub.id);
      setConfirmingKey(null);
      setReport((prev) => (prev ? { ...prev, connected: prev.connected.filter((k) => k !== key) } : prev));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('연결을 해제하지 못했습니다.', 'Could not disconnect this channel.'));
    } finally {
      setRemovingKey(null);
      setBusy(false);
      onBusyChange(false);
    }
  };

  // 방금 연결한 채널이 들어간 폴더. 폴더 없이 들어간 채널은 채널 하나만 열 수 있다.
  const connectedSubs = (report?.connected ?? [])
    .map((key) => channelByKey.get(key))
    .map((ch) => (ch ? subscriptionOf(ch) : null))
    .filter((sub): sub is SubscriptionItem => sub !== null);
  const connectedFolders = [...new Set(connectedSubs.map((sub) => sub.folder_id).filter((id): id is string => Boolean(id)))]
    .map((id) => folders.find((folder) => folder.id === id))
    .filter((folder): folder is FolderItem => Boolean(folder))
    .slice(0, 3);
  const unfiledSubs = connectedSubs.filter((sub) => !sub.folder_id);

  const surface = isDark ? 'bg-slate-950/50 border-slate-800' : 'bg-slate-50 border-slate-200';
  const input = `w-full rounded-xl border p-3 text-sm ${isDark ? 'bg-slate-950 border-slate-700 text-white' : 'bg-white border-slate-300 text-slate-900'}`;
  const kindIcon = (kind: string) => {
    if (kind === 'dm') return <MessageCircle className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />;
    if (kind === 'private') return <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />;
    return <Hash className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />;
  };
  const openButton = 'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-semibold cursor-pointer max-w-full';

  const reportBox = report && (() => {
    const hasFailure = report.failed.length > 0;
    const tone = hasFailure
      ? `bg-amber-500/10 border-amber-500/40 ${isDark ? 'text-amber-300' : 'text-amber-700'}`
      : `bg-emerald-500/10 border-emerald-500/40 ${isDark ? 'text-emerald-300' : 'text-emerald-700'}`;
    const summary = [
      report.subscribed > 0 ? t(`채널 ${report.subscribed}개를 연결했습니다`, `Connected ${report.subscribed} channel${report.subscribed === 1 ? '' : 's'}`) : null,
      report.existing > 0 ? t(`${report.existing}개는 이미 구독 중`, `${report.existing} already subscribed`) : null,
      hasFailure ? t(`${report.failed.length}개 실패`, `${report.failed.length} failed`) : null,
    ].filter(Boolean).join(' · ');
    return (
      <div role="status" className={`rounded-xl border p-3 text-xs space-y-2 ${tone}`}>
        <p className="flex items-center gap-1.5 font-semibold">
          {hasFailure ? <AlertTriangle className="w-4 h-4 shrink-0" /> : <CheckCircle2 className="w-4 h-4 shrink-0" />}
          <span>{summary || t('연결할 채널이 없었습니다', 'Nothing was connected')}</span>
        </p>
        {hasFailure && (
          <ul className="space-y-0.5 pl-5 list-disc">
            {report.failed.map((f) => (
              <li key={keyOf(f.teamId, f.channelId)}><strong className="font-semibold">{channelLabel(f.teamId, f.channelId)}</strong>: {f.error}</li>
            ))}
          </ul>
        )}
        {onOpenScope && (connectedFolders.length > 0 || unfiledSubs.length === 1) && (
          <div className="flex flex-wrap gap-2">
            {connectedFolders.map((folder) => (
              <button key={folder.id} type="button" disabled={busy} onClick={() => onOpenScope('folder', folder.id)} className={`${openButton} border-current/40 hover:bg-white/10`}>
                <FolderOpen className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{t(`${folder.name} 폴더 열기`, `Open ${folder.name}`)}</span>
              </button>
            ))}
            {connectedFolders.length === 0 && unfiledSubs.length === 1 && (
              <button type="button" disabled={busy} onClick={() => onOpenScope('feed', unfiledSubs[0].feed_id)} className={`${openButton} border-current/40 hover:bg-white/10`}>
                <Hash className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{t('채널 열기', 'Open channel')}</span>
              </button>
            )}
          </div>
        )}
      </div>
    );
  })();

  return (
    <section aria-label={t('Slap 채널 연결', 'Connect Slap channels')} className="space-y-4">
      <div className={`rounded-2xl border p-4 flex items-start justify-between gap-3 ${surface}`}>
        <div className="space-y-1.5">
          <h3 className="flex items-center gap-2 font-bold text-sm">
            <SlapLogo className="w-4 h-4 shrink-0" />
            <span>{t('Slap 워크스페이스·채널 연결', 'Connect Slap workspaces & channels')}</span>
          </h3>
          <p className="text-xs text-slate-400 leading-relaxed">
            {t('같은 계정으로 참여 중인 Slap 워크스페이스의 채널을 골라 feedex 피드처럼 받아 보세요.', 'Choose channels from Slap workspaces you belong to with this account and read them like feeds in feedex.')}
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
        <div className={`rounded-2xl border p-6 text-center text-sm text-slate-400 space-y-1.5 ${surface}`}>
          <p>{t('참여 중인 Slap 워크스페이스를 찾지 못했습니다.', 'No Slap workspaces were found for this account.')}</p>
          {accountEmail && (
            <p className="text-xs">
              {t('Slap에서 이 이메일로 가입해 워크스페이스에 참여했는지 확인해 주세요:', 'Check that you joined a Slap workspace with this email:')}{' '}
              <strong className={`font-semibold ${isDark ? 'text-slate-200' : 'text-slate-700'}`}>{accountEmail}</strong>
            </p>
          )}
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

          <div className="space-y-3">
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
                        {wsAllPicked ? t('워크스페이스 선택 해제', 'Deselect workspace') : t('워크스페이스 모두 선택', 'Select all in workspace')}
                      </button>
                    )}
                  </div>
                  <ul className={`divide-y ${isDark ? 'divide-slate-800/80' : 'divide-slate-200'}`}>
                    {ws.channels.map((ch) => {
                      const key = keyOf(ch.teamId, ch.id);
                      const already = isSubscribed(ch);
                      const checked = already || selected.has(key);
                      const confirming = confirmingKey === key;
                      const removing = removingKey === key;
                      return (
                        <li key={ch.id} className={`flex items-center gap-2 pr-3.5 ${ch.archived && !already ? 'opacity-55' : ''}`}>
                          <label className={`min-w-0 flex-1 flex items-center gap-3 pl-3.5 py-2.5 text-sm ${already ? '' : 'cursor-pointer hover:bg-emerald-500/5'}`}>
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={busy || already}
                              onChange={() => toggleChannel(ch)}
                              className="accent-emerald-500 shrink-0"
                            />
                            {kindIcon(ch.kind)}
                            <span className="min-w-0 flex-1">
                              <span className="flex items-center gap-2 min-w-0">
                                <strong className={`truncate font-semibold ${already ? 'text-slate-400' : ''}`}>{ch.kind === 'dm' ? `DM · ${ch.name}` : ch.name}</strong>
                                {ch.archived && (
                                  <span className="shrink-0 text-[10px] px-1.5 py-0.5 rounded bg-slate-500/20 text-slate-400">
                                    {t('보관됨', 'Archived')}
                                  </span>
                                )}
                                {already && (
                                  <span className="shrink-0 text-[11px] text-emerald-500 font-medium">
                                    {t('구독 중', 'Subscribed')}
                                  </span>
                                )}
                              </span>
                              {ch.topic && <span className="block text-xs text-slate-400 truncate">{ch.topic}</span>}
                            </span>
                            {!already && (
                              <span className="text-xs text-slate-500 shrink-0 tabular-nums">
                                {t(`메시지 ${ch.messageCount.toLocaleString()}개`, `${ch.messageCount.toLocaleString()} messages`)}
                              </span>
                            )}
                          </label>
                          {already && onUnsubscribe && (
                            confirming ? (
                              <span className="shrink-0 flex items-center gap-1.5 text-xs">
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void unsubscribeChannel(ch)}
                                  className="inline-flex items-center gap-1 rounded-lg bg-rose-500 hover:bg-rose-400 px-2.5 py-1.5 font-semibold text-white cursor-pointer disabled:opacity-50"
                                >
                                  {removing && <Loader2 className="w-3 h-3 animate-spin" />}
                                  <span>{t('해제', 'Disconnect')}</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => setConfirmingKey(null)}
                                  className="rounded-lg px-2 py-1.5 font-medium text-slate-400 hover:text-slate-200 cursor-pointer"
                                >
                                  {t('취소', 'Cancel')}
                                </button>
                              </span>
                            ) : (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => setConfirmingKey(key)}
                                aria-label={t(`${ch.name} 연결 해제`, `Disconnect ${ch.name}`)}
                                className={`shrink-0 rounded-lg border px-2.5 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-40 ${isDark ? 'border-slate-700 text-slate-300 hover:border-rose-500/60 hover:text-rose-300' : 'border-slate-300 text-slate-600 hover:border-rose-400 hover:text-rose-600'}`}
                              >
                                {t('연결 해제', 'Disconnect')}
                              </button>
                            )
                          )}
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

          {/* 목록이 길어도 결과와 연결 단추가 늘 보이도록 창 아래에 붙인다. 본문 안쪽 여백만큼 아래로 내려 창 바닥에 딱 붙인다. */}
          <div
            className={`feedex-slap-connect-bar sticky -bottom-4 sm:-bottom-6 z-10 -mx-4 sm:-mx-6 -mb-4 sm:-mb-6 px-4 sm:px-6 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] sm:pb-5 border-t space-y-2.5 ${
              isDark ? 'bg-slate-900/95 border-slate-800' : 'bg-white/95 border-slate-200'
            } backdrop-blur`}
          >
            {reportBox}
            <button
              type="button"
              disabled={busy || selectedChannels.length === 0}
              onClick={() => void subscribeSelected()}
              className="w-full rounded-xl bg-emerald-500 hover:bg-emerald-400 px-4 py-3 text-slate-950 text-sm font-bold cursor-pointer disabled:opacity-40 inline-flex items-center justify-center gap-2"
            >
              {busy && !removingKey && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>
                {selectedChannels.length === 0
                  ? t('연결할 채널을 고르세요', 'Choose channels to connect')
                  : t(`선택한 ${selectedChannels.length}개 채널 연결`, `Connect ${selectedChannels.length} selected channels`)}
              </span>
            </button>
          </div>
        </>
      )}
    </section>
  );
}
