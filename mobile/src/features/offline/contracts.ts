import type { AssignmentStatus, MusicalKey, WorshipPeriod, WorshipReading } from "../../types";

export type SyncCollection =
  | "song"
  | "artist"
  | "songTag"
  | "ministry"
  | "schedule"
  | "worshipOrder"
  | "instrument"
  | "member"
  | "notification";

export const DEFAULT_SYNC_COLLECTIONS: SyncCollection[] = [
  "artist",
  "songTag",
  "song",
  "instrument",
  "ministry",
  "member",
  "schedule",
  "worshipOrder",
  "notification",
];

export type OfflineScopeKey = {
  environment: string;
  tenantId: string;
  userId: string;
};

export function toAccountKey(scope: OfflineScopeKey): string {
  return `${scope.environment}::${scope.tenantId}::${scope.userId}`;
}

export type SyncScopeConfig = {
  collections: SyncCollection[];
  ministryIds: string[] | null;
  dateFrom: string | null;
  dateTo: string | null;
};

export type SyncRecordEnvelope = {
  collection: SyncCollection;
  id: string;
  operation: "UPSERT" | "REMOVE";
  revision: string;
  data: Record<string, unknown> | null;
};

export type StoredOfflineRecord = {
  accountKey: string;
  collection: SyncCollection;
  id: string;
  revision: string;
  data: Record<string, unknown>;
  updatedAt: string;
  pendingLocal?: boolean;
};

export type SyncCommand =
  | {
      type: "artist.create";
      id: string;
      payload: { name: string; imageUrl?: string | null };
    }
  | {
      type: "artist.update";
      id: string;
      payload: { name?: string; imageUrl?: string | null };
    }
  | {
      type: "song.create";
      id: string;
      payload: {
        title: string;
        artistId: string;
        composer?: string | null;
        originalKey: MusicalKey;
        content: string;
        comments?: string | null;
        bpm?: number | null;
        cifraUrl?: string | null;
        letraUrl?: string | null;
        audioUrl?: string | null;
        videoUrl?: string | null;
        tags?: string[];
      };
    }
  | {
      type: "song.update";
      id: string;
      payload: {
        title?: string;
        artistId?: string;
        composer?: string | null;
        originalKey?: MusicalKey;
        content?: string;
        comments?: string | null;
        bpm?: number | null;
        cifraUrl?: string | null;
        letraUrl?: string | null;
        audioUrl?: string | null;
        videoUrl?: string | null;
        tags?: string[];
      };
    }
  | {
      type: "song.delete";
      id: string;
    }
  | {
      type: "song.tag.change";
      id: string;
      payload: { operation: "add" | "remove"; name: string };
    }
  | {
      type: "song.tags.batch";
      payload: {
        operation: "add" | "remove";
        songIds: string[];
        tagIds: string[];
        newTags?: string[];
      };
    }
  | {
      type: "schedule.create";
      id: string;
      payload: {
        title: string;
        date: string;
        comments?: string | null;
        ministryId: string;
        songIds: string[];
        songDetails?: Array<{
          songId: string;
          moment: string;
          momentDescription?: string | null;
          videoUrlOverride?: string | null;
        }>;
        worshipPeriod?: WorshipPeriod;
        assignments: Array<{ userId: string; role: string }>;
      };
    }
  | {
      type: "schedule.update";
      id: string;
      payload: {
        title?: string;
        date?: string;
        comments?: string | null;
        ministryId?: string;
        songIds?: string[];
        songDetails?: Array<{
          songId: string;
          moment: string;
          momentDescription?: string | null;
          videoUrlOverride?: string | null;
        }>;
        worshipPeriod?: WorshipPeriod;
        assignments?: Array<{ userId: string; role: string }>;
      };
    }
  | {
      type: "schedule.delete";
      id: string;
    }
  | {
      type: "schedule.assignment.respond";
      scheduleId: string;
      assignmentId: string;
      payload: {
        status: AssignmentStatus;
        declineReason?: string;
        requestSubstitute?: boolean;
      };
    }
  | {
      type: "schedule.substitution.resolve";
      scheduleId: string;
      assignmentId: string;
      payload: { note?: string };
    }
  | {
      type: "worshipOrder.save";
      date: string;
      payload: Record<
        "morning" | "evening",
        {
          scheduleId: string;
          readings?: WorshipReading[];
          songs: Array<{
            songId: string;
            moment: string;
            momentDescription?: string | null;
            videoUrlOverride?: string | null;
          }>;
        } | null
      >;
    };

export type PendingOperationStatus = "pending" | "syncing" | "retry" | "blocked" | "invalid";

export type PendingOperationRecord = {
  accountKey: string;
  operationId: string;
  dependsOn: string[];
  baseRevisions: Record<string, string>;
  baseSnapshot?: Record<string, unknown>;
  command: SyncCommand;
  resourceType: SyncCollection;
  resourceId: string;
  touchedKeys: string[];
  label: string;
  createdAt: string;
  attempts: number;
  nextRetryAt: string | null;
  status: PendingOperationStatus;
  lastError: string | null;
  conflictId: string | null;
};

export type OfflineAccountMeta = {
  accountKey: string;
  environment: string;
  tenantId: string;
  userId: string;
  cursor: string | null;
  lastSyncAt: string | null;
  offlineExpiresAt: string | null;
  scopeConfig: SyncScopeConfig | null;
  schemaVersion: number;
  storagePersistent: boolean;
  quotaWarning: boolean;
  sessionLocked: boolean;
};

export type SyncConflictReason = "REVISION_MISMATCH" | "TARGET_DELETED" | "UNIQUE_COLLISION";

export type SyncConflictStatus =
  | "OPEN"
  | "RESOLVED_KEEP_CURRENT"
  | "RESOLVED_APPLY_PROPOSAL"
  | "RESOLVED_MERGE"
  | "DISMISSED";

export type SyncResolutionDecision = "KEEP_CURRENT" | "APPLY_PROPOSAL" | "APPLY_MERGE";

export type SyncConflictSummary = {
  id: string;
  resourceType: string;
  resourceId: string;
  ministryId: string | null;
  commandType: string;
  reason: SyncConflictReason;
  status: SyncConflictStatus;
  conflictRevision: number;
  changedFields: string[];
  canResolve: boolean;
  canRecreate: boolean;
  author: { id: string; name: string } | null;
  resolvedBy: { id: string; name: string } | null;
  resolutionDecision: SyncResolutionDecision | null;
  resolutionNote: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type SyncConflictDetail = SyncConflictSummary & {
  baseRevisions: Record<string, string>;
  capturedServerRevisions: Record<string, string>;
  currentServerRevisions: Record<string, string>;
  targetExists: boolean;
  baseSnapshot: Record<string, unknown> | null;
  serverSnapshot: Record<string, unknown> | null;
  proposedSnapshot: Record<string, unknown>;
};

export type SyncBootstrapResponse = {
  resetRequired: boolean;
  reason?: string;
  approvedScope: SyncScopeConfig;
  items: SyncRecordEnvelope[];
  hasMore: boolean;
  nextPageToken: string | null;
  cursor: string | null;
  offlineExpiresAt: string;
};

export type SyncChangesResponse = {
  resetRequired: boolean;
  reason?: string;
  approvedScope?: SyncScopeConfig;
  items: SyncRecordEnvelope[];
  hasMore: boolean;
  nextCursor: string | null;
  offlineExpiresAt: string;
};

export type SyncOperationServerResult =
  | { status: "applied"; operationId: string; revisions: Record<string, string> }
  | { status: "conflict"; operationId: string; conflictId: string }
  | { status: "blocked"; operationId: string; code: "permission" | "dependency" }
  | { status: "invalid"; operationId: string; code: string }
  | { status: "retry"; operationId: string };

export type OfflineModeStatus =
  | "idle"
  | "preparing"
  | "ready"
  | "offline"
  | "syncing"
  | "attention"
  | "expired"
  | "session_locked"
  | "error";

export interface OfflineDatabase {
  readonly driver: "native-sqlite" | "indexeddb" | "memory";
  getMeta(accountKey: string): Promise<OfflineAccountMeta | null>;
  saveMeta(meta: OfflineAccountMeta): Promise<void>;
  listRecords(accountKey: string, collection: SyncCollection): Promise<StoredOfflineRecord[]>;
  getRecord(accountKey: string, collection: SyncCollection, id: string): Promise<StoredOfflineRecord | null>;
  applyEnvelopes(
    accountKey: string,
    envelopes: SyncRecordEnvelope[],
    options?: { clearCollections?: SyncCollection[] },
  ): Promise<void>;
  upsertLocalRecord(record: StoredOfflineRecord): Promise<void>;
  deleteLocalRecord(accountKey: string, collection: SyncCollection, id: string): Promise<void>;
  listPendingOperations(accountKey: string): Promise<PendingOperationRecord[]>;
  upsertPendingOperation(op: PendingOperationRecord): Promise<void>;
  savePendingOperations(accountKey: string, ops: PendingOperationRecord[]): Promise<void>;
  removePendingOperation(accountKey: string, operationId: string): Promise<void>;
  listConflicts(accountKey: string): Promise<SyncConflictSummary[]>;
  replaceConflicts(accountKey: string, conflicts: SyncConflictSummary[]): Promise<void>;
  getStats(accountKey: string): Promise<{
    recordCounts: Partial<Record<SyncCollection, number>>;
    pendingCount: number;
    conflictCount: number;
  }>;
  clearAccount(accountKey: string): Promise<void>;
  clearAllAccountsExcept(activeAccountKey: string | null): Promise<void>;
  runInTransaction<T>(fn: (tx: OfflineDatabase) => Promise<T>): Promise<T>;
}

export class OfflineQuotaExceededError extends Error {
  constructor(message = "Armazenamento offline do navegador atingiu o limite disponível.") {
    super(message);
    this.name = "OfflineQuotaExceededError";
  }
}
