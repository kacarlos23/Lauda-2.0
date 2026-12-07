import { Role, SyncChangeOperation } from "@prisma/client";
import { prisma } from "../../repositories/prismaClient";
import {
  computeUserScopeContext,
  decodeBootstrapPageToken,
  decodeSyncCursor,
  encodeBootstrapPageToken,
  encodeSyncCursor,
  syncExpirationDates,
  type SyncActor,
  type UserScopeContext,
} from "./syncCursor";
import { readCurrentTenantSequence, type SyncCollection } from "./syncJournal";
import {
  serializeSyncArtist,
  serializeSyncInstrument,
  serializeSyncMember,
  serializeSyncMinistry,
  serializeSyncNotification,
  serializeSyncSchedule,
  serializeSyncSong,
  serializeSyncSongTag,
  serializeSyncWorshipOrder,
  syncArtistSelect,
  syncInstrumentSelect,
  syncMemberSelect,
  syncMinistrySelect,
  syncScheduleInclude,
  syncSongSelect,
  syncSongTagSelect,
} from "./syncSerializers";
import type { SyncBootstrapInput, SyncChangesQueryInput } from "../../validators/sync.schema";
import { canUserReceiveConflictNotification } from "./conflictEligibility";

export type SyncEnvelope = {
  collection: SyncCollection;
  id: string;
  operation: "UPSERT" | "REMOVE";
  revision: string;
  data: Record<string, unknown> | null;
};

function scheduleDateBounds(dateFrom: string | null, dateTo: string | null) {
  return {
    gte: dateFrom ? new Date(`${dateFrom}T00:00:00.000Z`) : undefined,
    lte: dateTo ? new Date(`${dateTo}T23:59:59.999-03:00`) : undefined,
  };
}

function scheduleWhereForScope(scope: UserScopeContext, extraWhere: Record<string, unknown> = {}) {
  const { gte, lte } = scheduleDateBounds(scope.approvedScope.dateFrom, scope.approvedScope.dateTo);
  const canViewAll = scope.permissions.has("schedule:view");
  return {
    tenantId: scope.tenantId,
    isActive: true,
    deletedAt: null,
    ...(scope.approvedScope.ministryIds ? { ministryId: { in: scope.approvedScope.ministryIds } } : {}),
    ...(gte || lte ? { date: { ...(gte ? { gte } : {}), ...(lte ? { lte } : {}) } } : {}),
    ...(!canViewAll
      ? {
          OR: [
            { assignments: { some: { userId: scope.userId, tenantId: scope.tenantId, isActive: true, deletedAt: null } } },
            ...(scope.permissions.has("schedule:create") && scope.leaderMinistryIds.length
              ? [{ ministryId: { in: scope.leaderMinistryIds } }]
              : []),
          ],
        }
      : {}),
    ...extraWhere,
  };
}

function ministryWhereForScope(scope: UserScopeContext, extraWhere: Record<string, unknown> = {}) {
  const { canSeeAllMinistries, memberMinistryIds, approvedScope } = scope;
  const ministryIds = approvedScope.ministryIds;
  return {
    tenantId: scope.tenantId,
    isActive: true,
    deletedAt: null,
    ...(ministryIds ? { id: { in: ministryIds } } : {}),
    ...(!canSeeAllMinistries ? { id: { in: ministryIds ? ministryIds.filter((id) => memberMinistryIds.includes(id)) : memberMinistryIds } } : {}),
    ...extraWhere,
  };
}

async function queryCollectionPage(
  scope: UserScopeContext,
  collection: SyncCollection,
  afterId: string | null,
  take: number,
): Promise<{ items: SyncEnvelope[]; nextLastId: string | null; exhausted: boolean }> {
  if (take <= 0) return { items: [], nextLastId: afterId, exhausted: false };

  switch (collection) {
    case "song": {
      const rows = await prisma.song.findMany({
        where: {
          tenantId: scope.tenantId,
          isActive: true,
          deletedAt: null,
          artist: { tenantId: scope.tenantId, isActive: true, deletedAt: null },
          ...(afterId ? { id: { gt: afterId } } : {}),
        },
        select: syncSongSelect,
        orderBy: { id: "asc" },
        take: take + 1,
      });
      const hasMore = rows.length > take;
      const page = rows.slice(0, take);
      return {
        items: page.map((row) => {
          const data = serializeSyncSong(row);
          return { collection, id: row.id, operation: "UPSERT", revision: data.syncRevision, data };
        }),
        nextLastId: page.at(-1)?.id ?? afterId,
        exhausted: !hasMore,
      };
    }

    case "artist": {
      const rows = await prisma.artist.findMany({
        where: {
          tenantId: scope.tenantId,
          isActive: true,
          deletedAt: null,
          ...(afterId ? { id: { gt: afterId } } : {}),
        },
        select: syncArtistSelect,
        orderBy: { id: "asc" },
        take: take + 1,
      });
      const hasMore = rows.length > take;
      const page = rows.slice(0, take);
      return {
        items: page.map((row) => {
          const data = serializeSyncArtist(row);
          return { collection, id: row.id, operation: "UPSERT", revision: data.syncRevision, data };
        }),
        nextLastId: page.at(-1)?.id ?? afterId,
        exhausted: !hasMore,
      };
    }

    case "songTag": {
      const rows = await prisma.songTag.findMany({
        where: {
          tenantId: scope.tenantId,
          ...(afterId ? { id: { gt: afterId } } : {}),
        },
        select: syncSongTagSelect,
        orderBy: { id: "asc" },
        take: take + 1,
      });
      const hasMore = rows.length > take;
      const page = rows.slice(0, take);
      return {
        items: page.map((row) => {
          const data = serializeSyncSongTag(row);
          return { collection, id: row.id, operation: "UPSERT", revision: data.syncRevision, data };
        }),
        nextLastId: page.at(-1)?.id ?? afterId,
        exhausted: !hasMore,
      };
    }

    case "ministry": {
      if (!scope.canSeeAllMinistries && scope.memberMinistryIds.length === 0) {
        return { items: [], nextLastId: null, exhausted: true };
      }
      const rows = await prisma.ministry.findMany({
        where: ministryWhereForScope(scope, afterId ? { id: { gt: afterId } } : {}),
        select: syncMinistrySelect,
        orderBy: { id: "asc" },
        take: take + 1,
      });
      const hasMore = rows.length > take;
      const page = rows.slice(0, take);
      return {
        items: page.map((row) => {
          const data = serializeSyncMinistry(row);
          return { collection, id: row.id, operation: "UPSERT", revision: data.syncRevision, data };
        }),
        nextLastId: page.at(-1)?.id ?? afterId,
        exhausted: !hasMore,
      };
    }

    case "schedule": {
      const rows = await prisma.schedule.findMany({
        where: scheduleWhereForScope(scope, afterId ? { id: { gt: afterId } } : {}),
        include: syncScheduleInclude(scope.tenantId),
        orderBy: { id: "asc" },
        take: take + 1,
      });
      const hasMore = rows.length > take;
      const page = rows.slice(0, take);
      return {
        items: page.map((row) => {
          const data = serializeSyncSchedule(row);
          return { collection, id: row.id, operation: "UPSERT", revision: data.syncRevision, data };
        }),
        nextLastId: page.at(-1)?.id ?? afterId,
        exhausted: !hasMore,
      };
    }

    case "worshipOrder": {
      const { dateFrom, dateTo } = scope.approvedScope;
      const dateFilter: Record<string, string> = {};
      if (dateFrom) dateFilter.gte = dateFrom;
      if (dateTo) dateFilter.lte = dateTo;
      if (afterId && (!dateFilter.gt || afterId > dateFilter.gt)) dateFilter.gt = afterId;

      const [orders, tenant] = await Promise.all([
        prisma.worshipOrder.findMany({
          where: {
            tenantId: scope.tenantId,
            ...(Object.keys(dateFilter).length ? { date: dateFilter } : {}),
          },
          orderBy: { date: "asc" },
          take: take + 1,
        }),
        prisma.tenant.findUnique({ where: { id: scope.tenantId }, select: { name: true } }),
      ]);
      const hasMore = orders.length > take;
      const page = orders.slice(0, take);
      const scheduleIds = Array.from(
        new Set(page.flatMap((order) => [order.morningScheduleId, order.eveningScheduleId]).filter((id): id is string => Boolean(id))),
      );
      const linkedSchedules = scheduleIds.length
        ? await prisma.schedule.findMany({
            where: { id: { in: scheduleIds }, tenantId: scope.tenantId, isActive: true, deletedAt: null },
            include: syncScheduleInclude(scope.tenantId),
          })
        : [];
      const scheduleById = new Map(linkedSchedules.map((item) => [item.id, serializeSyncSchedule(item)]));
      return {
        items: page.map((order) => {
          const data = serializeSyncWorshipOrder({
            ...order,
            churchName: tenant?.name ?? null,
            morning: order.morningScheduleId ? scheduleById.get(order.morningScheduleId) ?? null : null,
            evening: order.eveningScheduleId ? scheduleById.get(order.eveningScheduleId) ?? null : null,
          });
          return { collection, id: order.date, operation: "UPSERT", revision: data.syncRevision, data };
        }),
        nextLastId: page.at(-1)?.date ?? afterId,
        exhausted: !hasMore,
      };
    }

    case "instrument": {
      const rows = await prisma.instrument.findMany({
        where: {
          tenantId: scope.tenantId,
          isActive: true,
          deletedAt: null,
          ...(afterId ? { id: { gt: afterId } } : {}),
        },
        select: syncInstrumentSelect,
        orderBy: { id: "asc" },
        take: take + 1,
      });
      const hasMore = rows.length > take;
      const page = rows.slice(0, take);
      return {
        items: page.map((row) => {
          const data = serializeSyncInstrument(row);
          return { collection, id: row.id, operation: "UPSERT", revision: data.syncRevision, data };
        }),
        nextLastId: page.at(-1)?.id ?? afterId,
        exhausted: !hasMore,
      };
    }

    case "member": {
      const rows = await prisma.user.findMany({
        where: {
          tenantId: scope.tenantId,
          isActive: true,
          deletedAt: null,
          ...(afterId ? { id: { gt: afterId } } : {}),
        },
        select: syncMemberSelect,
        orderBy: { id: "asc" },
        take: take + 1,
      });
      const hasMore = rows.length > take;
      const page = rows.slice(0, take);
      return {
        items: page.map((row) => {
          const data = serializeSyncMember(row);
          return { collection, id: row.id, operation: "UPSERT", revision: data.syncRevision, data };
        }),
        nextLastId: page.at(-1)?.id ?? afterId,
        exhausted: !hasMore,
      };
    }

    case "notification": {
      const now = new Date();
      const rows = await prisma.notification.findMany({
        where: {
          tenantId: scope.tenantId,
          userId: scope.userId,
          expiresAt: { gt: now },
          ...(afterId ? { id: { gt: afterId } } : {}),
        },
        include: { actor: { select: { id: true, name: true } } },
        orderBy: { id: "asc" },
        take: take + 1,
      });
      const hasMore = rows.length > take;
      const page = rows.slice(0, take);
      const visible: SyncEnvelope[] = [];
      for (const row of page) {
        if (row.type === "SYNC_CONFLICT_REVIEW") {
          const allowed = await canUserReceiveConflictNotification(prisma as any, scope.tenantId, scope.userId, row.resourceId);
          if (!allowed) continue;
        }
        const data = serializeSyncNotification(row);
        visible.push({ collection, id: row.id, operation: "UPSERT", revision: data.syncRevision, data });
      }
      return {
        items: visible,
        nextLastId: page.at(-1)?.id ?? afterId,
        exhausted: !hasMore,
      };
    }
  }
}

async function hydrateRecordForScope(
  scope: UserScopeContext,
  collection: SyncCollection,
  resourceId: string,
  latestRevision: string,
  operation: SyncChangeOperation,
): Promise<SyncEnvelope | null> {
  if (collection === "notification") {
    const now = new Date();
    const row = await prisma.notification.findFirst({
      where: { id: resourceId, tenantId: scope.tenantId, userId: scope.userId },
      include: { actor: { select: { id: true, name: true } } },
    });
    if (!row) return null;
    if (operation === SyncChangeOperation.REMOVE || row.expiresAt <= now) {
      return { collection, id: resourceId, operation: "REMOVE", revision: latestRevision, data: null };
    }
    if (row.type === "SYNC_CONFLICT_REVIEW") {
      const allowed = await canUserReceiveConflictNotification(prisma as any, scope.tenantId, scope.userId, row.resourceId);
      if (!allowed) {
        return { collection, id: resourceId, operation: "REMOVE", revision: latestRevision, data: null };
      }
    }
    const data = serializeSyncNotification(row);
    return { collection, id: resourceId, operation: "UPSERT", revision: data.syncRevision, data };
  }

  if (operation === SyncChangeOperation.REMOVE) {
    return { collection, id: resourceId, operation: "REMOVE", revision: latestRevision, data: null };
  }

  switch (collection) {
    case "song": {
      const row = await prisma.song.findFirst({
        where: {
          id: resourceId,
          tenantId: scope.tenantId,
          isActive: true,
          deletedAt: null,
          artist: { tenantId: scope.tenantId, isActive: true, deletedAt: null },
        },
        select: syncSongSelect,
      });
      if (!row) return { collection, id: resourceId, operation: "REMOVE", revision: latestRevision, data: null };
      const data = serializeSyncSong(row);
      return { collection, id: resourceId, operation: "UPSERT", revision: data.syncRevision, data };
    }

    case "artist": {
      const row = await prisma.artist.findFirst({
        where: { id: resourceId, tenantId: scope.tenantId, isActive: true, deletedAt: null },
        select: syncArtistSelect,
      });
      if (!row) return { collection, id: resourceId, operation: "REMOVE", revision: latestRevision, data: null };
      const data = serializeSyncArtist(row);
      return { collection, id: resourceId, operation: "UPSERT", revision: data.syncRevision, data };
    }

    case "songTag": {
      const row = await prisma.songTag.findFirst({
        where: { id: resourceId, tenantId: scope.tenantId },
        select: syncSongTagSelect,
      });
      if (!row) return { collection, id: resourceId, operation: "REMOVE", revision: latestRevision, data: null };
      const data = serializeSyncSongTag(row);
      return { collection, id: resourceId, operation: "UPSERT", revision: data.syncRevision, data };
    }

    case "ministry": {
      const row = await prisma.ministry.findFirst({
        where: ministryWhereForScope(scope, { id: resourceId }),
        select: syncMinistrySelect,
      });
      if (!row) return { collection, id: resourceId, operation: "REMOVE", revision: latestRevision, data: null };
      const data = serializeSyncMinistry(row);
      return { collection, id: resourceId, operation: "UPSERT", revision: data.syncRevision, data };
    }

    case "schedule": {
      const row = await prisma.schedule.findFirst({
        where: scheduleWhereForScope(scope, { id: resourceId }),
        include: syncScheduleInclude(scope.tenantId),
      });
      if (!row) return { collection, id: resourceId, operation: "REMOVE", revision: latestRevision, data: null };
      const data = serializeSyncSchedule(row);
      return { collection, id: resourceId, operation: "UPSERT", revision: data.syncRevision, data };
    }

    case "worshipOrder": {
      const { dateFrom, dateTo } = scope.approvedScope;
      if ((dateFrom && resourceId < dateFrom) || (dateTo && resourceId > dateTo)) {
        return { collection, id: resourceId, operation: "REMOVE", revision: latestRevision, data: null };
      }
      const [order, tenant] = await Promise.all([
        prisma.worshipOrder.findFirst({ where: { tenantId: scope.tenantId, date: resourceId } }),
        prisma.tenant.findUnique({ where: { id: scope.tenantId }, select: { name: true } }),
      ]);
      if (!order) return { collection, id: resourceId, operation: "REMOVE", revision: latestRevision, data: null };
      const loadSchedule = (id: string | null) =>
        id
          ? prisma.schedule.findFirst({
              where: { id, tenantId: scope.tenantId, isActive: true, deletedAt: null },
              include: syncScheduleInclude(scope.tenantId),
            })
          : null;
      const [morning, evening] = await Promise.all([loadSchedule(order.morningScheduleId), loadSchedule(order.eveningScheduleId)]);
      const data = serializeSyncWorshipOrder({
        ...order,
        churchName: tenant?.name ?? null,
        morning: morning ? serializeSyncSchedule(morning) : null,
        evening: evening ? serializeSyncSchedule(evening) : null,
      });
      return { collection, id: resourceId, operation: "UPSERT", revision: data.syncRevision, data };
    }

    case "instrument": {
      const row = await prisma.instrument.findFirst({
        where: { id: resourceId, tenantId: scope.tenantId, isActive: true, deletedAt: null },
        select: syncInstrumentSelect,
      });
      if (!row) return { collection, id: resourceId, operation: "REMOVE", revision: latestRevision, data: null };
      const data = serializeSyncInstrument(row);
      return { collection, id: resourceId, operation: "UPSERT", revision: data.syncRevision, data };
    }

    case "member": {
      const row = await prisma.user.findFirst({
        where: { id: resourceId, tenantId: scope.tenantId, isActive: true, deletedAt: null },
        select: syncMemberSelect,
      });
      if (!row) return { collection, id: resourceId, operation: "REMOVE", revision: latestRevision, data: null };
      const data = serializeSyncMember(row);
      return { collection, id: resourceId, operation: "UPSERT", revision: data.syncRevision, data };
    }
  }
}

export class SyncBootstrapService {
  async bootstrap(actor: SyncActor, input: SyncBootstrapInput) {
    const scopeCtx = await computeUserScopeContext(actor.tenantId, actor, {
      collections: input.collections,
      ministryIds: input.ministryIds,
      dateFrom: input.dateFrom,
      dateTo: input.dateTo,
    });

    const now = new Date();
    const { offlineExpiresAt, cursorExpiresAt } = syncExpirationDates(now);

    let cutoffSequence: bigint;
    let collectionIndex = 0;
    let lastId: string | null = null;

    if (input.pageToken) {
      const token = decodeBootstrapPageToken(input.pageToken);
      if (
        !token ||
        token.tenantId !== actor.tenantId ||
        token.userId !== actor.id ||
        Date.now() > token.expiresAt ||
        token.scopeHash !== scopeCtx.scopeHash
      ) {
        return {
          resetRequired: true,
          reason: !token || Date.now() > token.expiresAt ? "token_expired" : "scope_changed",
          approvedScope: scopeCtx.approvedScope,
          items: [] as SyncEnvelope[],
          hasMore: false,
          nextPageToken: null,
          cursor: null,
          offlineExpiresAt: offlineExpiresAt.toISOString(),
        };
      }
      cutoffSequence = BigInt(token.cutoffSequence);
      collectionIndex = token.collectionIndex;
      lastId = token.lastId;
    } else {
      cutoffSequence = await readCurrentTenantSequence(prisma, actor.tenantId);
    }

    const collections = scopeCtx.approvedScope.collections;
    const collected: SyncEnvelope[] = [];
    let currentIndex = collectionIndex;
    let currentLastId = lastId;
    let hasMore = false;

    while (currentIndex < collections.length && collected.length < input.limit) {
      const collection = collections[currentIndex];
      const remaining = input.limit - collected.length;
      const page = await queryCollectionPage(scopeCtx, collection, currentLastId, remaining);
      collected.push(...page.items);
      if (!page.exhausted) {
        currentLastId = page.nextLastId;
        hasMore = true;
        break;
      }
      currentIndex += 1;
      currentLastId = null;
    }

    if (!hasMore && currentIndex < collections.length) {
      hasMore = true;
    }

    const nextPageToken = hasMore
      ? encodeBootstrapPageToken({
          v: 1,
          tenantId: actor.tenantId,
          userId: actor.id,
          cutoffSequence: cutoffSequence.toString(),
          collectionIndex: currentIndex,
          lastId: currentLastId,
          scopeHash: scopeCtx.scopeHash,
          issuedAt: now.getTime(),
          expiresAt: now.getTime() + 60 * 60 * 1000,
        })
      : null;

    const cursor = !hasMore
      ? encodeSyncCursor({
          v: 1,
          tenantId: actor.tenantId,
          userId: actor.id,
          lastSequence: cutoffSequence.toString(),
          scopeHash: scopeCtx.scopeHash,
          scope: scopeCtx.approvedScope,
          issuedAt: now.getTime(),
          expiresAt: cursorExpiresAt,
        })
      : null;

    return {
      resetRequired: false,
      approvedScope: scopeCtx.approvedScope,
      items: collected,
      hasMore,
      nextPageToken,
      cursor,
      offlineExpiresAt: offlineExpiresAt.toISOString(),
    };
  }

  async changes(actor: SyncActor, input: SyncChangesQueryInput) {
    const parsed = decodeSyncCursor(input.cursor);
    const now = new Date();
    const { offlineExpiresAt, cursorExpiresAt } = syncExpirationDates(now);

    if (!parsed || parsed.tenantId !== actor.tenantId || parsed.userId !== actor.id) {
      return {
        resetRequired: true,
        reason: "invalid_cursor",
        items: [] as SyncEnvelope[],
        hasMore: false,
        nextCursor: null,
        offlineExpiresAt: offlineExpiresAt.toISOString(),
      };
    }

    if (now.getTime() > parsed.expiresAt) {
      return {
        resetRequired: true,
        reason: "cursor_expired",
        items: [] as SyncEnvelope[],
        hasMore: false,
        nextCursor: null,
        offlineExpiresAt: offlineExpiresAt.toISOString(),
      };
    }

    const scopeCtx = await computeUserScopeContext(actor.tenantId, actor, {
      collections: parsed.scope.collections,
      ministryIds: parsed.scope.ministryIds ?? undefined,
      dateFrom: parsed.scope.dateFrom ?? undefined,
      dateTo: parsed.scope.dateTo ?? undefined,
    });

    if (scopeCtx.scopeHash !== parsed.scopeHash) {
      return {
        resetRequired: true,
        reason: "scope_changed",
        approvedScope: scopeCtx.approvedScope,
        items: [] as SyncEnvelope[],
        hasMore: false,
        nextCursor: null,
        offlineExpiresAt: offlineExpiresAt.toISOString(),
      };
    }

    const lastSeq = BigInt(parsed.lastSequence);
    const rows = await prisma.syncChange.findMany({
      where: {
        tenantId: actor.tenantId,
        sequence: { gt: lastSeq },
      },
      orderBy: { sequence: "asc" },
      take: input.limit + 1,
    });

    const hasMore = rows.length > input.limit;
    const pageRows = rows.slice(0, input.limit);
    if (pageRows.length === 0) {
      return {
        resetRequired: false,
        approvedScope: scopeCtx.approvedScope,
        items: [] as SyncEnvelope[],
        hasMore: false,
        nextCursor: input.cursor,
        offlineExpiresAt: offlineExpiresAt.toISOString(),
      };
    }

    const allowedCollections = new Set<string>(scopeCtx.approvedScope.collections);
    const latestByResource = new Map<string, (typeof pageRows)[number]>();
    for (const row of pageRows) {
      if (!allowedCollections.has(row.collection)) continue;
      latestByResource.set(`${row.collection}\u0000${row.resourceId}`, row);
    }

    const items: SyncEnvelope[] = [];
    for (const row of latestByResource.values()) {
      const envelope = await hydrateRecordForScope(
        scopeCtx,
        row.collection as SyncCollection,
        row.resourceId,
        row.revision,
        row.operation,
      );
      if (envelope) items.push(envelope);
    }

    const newLastSequence = pageRows[pageRows.length - 1].sequence.toString();
    const nextCursor = encodeSyncCursor({
      v: 1,
      tenantId: actor.tenantId,
      userId: actor.id,
      lastSequence: newLastSequence,
      scopeHash: scopeCtx.scopeHash,
      scope: scopeCtx.approvedScope,
      issuedAt: now.getTime(),
      expiresAt: cursorExpiresAt,
    });

    return {
      resetRequired: false,
      approvedScope: scopeCtx.approvedScope,
      items,
      hasMore,
      nextCursor,
      offlineExpiresAt: offlineExpiresAt.toISOString(),
    };
  }
}
