import {
  Prisma,
  SyncConflictReason,
  SyncConflictStatus,
  SyncResolutionDecision,
} from "@prisma/client";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../../errors/AppError";
import { SongRepository } from "../../repositories/songRepository";
import { prisma } from "../../repositories/prismaClient";
import type {
  SyncCommandInput,
  SyncConflictResolveInput,
  SyncConflictsListInput,
} from "../../validators/sync.schema";
import { resolveConflictAccess } from "./conflictEligibility";
import type { SyncActor } from "./syncCursor";
import {
  computeChangedFields,
  deepEqualNormalized,
  executeDomainCommand,
  isParsedMergePayloadValid,
  loadArtistSnapshot,
  loadScheduleSnapshot,
  loadSongSnapshot,
  loadWorshipOrderSnapshot,
} from "./syncDomainApply";
import { formatRevision } from "./syncJournal";

const RESOLVED_STATUSES = [
  SyncConflictStatus.RESOLVED_KEEP_CURRENT,
  SyncConflictStatus.RESOLVED_APPLY_PROPOSAL,
  SyncConflictStatus.RESOLVED_MERGE,
  SyncConflictStatus.DISMISSED,
];

function resolveEffectiveTargetId(conflict: {
  resourceType: string;
  resourceId: string;
  reason: SyncConflictReason;
  serverRevisions: Prisma.JsonValue;
}): string {
  if (conflict.reason === SyncConflictReason.UNIQUE_COLLISION) {
    const revMap = (conflict.serverRevisions as Record<string, string> | null) ?? {};
    const prefix = `${conflict.resourceType}:`;
    const collidingKey = Object.keys(revMap).find((key) => key.startsWith(prefix));
    if (collidingKey) return collidingKey.slice(prefix.length);
  }
  return conflict.resourceId;
}

async function loadLiveServerState(
  db: any,
  tenantId: string,
  conflict: {
    resourceType: string;
    resourceId: string;
    reason: SyncConflictReason;
    commandType: string;
    serverRevisions: Prisma.JsonValue;
    proposedSnapshot: Prisma.JsonValue;
  },
): Promise<{
  targetId: string;
  targetExists: boolean;
  serverSnapshot: Record<string, unknown> | null;
  serverRevisions: Record<string, string>;
}> {
  const targetId = resolveEffectiveTargetId(conflict);

  if (conflict.resourceType === "artist") {
    const snap = await loadArtistSnapshot(db, tenantId, targetId);
    return {
      targetId,
      targetExists: Boolean(snap),
      serverSnapshot: snap,
      serverRevisions: snap ? { [`artist:${targetId}`]: snap.syncRevision } : {},
    };
  }

  if (conflict.resourceType === "song") {
    const proposed = (conflict.proposedSnapshot as Record<string, unknown> | null) ?? {};
    if (conflict.commandType === "song.tags.batch" && Array.isArray(proposed.songIds)) {
      const snaps: Array<NonNullable<Awaited<ReturnType<typeof loadSongSnapshot>>>> = [];
      for (const id of proposed.songIds as string[]) {
        const snap = await loadSongSnapshot(db, tenantId, id);
        if (snap) snaps.push(snap);
      }
      const valid = snaps;
      const revisions = Object.fromEntries(valid.map((s) => [`song:${s.id}`, s.syncRevision]));
      const primary = valid.find((s) => s.id === targetId) ?? valid[0] ?? null;
      return {
        targetId,
        targetExists: valid.length === proposed.songIds.length,
        serverSnapshot: primary,
        serverRevisions: revisions,
      };
    }
    const snap = await loadSongSnapshot(db, tenantId, targetId);
    return {
      targetId,
      targetExists: Boolean(snap),
      serverSnapshot: snap,
      serverRevisions: snap ? { [`song:${targetId}`]: snap.syncRevision } : {},
    };
  }

  if (conflict.resourceType === "schedule") {
    const snap = await loadScheduleSnapshot(db, tenantId, targetId);
    if (!snap) {
      return { targetId, targetExists: false, serverSnapshot: null, serverRevisions: {} };
    }
    const revisions: Record<string, string> = { [`schedule:${targetId}`]: snap.syncRevision };
    const proposed = (conflict.proposedSnapshot as Record<string, unknown> | null) ?? {};
    if (
      (conflict.commandType === "schedule.assignment.respond" ||
        conflict.commandType === "schedule.substitution.resolve") &&
      typeof proposed.assignmentId === "string"
    ) {
      const assignment = snap.assignments.find((entry: { id: string }) => entry.id === proposed.assignmentId);
      if (assignment) {
        revisions[`assignment:${assignment.id}`] = assignment.syncRevision;
      } else {
        return { targetId, targetExists: false, serverSnapshot: snap, serverRevisions: revisions };
      }
    }
    return { targetId, targetExists: true, serverSnapshot: snap, serverRevisions: revisions };
  }

  if (conflict.resourceType === "worshipOrder") {
    const snap = await loadWorshipOrderSnapshot(db, tenantId, targetId);
    const revisions: Record<string, string> = {};
    if (snap) revisions[`worshipOrder:${targetId}`] = snap.syncRevision;
    const proposed = (conflict.proposedSnapshot as { morning?: { scheduleId?: string } | null; evening?: { scheduleId?: string } | null } | null) ?? {};
    let allExist = true;
    for (const periodKey of ["morning", "evening"] as const) {
      const scheduleId = proposed[periodKey]?.scheduleId;
      if (!scheduleId) continue;
      const sched = await loadScheduleSnapshot(db, tenantId, scheduleId);
      if (!sched) {
        allExist = false;
      } else {
        revisions[`schedule:${scheduleId}`] = sched.syncRevision;
      }
    }
    return {
      targetId,
      targetExists: allExist && (Boolean(snap) || Object.keys(revisions).length > 0),
      serverSnapshot: snap,
      serverRevisions: revisions,
    };
  }

  return { targetId, targetExists: false, serverSnapshot: null, serverRevisions: {} };
}

async function loadDeletedBaseSnapshot(
  db: any,
  tenantId: string,
  resourceType: string,
  targetId: string,
): Promise<Record<string, unknown> | null> {
  if (resourceType === "artist") {
    return loadArtistSnapshot(db, tenantId, targetId, { includeInactive: true });
  }
  if (resourceType === "song") {
    return loadSongSnapshot(db, tenantId, targetId, { includeInactive: true });
  }
  if (resourceType === "schedule") {
    return loadScheduleSnapshot(db, tenantId, targetId, { includeInactive: true });
  }
  return null;
}

function buildResolutionCommand(
  conflict: {
    resourceType: string;
    resourceId: string;
    commandType: string;
    baseSnapshot?: Prisma.JsonValue;
    proposedSnapshot: Prisma.JsonValue;
  },
  targetId: string,
  targetExists: boolean,
  decision: "apply_proposal" | "apply_merge",
  mergedPayload?: Record<string, unknown>,
  fallbackSnapshot?: Record<string, unknown> | null,
): SyncCommandInput {
  const baseDefaults = !targetExists
    ? {
        ...(fallbackSnapshot ?? {}),
        ...((conflict.baseSnapshot as Record<string, unknown> | null) ?? {}),
      }
    : {};
  const proposedRaw = (conflict.proposedSnapshot as Record<string, unknown> | null) ?? {};
  const rawPayload = decision === "apply_merge"
    ? (!targetExists ? { ...baseDefaults, ...(mergedPayload ?? {}) } : (mergedPayload ?? {}))
    : { ...baseDefaults, ...proposedRaw };

  if (decision === "apply_merge" && !mergedPayload) {
    throw new ValidationError("Informe os campos combinados para aplicar a mesclagem");
  }

  if (conflict.commandType === "song.delete" && decision === "apply_proposal") {
    return { type: "song.delete", id: targetId };
  }
  if (conflict.commandType === "song.tags.batch" && decision === "apply_proposal") {
    return {
      type: "song.tags.batch",
      payload: {
        songIds: Array.isArray(rawPayload.songIds) ? (rawPayload.songIds as string[]) : [targetId],
        tagIds: Array.isArray(rawPayload.tagIds) ? (rawPayload.tagIds as string[]) : [],
        newTags: Array.isArray(rawPayload.newTags) ? (rawPayload.newTags as string[]) : [],
        operation: rawPayload.operation === "remove" ? "remove" : "add",
      },
    };
  }
  if (conflict.commandType === "schedule.delete" && decision === "apply_proposal") {
    return { type: "schedule.delete", id: targetId };
  }

  if (conflict.resourceType === "artist") {
    const payload = {
      name: typeof rawPayload.name === "string" ? rawPayload.name : "",
      imageUrl: (rawPayload.imageUrl as string | null | undefined) ?? null,
    };
    const isCreate = !targetExists || conflict.commandType === "artist.create";
    if (isCreate && !targetExists) {
      isParsedMergePayloadValid("artist", payload, true);
      return { type: "artist.create", id: targetId, payload: payload as any };
    }
    isParsedMergePayloadValid("artist", payload, false);
    return { type: "artist.update", id: targetId, payload: payload as any };
  }

  if (conflict.resourceType === "song") {
    const payload = {
      title: rawPayload.title,
      artistId: rawPayload.artistId,
      composer: rawPayload.composer ?? null,
      originalKey: rawPayload.originalKey,
      content: rawPayload.content,
      comments: rawPayload.comments ?? null,
      bpm: rawPayload.bpm ?? null,
      cifraUrl: rawPayload.cifraUrl ?? null,
      letraUrl: rawPayload.letraUrl ?? null,
      audioUrl: rawPayload.audioUrl ?? null,
      videoUrl: rawPayload.videoUrl ?? null,
      tags: Array.isArray(rawPayload.tags) ? rawPayload.tags : undefined,
    };
    if (!targetExists) {
      const validated = isParsedMergePayloadValid("song", payload, true);
      return { type: "song.create", id: targetId, payload: validated as any };
    }
    const validated = isParsedMergePayloadValid("song", payload, false);
    return { type: "song.update", id: targetId, payload: validated as any };
  }

  if (conflict.resourceType === "schedule") {
    if (conflict.commandType === "schedule.assignment.respond" && decision === "apply_proposal") {
      return {
        type: "schedule.assignment.respond",
        scheduleId: targetId,
        assignmentId: String(rawPayload.assignmentId ?? ""),
        payload: {
          status: rawPayload.status as "PENDING" | "ACCEPTED" | "DECLINED",
          declineReason: typeof rawPayload.declineReason === "string" ? rawPayload.declineReason : undefined,
          requestSubstitute: Boolean(rawPayload.requestSubstitute),
        },
      };
    }
    if (conflict.commandType === "schedule.substitution.resolve" && decision === "apply_proposal") {
      return {
        type: "schedule.substitution.resolve",
        scheduleId: targetId,
        assignmentId: String(rawPayload.assignmentId ?? ""),
        payload: {
          note: typeof rawPayload.note === "string" ? rawPayload.note : undefined,
        },
      };
    }
    const payload = {
      title: rawPayload.title,
      date: rawPayload.date,
      comments: rawPayload.comments ?? null,
      ministryId: rawPayload.ministryId,
      worshipPeriod: rawPayload.worshipPeriod ?? undefined,
      songIds: Array.isArray(rawPayload.songIds) ? rawPayload.songIds : [],
      songDetails: Array.isArray(rawPayload.songDetails) ? rawPayload.songDetails : undefined,
      assignments: Array.isArray(rawPayload.assignments)
        ? rawPayload.assignments.map((entry: any) => ({ userId: entry.userId, role: entry.role }))
        : [],
    };
    if (!targetExists) {
      const validated = isParsedMergePayloadValid("schedule", payload, true);
      return { type: "schedule.create", id: targetId, payload: validated as any };
    }
    const validated = isParsedMergePayloadValid("schedule", payload, false);
    return { type: "schedule.update", id: targetId, payload: validated as any };
  }

  if (conflict.resourceType === "worshipOrder") {
    const payload = {
      morning: rawPayload.morning ?? null,
      evening: rawPayload.evening ?? null,
    };
    const validated = isParsedMergePayloadValid("worshipOrder", payload, false);
    return { type: "worshipOrder.save", date: targetId, payload: validated as any };
  }

  throw new ValidationError("Este tipo de conflito não suporta aplicação automática");
}

function presentConflictSummary(
  conflict: any,
  canResolve: boolean,
  canRecreate: boolean,
) {
  return {
    id: conflict.id,
    resourceType: conflict.resourceType,
    resourceId: conflict.resourceId,
    ministryId: conflict.ministryId,
    commandType: conflict.commandType,
    reason: conflict.reason,
    status: conflict.status,
    conflictRevision: conflict.conflictRevision,
    changedFields: conflict.changedFields,
    canResolve,
    canRecreate,
    author: conflict.author ?? null,
    resolvedBy: conflict.resolvedBy ?? null,
    resolutionDecision: conflict.resolutionDecision ?? null,
    resolutionNote: conflict.resolutionNote ?? null,
    resolvedAt: conflict.resolvedAt ?? null,
    createdAt: conflict.createdAt,
    updatedAt: conflict.updatedAt,
  };
}

export class SyncConflictService {
  async list(actor: SyncActor, query: SyncConflictsListInput) {
    const statusFilter =
      query.status === "OPEN"
        ? SyncConflictStatus.OPEN
        : query.status === "RESOLVED"
          ? { in: RESOLVED_STATUSES }
          : undefined;

    const rows = await prisma.syncConflict.findMany({
      where: {
        tenantId: actor.tenantId,
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(query.resourceType ? { resourceType: query.resourceType } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: query.limit * 2,
      include: {
        author: { select: { id: true, name: true } },
        resolvedBy: { select: { id: true, name: true } },
      },
    });

    const visible = [];
    for (const row of rows) {
      const access = await resolveConflictAccess(prisma, actor.tenantId, actor, row);
      if (!access.canView) continue;
      visible.push(presentConflictSummary(row, access.canResolve, access.canRecreate));
      if (visible.length >= query.limit) break;
    }

    return { items: visible };
  }

  async get(actor: SyncActor, conflictId: string) {
    const conflict = await prisma.syncConflict.findFirst({
      where: { id: conflictId, tenantId: actor.tenantId },
      include: {
        author: { select: { id: true, name: true } },
        resolvedBy: { select: { id: true, name: true } },
      },
    });
    if (!conflict) throw new NotFoundError("Revisão não encontrada");

    const access = await resolveConflictAccess(prisma, actor.tenantId, actor, conflict);
    if (!access.canView) throw new ForbiddenError("Usuário sem permissão para consultar esta revisão");

    const live = await loadLiveServerState(prisma, actor.tenantId, conflict);
    const liveServerSnapshot = live.serverSnapshot ?? (conflict.serverSnapshot as Record<string, unknown> | null);
    const changedFields = computeChangedFields(
      conflict.baseSnapshot as Record<string, unknown> | null,
      liveServerSnapshot,
      (conflict.proposedSnapshot as Record<string, unknown> | null) ?? {},
    );

    return {
      ...presentConflictSummary(conflict, access.canResolve, access.canRecreate),
      baseRevisions: conflict.baseRevisions,
      capturedServerRevisions: conflict.serverRevisions,
      currentServerRevisions: live.serverRevisions,
      targetExists: live.targetExists,
      baseSnapshot: conflict.baseSnapshot,
      serverSnapshot: liveServerSnapshot,
      proposedSnapshot: conflict.proposedSnapshot,
      changedFields: changedFields.length ? changedFields : conflict.changedFields,
    };
  }

  async resolve(actor: SyncActor, conflictId: string, input: SyncConflictResolveInput) {
    const existingResolution = await prisma.syncConflict.findFirst({
      where: { tenantId: actor.tenantId, resolutionId: input.resolutionId },
      select: { id: true },
    });
    if (existingResolution) {
      if (existingResolution.id !== conflictId) {
        throw new ConflictError("Identificador de resolução já utilizado em outra revisão", { code: "RESOLUTION_ID_CONFLICT" });
      }
      return this.get(actor, conflictId);
    }

    let invalidateTagCache = false;
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT "id" FROM "SyncConflict"
        WHERE "id" = ${conflictId} AND "tenantId" = ${actor.tenantId}
        FOR UPDATE
      `;

      const conflict = await tx.syncConflict.findFirst({
        where: { id: conflictId, tenantId: actor.tenantId },
      });
      if (!conflict) throw new NotFoundError("Revisão não encontrada");

      const access = await resolveConflictAccess(tx, actor.tenantId, actor, conflict);
      if (!access.canResolve) {
        throw new ForbiddenError("Usuário sem permissão para resolver esta revisão");
      }

      if (conflict.resolutionId === input.resolutionId) {
        return;
      }

      if (conflict.status !== SyncConflictStatus.OPEN || conflict.conflictRevision !== input.expectedConflictRevision) {
        throw new ConflictError("Esta revisão já foi resolvida ou alterada. Recarregue antes de continuar.", {
          code: "CONFLICT_STALE",
        });
      }

      const live = await loadLiveServerState(tx, actor.tenantId, conflict);
      if (!deepEqualNormalized(live.serverRevisions, input.expectedServerRevisions)) {
        throw new ConflictError("O registro foi alterado no servidor após a abertura desta revisão. Recarregue para comparar a versão vigente.", {
          code: "SERVER_REVISION_STALE",
          details: { currentServerRevisions: live.serverRevisions },
        });
      }

      if (input.decision === "keep_current") {
        await tx.syncConflict.update({
          where: { id: conflict.id },
          data: {
            status: SyncConflictStatus.RESOLVED_KEEP_CURRENT,
            resolvedById: actor.id,
            resolutionDecision: SyncResolutionDecision.KEEP_CURRENT,
            resolutionId: input.resolutionId,
            resolutionNote: input.note ?? null,
            resolvedAt: new Date(),
            conflictRevision: { increment: 1 },
          },
        });
        return;
      }

      if (!live.targetExists && conflict.commandType !== "song.delete" && conflict.commandType !== "schedule.delete") {
        if (!input.recreateDeleted) {
          throw new ValidationError("Este registro foi excluído. Confirme explicitamente a recriação para aplicar a alteração.");
        }
        if (!access.canRecreate) {
          throw new ForbiddenError("Usuário sem permissão para recriar este registro");
        }
      }

      const decisionKey = input.decision === "apply_merge" ? "apply_merge" : "apply_proposal";
      const isAlreadyDeletedTarget =
        !live.targetExists && (conflict.commandType === "song.delete" || conflict.commandType === "schedule.delete");

      let nextServerRevisions = live.serverRevisions;
      if (!isAlreadyDeletedTarget) {
        const deletedFallback = !live.targetExists
          ? await loadDeletedBaseSnapshot(tx, actor.tenantId, conflict.resourceType, live.targetId)
          : null;
        const command = buildResolutionCommand(
          conflict,
          live.targetId,
          live.targetExists,
          decisionKey,
          input.mergedPayload,
          deletedFallback,
        );

        const applied = await executeDomainCommand(tx, actor.tenantId, actor, access.permissions, command, {
          allowRecreate: Boolean(input.recreateDeleted),
        });
        invalidateTagCache = Boolean(applied.invalidateTagCache);
        nextServerRevisions = applied.revisions;
      }

      await tx.syncConflict.update({
        where: { id: conflict.id },
        data: {
          status:
            decisionKey === "apply_merge"
              ? SyncConflictStatus.RESOLVED_MERGE
              : SyncConflictStatus.RESOLVED_APPLY_PROPOSAL,
          serverRevisions: nextServerRevisions as Prisma.InputJsonValue,
          resolvedById: actor.id,
          resolutionDecision:
            decisionKey === "apply_merge"
              ? SyncResolutionDecision.APPLY_MERGE
              : SyncResolutionDecision.APPLY_PROPOSAL,
          resolutionId: input.resolutionId,
          resolutionNote: input.note ?? null,
          resolvedAt: new Date(),
          conflictRevision: { increment: 1 },
        },
      });
    }, { timeout: 20_000 });

    if (invalidateTagCache) {
      SongRepository.invalidateTagCountsCache(actor.tenantId);
    }
    return this.get(actor, conflictId);
  }
}
