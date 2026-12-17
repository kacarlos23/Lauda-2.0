import { useCallback, useEffect, useRef } from "react";
import { AppState } from "react-native";
import { readNavigatorOnline, subscribeConnectivity } from "../features/offline/connectivity";
import { buildOfflineScopeKey, useOfflineStore } from "../features/offline/offlineStore";
import { isSilentOfflinePlatform } from "../features/offline/platform";
import { subscribeSyncBroadcast } from "../features/offline/syncCoordinator";
import { useAuthStore } from "../store/authStore";

function refreshLoadedStoresAfterSync(): void {
  try {
    const { useMusicStore } = require("../store/musicStore") as typeof import("../store/musicStore");
    const musicState = useMusicStore.getState();
    if (musicState.lastFetchedAt !== null || musicState.songs.length > 0) {
      void musicState.loadSongs(musicState.currentSearch, musicState.currentPage, {
        refresh: true,
        filters: musicState.currentFilters,
        includeTagCounts: true,
      });
    }
    if (musicState.currentSong?.id) {
      void musicState.loadSong(musicState.currentSong.id);
    }
  } catch {
    // Store refresh is best-effort.
  }

  try {
    const { useScheduleStore } = require("../store/scheduleStore") as typeof import("../store/scheduleStore");
    const schedState = useScheduleStore.getState();
    if (schedState.lastFetchedAt !== null || schedState.allSchedules.length > 0) {
      void schedState.loadSchedules({ refresh: true });
    }
    if (schedState.schedules.length > 0) {
      void schedState.loadMySchedules({ refresh: true });
    }
  } catch {
    // Store refresh is best-effort.
  }

  try {
    const { useNotificationStore } = require("../store/notificationStore") as typeof import("../store/notificationStore");
    void useNotificationStore.getState().load();
  } catch {
    // Store refresh is best-effort.
  }
}

export function OfflineRuntime() {
  const userId = useAuthStore((state) => state.user?.id);
  const tenantId = useAuthStore((state) => state.user?.tenantId);
  const accessToken = useAuthStore((state) => state.accessToken);
  const isOnline = useOfflineStore((state) => state.isOnline);
  const isPreparing = useOfflineStore((state) => state.isPreparing);
  const isSyncing = useOfflineStore((state) => state.isSyncing);
  const sessionLocked = useOfflineStore((state) => state.sessionLocked);
  const readyPendingKey = useOfflineStore((state) => {
    const pendingIds = new Set(state.pendingOperations.map((op) => op.operationId));
    return state.pendingOperations
      .filter(
        (op) =>
          op.status === "pending" &&
          op.dependsOn.every((depId) => !pendingIds.has(depId)),
      )
      .map((op) => op.operationId)
      .sort()
      .join(",");
  });
  const nextRetryAtMs = useOfflineStore((state) => {
    const pendingIds = new Set(state.pendingOperations.map((op) => op.operationId));
    let earliest: number | null = null;
    for (const op of state.pendingOperations) {
      if (
        op.status !== "retry" ||
        !op.nextRetryAt ||
        !op.dependsOn.every((depId) => !pendingIds.has(depId))
      ) {
        continue;
      }
      const ts = new Date(op.nextRetryAt).getTime();
      if (Number.isFinite(ts) && (earliest === null || ts < earliest)) {
        earliest = ts;
      }
    }
    return earliest;
  });
  const initializeForAccount = useOfflineStore((state) => state.initializeForAccount);
  const refreshLocalState = useOfflineStore((state) => state.refreshLocalState);
  const setOnline = useOfflineStore((state) => state.setOnline);
  const syncNow = useOfflineStore((state) => state.syncNow);
  const reset = useOfflineStore((state) => state.reset);

  const scopeRef = useRef(buildOfflineScopeKey(tenantId, userId));
  scopeRef.current = buildOfflineScopeKey(tenantId, userId);
  const lastAttemptedReadyKeyRef = useRef("");

  const runBackgroundSync = useCallback(async (options?: { forceRetry?: boolean }) => {
    const offlineState = useOfflineStore.getState();
    if (
      !offlineState.scope ||
      !offlineState.isOnline ||
      offlineState.sessionLocked ||
      offlineState.isPreparing ||
      offlineState.isSyncing
    ) {
      return;
    }
    const silentNative = isSilentOfflinePlatform();
    if (!silentNative && !offlineState.isPrepared && offlineState.pendingCount === 0) return;

    const wasPreparedBefore = offlineState.isPrepared;
    const syncOptions =
      silentNative || options?.forceRetry
        ? {
            ...(silentNative && offlineState.status === "expired" ? { forceBootstrap: true } : {}),
            ...(options?.forceRetry ? { forceRetry: true } : {}),
          }
        : undefined;
    const result = await (syncOptions && Object.keys(syncOptions).length > 0 ? syncNow(syncOptions) : syncNow());
    const shouldRefreshStores =
      Boolean(result) &&
      (result!.appliedCount > 0 || (result!.pulledCount > 0 && (!silentNative || wasPreparedBefore)));
    if (shouldRefreshStores) {
      refreshLoadedStoresAfterSync();
    }
  }, [syncNow]);

  useEffect(() => {
    const scope = buildOfflineScopeKey(tenantId, userId);
    if (!scope || !accessToken) {
      reset();
      return;
    }

    let cancelled = false;
    void initializeForAccount(scope).then(() => {
      if (cancelled) return;
      const state = useOfflineStore.getState();
      if (
        state.isOnline &&
        !state.sessionLocked &&
        (isSilentOfflinePlatform() || state.isPrepared || state.pendingCount > 0)
      ) {
        void runBackgroundSync();
      }
    });

    return () => {
      cancelled = true;
    };
  }, [accessToken, initializeForAccount, reset, runBackgroundSync, tenantId, userId]);

  useEffect(() => {
    if (!readyPendingKey || !isOnline) {
      lastAttemptedReadyKeyRef.current = "";
      return;
    }
    if (!scopeRef.current || isPreparing || isSyncing || sessionLocked) {
      return;
    }
    if (lastAttemptedReadyKeyRef.current === readyPendingKey) {
      return;
    }
    lastAttemptedReadyKeyRef.current = readyPendingKey;
    void runBackgroundSync();
  }, [isOnline, isPreparing, isSyncing, readyPendingKey, runBackgroundSync, sessionLocked]);

  useEffect(() => {
    if (
      !isSilentOfflinePlatform() ||
      nextRetryAtMs === null ||
      !isOnline ||
      isPreparing ||
      isSyncing ||
      sessionLocked ||
      !scopeRef.current
    ) {
      return;
    }
    const delayMs = Math.max(2_000, nextRetryAtMs - Date.now());
    const retryTimer = setTimeout(() => {
      void runBackgroundSync();
    }, delayMs);
    return () => clearTimeout(retryTimer);
  }, [isOnline, isPreparing, isSyncing, nextRetryAtMs, runBackgroundSync, sessionLocked]);

  useEffect(() => {
    setOnline(readNavigatorOnline());

    const unsubscribeConnectivity = subscribeConnectivity((online) => {
      setOnline(online);
      if (online && scopeRef.current) {
        lastAttemptedReadyKeyRef.current = "";
        try {
          const { useAuthStore: authStore } = require("../store/authStore") as typeof import("../store/authStore");
          void authStore.getState().refreshCurrentUser();
          const { useNotificationStore } = require("../store/notificationStore") as typeof import("../store/notificationStore");
          void useNotificationStore.getState().connect();
        } catch {
          // Ignore optional reconnection errors.
        }
        void runBackgroundSync({ forceRetry: true });
      }
    });

    const unsubscribeBroadcast = subscribeSyncBroadcast((message) => {
      if (message.accountKey === useOfflineStore.getState().accountKey) {
        void refreshLocalState();
      }
    });

    const appStateSubscription = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active" || !scopeRef.current) return;
      const state = useOfflineStore.getState();
      const silentNative = isSilentOfflinePlatform();
      if (state.isOnline && !state.sessionLocked && (silentNative || state.isPrepared || state.pendingCount > 0)) {
        void runBackgroundSync(silentNative ? { forceRetry: true } : undefined);
      }
    });

    const timer = setInterval(() => {
      const state = useOfflineStore.getState();
      const silentNative = isSilentOfflinePlatform();
      if (silentNative && AppState.currentState && AppState.currentState !== "active") {
        return;
      }
      if (
        state.scope &&
        state.isOnline &&
        !state.sessionLocked &&
        (silentNative || state.isPrepared || state.pendingCount > 0)
      ) {
        void runBackgroundSync();
      }
    }, 60_000);

    return () => {
      unsubscribeConnectivity();
      unsubscribeBroadcast();
      appStateSubscription.remove();
      clearInterval(timer);
    };
  }, [refreshLocalState, runBackgroundSync, setOnline]);

  return null;
}
