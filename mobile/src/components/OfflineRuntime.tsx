import { useCallback, useEffect, useRef } from "react";
import { AppState } from "react-native";
import { readNavigatorOnline, subscribeConnectivity } from "../features/offline/connectivity";
import { buildOfflineScopeKey, useOfflineStore } from "../features/offline/offlineStore";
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
  const initializeForAccount = useOfflineStore((state) => state.initializeForAccount);
  const refreshLocalState = useOfflineStore((state) => state.refreshLocalState);
  const setOnline = useOfflineStore((state) => state.setOnline);
  const syncNow = useOfflineStore((state) => state.syncNow);
  const reset = useOfflineStore((state) => state.reset);

  const scopeRef = useRef(buildOfflineScopeKey(tenantId, userId));
  scopeRef.current = buildOfflineScopeKey(tenantId, userId);
  const lastAttemptedReadyKeyRef = useRef("");

  const runBackgroundSync = useCallback(async () => {
    const offlineState = useOfflineStore.getState();
    if (!offlineState.scope || !offlineState.isOnline) return;
    if (!offlineState.isPrepared && offlineState.pendingCount === 0) return;
    const result = await syncNow();
    if (result && (result.appliedCount > 0 || result.pulledCount > 0)) {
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
      if (state.isOnline && (state.isPrepared || state.pendingCount > 0)) {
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
        void runBackgroundSync();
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
      if (state.isOnline && (state.isPrepared || state.pendingCount > 0)) {
        void runBackgroundSync();
      }
    });

    const timer = setInterval(() => {
      const state = useOfflineStore.getState();
      if (state.scope && state.isOnline && (state.isPrepared || state.pendingCount > 0)) {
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
