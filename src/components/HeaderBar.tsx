import React from 'react';
import {
  Search,
  CheckCheck,
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Menu,
  X,
} from 'lucide-react';
import type { LayoutMode, ThemePreference } from '../client/api';
import { useResolvedTheme } from '../client/theme';
import { InstallAppButton } from './PwaInstall';
import { ThemeSwitch } from './ThemeSwitch';
import { RefreshIcon } from './RefreshIcon';
import { DesktopReadingSettings, NativeUpdateButton, type DesktopSettingsProps } from './ReadingSettings';
import { t } from '../shared/i18n';

interface HeaderBarProps extends DesktopSettingsProps {
  sort: 'newest' | 'oldest';
  onToggleSort: () => void;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  onCommitSearch?: (q?: string) => void;
  layout: LayoutMode;
  onChangeLayout: (layout: LayoutMode) => void;
  theme: ThemePreference;
  onChangeTheme: (theme: ThemePreference) => void;
  onRefresh: () => void;
  refreshing: boolean;
  /** 백그라운드 동기화 중에는 아이콘이 돌지만 버튼은 계속 누를 수 있다. */
  syncing?: boolean;
  onMarkAllRead: () => void;
  onOpenMobileSidebar: () => void;
}

export const HeaderBar: React.FC<HeaderBarProps> = ({
  sort,
  onToggleSort,
  accountId,
  onManageArticleBlocks,
  searchQuery,
  onSearchChange,
  onCommitSearch,
  layout,
  onChangeLayout,
  theme,
  onChangeTheme,
  onRefresh,
  refreshing,
  syncing = false,
  onMarkAllRead,
  onOpenMobileSidebar,
  markReadOnScroll,
  onChangeMarkReadOnScroll,
  autoRefreshMinutes,
  onChangeAutoRefreshMinutes,
}) => {
  const isDark = useResolvedTheme(theme) === 'dark';

  return (
    <header
      className={`feedex-header shrink-0 z-30 border-b backdrop-blur-md py-3.5 transition-colors ${
        isDark
          ? 'bg-slate-950/85 border-slate-800/80 text-slate-100'
          : 'bg-white/90 border-slate-200 text-slate-900'
      }`}
    >
      <div className="feedex-header-sections">
        <div className="feedex-list-controls flex min-w-0 items-center gap-2 px-4">
        {/* 모바일 메뉴 */}
        <button
          type="button"
          aria-label={t('피드 채널 열기', 'Open feed channels')}
          onClick={onOpenMobileSidebar}
          className={`lg:hidden shrink-0 p-2 rounded-lg border cursor-pointer ${
            isDark
              ? 'border-slate-800 text-slate-300 hover:bg-slate-900'
              : 'border-slate-200 text-slate-700 hover:bg-slate-100'
          }`}
        >
          <Menu className="w-5 h-5" />
        </button>

        {/* 검색, 정렬, 읽음 처리 조절기는 목록 영역을 따라간다. */}
        <div className="flex flex-1 min-w-0 items-center gap-2">
          {/* 키워드 검색 입력창 */}
          <div className="relative flex-1 min-w-0">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
                onCommitSearch?.(searchQuery);
                // 검색을 마쳤으니 포커스를 빼서 커서를 숨기고 단축키로 바로 탐색할 수 있게 한다.
                e.currentTarget.blur();
              }}
              placeholder={t('키워드 검색 (제목, 요약, 피드, 작성자)...', 'Search title, summary, feed, author…')}
              className={`w-full pl-9 pr-7 py-1.5 rounded-xl text-xs border transition focus:outline-none focus:border-emerald-500 ${
                isDark
                  ? 'bg-slate-900 border-slate-800 text-slate-100 placeholder-slate-500'
                  : 'bg-slate-100 border-slate-200 text-slate-900 placeholder-slate-400'
              }`}
            />
            {searchQuery && (
              <button
                type="button"
                aria-label={t('검색어 지우기', 'Clear search')}
                onClick={() => { onSearchChange(''); onCommitSearch?.(''); }}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <button type="button" onClick={onToggleSort} aria-label={sort === 'oldest' ? t('정렬: 오래된순, 최신순으로 전환', 'Sort: oldest first, switch to newest first') : t('정렬: 최신순, 오래된순으로 전환', 'Sort: newest first, switch to oldest first')} title={sort === 'oldest' ? t('오래된순 (누르면 최신순)', 'Oldest first (click for newest first)') : t('최신순 (누르면 오래된순)', 'Newest first (click for oldest first)')} className="feedex-sort-button">{/* 막대 길이로 순서를 보인다: 아래로 짧아지면 최신순, 위로 짧아지면 오래된순. 오래된순은 초록색으로도 알린다. */}{sort === 'oldest' ? <ArrowUpNarrowWide size={16} aria-hidden="true" className="text-emerald-400" /> : <ArrowDownWideNarrow size={16} aria-hidden="true" />}</button>

          {/* 피드 새로고침. 목록을 다루는 단추라 정렬·모두 읽음 곁에 둔다. */}
          <button
            type="button"
            onClick={onRefresh}
            disabled={refreshing}
            title={t('피드 새로고침 (단축키: R)', 'Refresh feeds (shortcut: R)')}
            className={`shrink-0 p-2 rounded-xl border flex items-center transition cursor-pointer ${
              isDark
                ? 'bg-slate-900 border-slate-800 text-slate-300 hover:bg-slate-800'
                : 'bg-slate-100 border-slate-200 text-slate-700 hover:bg-slate-200'
            }`}
          >
            <RefreshIcon
              spinning={refreshing || syncing}
              className="w-4 h-4 data-[spinning]:text-emerald-400"
            />
          </button>

          {/* 모두 읽음 */}
          <button
            type="button"
            onClick={onMarkAllRead}
            title={t('현재 목록 모두 읽음 처리 (단축키: A, 선택한 글 위·아래만: Q·W)', 'Mark this list as read (shortcut: A; above/below the selected article: Q·W)')}
            aria-label={t('모두 읽음', 'Mark all as read')}
            className={`shrink-0 p-2 rounded-xl border flex items-center transition cursor-pointer ${
              isDark
                ? 'bg-slate-900 border-slate-800 text-slate-300 hover:bg-slate-800'
                : 'bg-slate-100 border-slate-200 text-slate-700 hover:bg-slate-200'
            }`}
          >
            <CheckCheck className="w-4 h-4 text-emerald-400" />
          </button>

        </div>
        </div>
          <div aria-hidden="true" className="feedex-header-divider" />
          <div className="feedex-global-controls flex shrink-0 items-center justify-end gap-2 px-4">
            <DesktopReadingSettings accountId={accountId} onManageArticleBlocks={onManageArticleBlocks} layout={layout} onChangeLayout={onChangeLayout} markReadOnScroll={markReadOnScroll} onChangeMarkReadOnScroll={onChangeMarkReadOnScroll} autoRefreshMinutes={autoRefreshMinutes} onChangeAutoRefreshMinutes={onChangeAutoRefreshMinutes} />
            <NativeUpdateButton />
            <InstallAppButton />
            <ThemeSwitch theme={theme} onChange={onChangeTheme} />
          </div>
      </div>
    </header>
  );
};
