import type { SyncCollection } from "./contracts";
import { isNetworkError, readNavigatorOnline } from "./connectivity";
import { getOfflineDatabase } from "./database";
import { useOfflineStore } from "./offlineStore";
import { isSilentOfflinePlatform } from "./platform";

export type ActiveOfflineContext = {
  accountKey: string;
  tenantId: string;
  userId: string;
  isPrepared: boolean;
};

export function getActiveOfflineContext(): ActiveOfflineContext | null {
  try {
    const state = useOfflineStore.getState();
    if (!state.scope || !state.accountKey) return null;
    return {
      accountKey: state.accountKey,
      tenantId: state.scope.tenantId,
      userId: state.scope.userId,
      isPrepared: state.isPrepared,
    };
  } catch {
    return null;
  }
}

export async function canReadCollectionOffline(
  accountKey: string,
  collection: SyncCollection,
  allowEmpty = false,
): Promise<boolean> {
  const db = getOfflineDatabase();
  const meta = await db.getMeta(accountKey);
  if (meta?.lastSyncAt) return true;
  if (allowEmpty) return true;
  const rows = await db.listRecords(accountKey, collection);
  return rows.length > 0;
}

function hasPendingCollectionSync(collection: SyncCollection): boolean {
  try {
    const state = useOfflineStore.getState();
    if (!state.isSyncing || state.pendingCount === 0) return false;
    return state.pendingOperations.some(
      (op) =>
        op.status !== "invalid" &&
        (op.resourceType === collection ||
          (op.touchedKeys ?? []).some((key) => key.startsWith(`${collection}::`))),
    );
  } catch {
    return false;
  }
}

export async function withOfflineRead<T>(options: {
  collection: SyncCollection;
  allowEmptyCache?: boolean;
  offlineEmptyMessage?: string;
  runOnline: () => Promise<T>;
  runOffline: (ctx: ActiveOfflineContext) => Promise<T>;
}): Promise<T> {
  const ctx = getActiveOfflineContext();
  const online = readNavigatorOnline();

  if (!online || (ctx && hasPendingCollectionSync(options.collection))) {
    if (ctx && (await canReadCollectionOffline(ctx.accountKey, options.collection, options.allowEmptyCache))) {
      return options.runOffline(ctx);
    }
    if (!online) {
      throw new Error(
        options.offlineEmptyMessage ??
          (isSilentOfflinePlatform()
            ? "Sem conexão no momento. Conecte-se à internet para sincronizar os dados automaticamente."
            : "Você está offline. Prepare o modo offline quando estiver conectado."),
      );
    }
  }

  try {
    return await options.runOnline();
  } catch (error) {
    if (ctx && isNetworkError(error)) {
      if (await canReadCollectionOffline(ctx.accountKey, options.collection, options.allowEmptyCache)) {
        return options.runOffline(ctx);
      }
    }
    throw error;
  }
}

export async function withOfflineWrite<T>(options: {
  runOnline: () => Promise<T>;
  runOffline: (ctx: ActiveOfflineContext) => Promise<T>;
  onOnlineSuccess?: (ctx: ActiveOfflineContext) => void;
}): Promise<T> {
  const ctx = getActiveOfflineContext();
  const online = readNavigatorOnline();

  if (!online && ctx) {
    const result = await options.runOffline(ctx);
    await useOfflineStore.getState().refreshLocalState();
    return result;
  }

  try {
    const result = await options.runOnline();
    if (ctx) {
      if (options.onOnlineSuccess) {
        options.onOnlineSuccess(ctx);
      } else if (ctx.isPrepared || isSilentOfflinePlatform()) {
        void useOfflineStore.getState().syncNow();
      }
    }
    return result;
  } catch (error) {
    if (ctx && isNetworkError(error)) {
      const result = await options.runOffline(ctx);
      await useOfflineStore.getState().refreshLocalState();
      return result;
    }
    throw error;
  }
}
