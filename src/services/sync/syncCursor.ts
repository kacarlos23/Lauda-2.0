import crypto from "node:crypto";
import { Role } from "@prisma/client";
import { prisma } from "../../repositories/prismaClient";
import { config } from "../../config/unifiedConfig";
import { effectivePermissionKeys } from "../permissionService";
import type { SyncCollection } from "./syncJournal";

export type SyncActor = {
  id: string;
  role: Role;
  tenantId: string;
  permissions?: string[];
};

export type RequestedSyncScope = {
  collections: SyncCollection[];
  ministryIds?: string[];
  dateFrom?: string;
  dateTo?: string;
};

export type ApprovedSyncScope = {
  collections: SyncCollection[];
  ministryIds: string[] | null;
  dateFrom: string | null;
  dateTo: string | null;
};

export type UserScopeContext = {
  tenantId: string;
  userId: string;
  role: Role;
  permissions: Set<string>;
  canSeeAllMinistries: boolean;
  memberMinistryIds: string[];
  leaderMinistryIds: string[];
  approvedScope: ApprovedSyncScope;
  scopeHash: string;
};

export type SyncCursorPayload = {
  v: 1;
  tenantId: string;
  userId: string;
  lastSequence: string;
  scopeHash: string;
  scope: ApprovedSyncScope;
  issuedAt: number;
  expiresAt: number;
};

export type BootstrapPageTokenPayload = {
  v: 1;
  tenantId: string;
  userId: string;
  cutoffSequence: string;
  collectionIndex: number;
  lastId: string | null;
  scopeHash: string;
  issuedAt: number;
  expiresAt: number;
};

function deriveCursorKey(): Buffer {
  return crypto
    .createHmac("sha256", config.rateLimit.hmacKey)
    .update("lauda-sync-cursor-v1", "utf8")
    .digest();
}

function signToken<T extends object>(payload: T): string {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto
    .createHmac("sha256", deriveCursorKey())
    .update(encoded, "utf8")
    .digest("base64url");
  return `${encoded}.${sig}`;
}

function verifyToken<T>(token: string): T | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expectedSig = crypto
    .createHmac("sha256", deriveCursorKey())
    .update(encoded, "utf8")
    .digest("base64url");

  const actualBuf = Buffer.from(sig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    return null;
  }

  try {
    return JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as T;
  } catch {
    return null;
  }
}

export function encodeSyncCursor(payload: SyncCursorPayload): string {
  return signToken(payload);
}

export function decodeSyncCursor(token: string): SyncCursorPayload | null {
  const parsed = verifyToken<SyncCursorPayload>(token);
  if (!parsed || parsed.v !== 1 || typeof parsed.tenantId !== "string" || typeof parsed.userId !== "string") {
    return null;
  }
  return parsed;
}

export function encodeBootstrapPageToken(payload: BootstrapPageTokenPayload): string {
  return signToken(payload);
}

export function decodeBootstrapPageToken(token: string): BootstrapPageTokenPayload | null {
  const parsed = verifyToken<BootstrapPageTokenPayload>(token);
  if (
    !parsed ||
    parsed.v !== 1 ||
    typeof parsed.tenantId !== "string" ||
    typeof parsed.userId !== "string" ||
    typeof parsed.collectionIndex !== "number"
  ) {
    return null;
  }
  return parsed;
}

function isCollectionAuthorized(collection: SyncCollection, permissions: Set<string>): boolean {
  switch (collection) {
    case "song":
    case "artist":
    case "songTag":
      return permissions.has("song:view");
    case "schedule":
      return permissions.has("schedule:view") || permissions.has("schedule:respond") || permissions.has("schedule:create");
    case "worshipOrder":
      return permissions.has("schedule:view");
    case "ministry":
      return permissions.has("ministry:view");
    case "instrument":
      return permissions.has("instrument:view");
    case "member":
      return permissions.has("member:view");
    case "notification":
      return true;
    default:
      return false;
  }
}

export async function computeUserScopeContext(
  tenantId: string,
  actor: SyncActor,
  requested: RequestedSyncScope,
): Promise<UserScopeContext> {
  const [effectivePerms, memberships] = await Promise.all([
    effectivePermissionKeys({ id: actor.id, role: actor.role, tenantId }, tenantId),
    prisma.ministryMember.findMany({
      where: {
        tenantId,
        userId: actor.id,
        status: "ACTIVE",
        isActive: true,
        deletedAt: null,
        ministry: { isActive: true, deletedAt: null },
      },
      select: { ministryId: true, isLeader: true },
    }),
  ]);

  const permissions = new Set<string>(effectivePerms);
  const canSeeAllMinistries = actor.role === Role.GLOBAL_ADMIN || actor.role === Role.TENANT_ADMIN;
  const memberMinistryIds = memberships.map((item) => item.ministryId).sort();
  const leaderMinistryIds = memberships.filter((item) => item.isLeader).map((item) => item.ministryId).sort();

  const uniqueRequestedCollections = Array.from(new Set(requested.collections));
  const approvedCollections = uniqueRequestedCollections
    .filter((collection) => isCollectionAuthorized(collection, permissions))
    .sort() as SyncCollection[];

  let approvedMinistryIds: string[] | null = null;
  if (requested.ministryIds && requested.ministryIds.length > 0) {
    const requestedSet = Array.from(new Set(requested.ministryIds)).sort();
    if (canSeeAllMinistries || permissions.has("schedule:view")) {
      const existing = await prisma.ministry.findMany({
        where: { tenantId, id: { in: requestedSet }, isActive: true, deletedAt: null },
        select: { id: true },
      });
      approvedMinistryIds = existing.map((item) => item.id).sort();
    } else {
      const allowed = new Set(memberMinistryIds);
      approvedMinistryIds = requestedSet.filter((id) => allowed.has(id));
    }
  }

  const approvedScope: ApprovedSyncScope = {
    collections: approvedCollections,
    ministryIds: approvedMinistryIds,
    dateFrom: requested.dateFrom ?? null,
    dateTo: requested.dateTo ?? null,
  };

  const membershipSignatures = memberships
    .map((item) => `${item.ministryId}:${item.isLeader ? 1 : 0}`)
    .sort();

  const scopeHash = crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        tenantId,
        userId: actor.id,
        role: actor.role,
        permissions: [...permissions].sort(),
        memberships: membershipSignatures,
        scope: approvedScope,
      }),
      "utf8",
    )
    .digest("hex");

  return {
    tenantId,
    userId: actor.id,
    role: actor.role,
    permissions,
    canSeeAllMinistries,
    memberMinistryIds,
    leaderMinistryIds,
    approvedScope,
    scopeHash,
  };
}

export function syncExpirationDates(now = new Date()) {
  const offlineExpiresAt = new Date(now.getTime() + config.sync.offlineMaxAgeDays * 86_400_000);
  const cursorExpiresAt = now.getTime() + config.sync.cursorTtlDays * 86_400_000;
  const receiptExpiresAt = new Date(now.getTime() + config.sync.receiptRetentionDays * 86_400_000);
  return { offlineExpiresAt, cursorExpiresAt, receiptExpiresAt };
}
