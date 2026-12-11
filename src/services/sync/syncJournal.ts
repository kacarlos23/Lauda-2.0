import { SyncChangeOperation } from "@prisma/client";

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

export type SyncChangeEntry = {
  collection: SyncCollection;
  resourceId: string;
  operation: SyncChangeOperation;
  revision: string | number;
  ministryId?: string | null;
};

type JournalTx = {
  $executeRaw: (strings: TemplateStringsArray, ...values: unknown[]) => Promise<unknown>;
  $queryRaw: <T = unknown>(strings: TemplateStringsArray, ...values: unknown[]) => Promise<T>;
  syncChange: {
    createMany: (args: {
      data: Array<{
        tenantId: string;
        sequence: bigint;
        collection: string;
        resourceId: string;
        operation: SyncChangeOperation;
        revision: string;
        ministryId: string | null;
      }>;
    }) => Promise<unknown>;
  };
};

function isJournalTx(tx: unknown): tx is JournalTx {
  if (!tx || typeof tx !== "object") return false;
  const candidate = tx as Record<string, unknown>;
  const syncChange = candidate.syncChange as Record<string, unknown> | undefined;
  return (
    typeof candidate.$executeRaw === "function" &&
    typeof candidate.$queryRaw === "function" &&
    typeof syncChange?.createMany === "function"
  );
}

export function formatRevision(revision: number | string | null | undefined): string {
  const num = typeof revision === "number" ? revision : Number(revision);
  return Number.isFinite(num) && num >= 1 ? String(Math.trunc(num)) : "1";
}

function deduplicateChanges(changes: SyncChangeEntry[]): SyncChangeEntry[] {
  const map = new Map<string, SyncChangeEntry>();
  for (const change of changes) {
    map.set(`${change.collection}\u0000${change.resourceId}`, change);
  }
  return Array.from(map.values());
}

/**
 * Acquires the tenant cursor row lock at the end of a write transaction, increments
 * the monotonic sequence, and appends SyncChange rows atomically.
 */
export async function recordSyncChanges(
  tx: unknown,
  tenantId: string,
  changes: SyncChangeEntry[],
): Promise<bigint> {
  const uniqueChanges = deduplicateChanges(changes);
  if (!tenantId || uniqueChanges.length === 0 || !isJournalTx(tx)) {
    return 0n;
  }

  await tx.$executeRaw`
    INSERT INTO "SyncTenantCursor" ("tenantId", "sequence", "updatedAt")
    VALUES (${tenantId}, 0, NOW())
    ON CONFLICT ("tenantId") DO NOTHING
  `;

  const locked = await tx.$queryRaw<Array<{ sequence: bigint | number | string }>>`
    SELECT "sequence"
    FROM "SyncTenantCursor"
    WHERE "tenantId" = ${tenantId}
    FOR UPDATE
  `;

  const rawSeq = locked[0]?.sequence ?? 0n;
  const baseSequence = typeof rawSeq === "bigint" ? rawSeq : BigInt(rawSeq);
  const nextSequence = baseSequence + BigInt(uniqueChanges.length);

  await tx.syncChange.createMany({
    data: uniqueChanges.map((change, index) => ({
      tenantId,
      sequence: baseSequence + BigInt(index + 1),
      collection: change.collection,
      resourceId: change.resourceId,
      operation: change.operation,
      revision: formatRevision(change.revision),
      ministryId: change.ministryId ?? null,
    })),
  });

  await tx.$executeRaw`
    UPDATE "SyncTenantCursor"
    SET "sequence" = ${nextSequence}, "updatedAt" = NOW()
    WHERE "tenantId" = ${tenantId}
  `;

  return nextSequence;
}

export async function readCurrentTenantSequence(
  db: { syncTenantCursor: { findFirst: (args: { where: { tenantId: string }; select: { sequence: true } }) => Promise<{ sequence: bigint } | null> } },
  tenantId: string,
): Promise<bigint> {
  const cursor = await db.syncTenantCursor.findFirst({
    where: { tenantId },
    select: { sequence: true },
  });
  return cursor?.sequence ?? 0n;
}
