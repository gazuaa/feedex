import { useEffect, useState } from 'react';
import { getStoredToken } from './api';

export interface SyncStatus { online: boolean; failed: boolean }
/** 실패를 띄우기 전에 기다리는 시간. 첫 재시도(2초)와 그 응답을 기다릴 만큼 둔다. */
const FAILURE_GRACE_MS = 8_000;
const online = () => typeof navigator === 'undefined' || navigator.onLine !== false;

export function useSyncStatus(account: string): SyncStatus {
  const token = getStoredToken();
  const [state, setState] = useState(() => ({ account, online: online(), failed: false }));
  useEffect(() => {
    setState({ account, online: online(), failed: false });
    const connectivity = () => setState(previous => ({ ...previous, online: online(), failed: online() ? false : previous.failed }));
    // 실패는 바로 띄우지 않고 잠시 기다린다. 앱이 곧 다시 보낸 동기화가 그 사이 성공하면 띄우지 않는다(App의 SYNC_RETRY_DELAYS).
    let pending: ReturnType<typeof setTimeout> | undefined;
    const result = (event: Event) => {
      const value = (event as CustomEvent).detail;
      // 다른 계정이나 이미 끝난 로그인 세션의 응답은 현재 표시를 바꾸지 않는다.
      if (!account || value?.token !== token || token !== getStoredToken() || typeof value.ok !== 'boolean' || !Number.isFinite(value.at)) return;
      if (value.ok) { clearTimeout(pending); pending = undefined; setState({ account, online: online(), failed: false }); return; }
      pending ??= setTimeout(() => { pending = undefined; setState({ account, online: online(), failed: true }); }, FAILURE_GRACE_MS);
    };
    window.addEventListener('online', connectivity); window.addEventListener('offline', connectivity); window.addEventListener('feedex-sync-status', result);
    return () => { clearTimeout(pending); window.removeEventListener('online', connectivity); window.removeEventListener('offline', connectivity); window.removeEventListener('feedex-sync-status', result); };
  }, [account, token]);
  return state.account === account ? state : { online: online(), failed: false };
}
