import crypto from "node:crypto";
import {
  NotificationType,
  Prisma,
  SyncConflictReason,
  SyncOperationStatus,
} from "@prisma/client";
import { ZodError } from "zod";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../../errors/AppError";
import { enqueueDomainEvent } from "../../events/domainEvents";
import { logger } from "../../observability/logger";
import { SongRepository } from "../../repositories/songRepository";
import { prisma } from "../../repositories/prismaClient";
import { cleanCatalogText, normalizeCatalogText } from "../../utils/catalogNormalization";
import { normalizeChordText } from "../../utils/chordText";
import { prepareSongTags, sortSongTagNames } from "../../constants/songTags";
import type { SyncCommandInput, SyncOperationInput, SyncOperationsBatchInput } from "../../validators/sync.schema";
import { listEligibleConflictReviewers } from "./conflictEligibility";
import { syncExpirationDates, type SyncActor } from "./syncCursor";
import {
  authorizeSyncCommand,
  computeChangedFields,
  deepEqualNormalized,
  executeDomainCommand,
  loadArtistSnapshot,
  loadScheduleSnapshot,
  loadSongSnapshot,
  loadWorshipOrderSnapshot,
  lookupBaseRevision,
  normalizeCanonicalValue,
  normalizeScheduleProposal,
  normalizeSongProposal,
} from "./syncDomainApply";
import { formatRevision } from "./syncJournal";

export type SyncOperationResult =
  | { status: "applied"; operationId: string; revisions: Record<string, string> }
  | { status: "conflict"; operationId: string; conflictId: string }
  | { status: "blocked"; operationId: string; code: "permission" | "dependency" }
  | { status: "invalid"; operationId: string; code: string }
  | { status: "retry"; operationId: string };

type InspectionOutcome =
  | { kind: "ready" }
  | { kind: "already_reflected"; revisions: Record<string, string> }
  | {
      kind: "conflict";
      reason: SyncConflictReason;
      resourceType: string;
      resourceId: string;
      ministryId: string | null;
      serverRevisions: Record<string, string>;
      serverSnapshot: Record<string, unknown> | null;
      proposedSnapshot: Record<string, unknown>;
    };

function hashOperation(op: SyncOperationInput): string {
  return crypto
    .createHash("sha256")
    .update(
      JSON.stringify(
        normalizeCanonicalValue({
          command: op.command,
          baseRevisions: op.baseRevisions,
          dependsOn: op.dependsOn,
        }),
      ),
      "utf8",
    )
    .digest("hex");
}

function commandTarget(command: SyncCommandInput): { resourceType: string; resourceId: string } {
  switch (command.type) {
    case "artist.create":
    case "artist.update":
      return { resourceType: "artist", resourceId: command.id };
    case "song.create":
    case "song.update":
    case "song.delete":
    case "song.tag.change":
      return { resourceType: "song", resourceId: command.id };
    case "song.tags.batch":
      return { resourceType: "song", resourceId: command.payload.songIds[0] };
    case "schedule.create":
    case "schedule.update":
    case "schedule.delete":
      return { resourceType: "schedule", resourceId: command.id };
    case "schedule.assignment.respond":
    case "schedule.substitution.resolve":
      return { resourceType: "schedule", resourceId: command.scheduleId };
    case "worshipOrder.save":
      return { resourceType: "worshipOrder", resourceId: command.date };
  }
}

async function inspectOperationState(
  tx: any,
  tenantId: string,
  op: SyncOperationInput,
): Promise<InspectionOutcome> {
  const { command, baseRevisions } = op;

  switch (command.type) {
    case "artist.create": {
      const name = cleanCatalogText(command.payload.name);
      const normalizedName = normalizeCatalogText(name);
      const existingById = await loadArtistSnapshot(tx, tenantId, command.id);
      if (existingById) {
        if (deepEqualNormalized({ name: existingById.name, imageUrl: existingById.imageUrl }, { name, imageUrl: command.payload.imageUrl ?? null })) {
          return { kind: "already_reflected", revisions: { [`artist:${command.id}`]: existingById.syncRevision } };
        }
        return {
          kind: "conflict",
          reason: SyncConflictReason.REVISION_MISMATCH,
          resourceType: "artist",
          resourceId: command.id,
          ministryId: null,
          serverRevisions: { [`artist:${command.id}`]: existingById.syncRevision },
          serverSnapshot: existingById,
          proposedSnapshot: { name, imageUrl: command.payload.imageUrl ?? null },
        };
      }
      const collision = await tx.artist.findFirst({
        where: { tenantId, normalizedName, isActive: true, deletedAt: null },
        select: { id: true },
      });
      if (collision) {
        const snapshot = await loadArtistSnapshot(tx, tenantId, collision.id);
        return {
          kind: "conflict",
          reason: SyncConflictReason.UNIQUE_COLLISION,
          resourceType: "artist",
          resourceId: command.id,
          ministryId: null,
          serverRevisions: snapshot ? { [`artist:${collision.id}`]: snapshot.syncRevision } : {},
          serverSnapshot: snapshot,
          proposedSnapshot: { name, imageUrl: command.payload.imageUrl ?? null },
        };
      }
      return { kind: "ready" };
    }

    case "artist.update": {
      const server = await loadArtistSnapshot(tx, tenantId, command.id);
      const fallback = server ?? (op.baseSnapshot as Record<string, unknown> | undefined) ?? await loadArtistSnapshot(tx, tenantId, command.id, { includeInactive: true });
      const proposed = {
        name: command.payload.name !== undefined ? cleanCatalogText(command.payload.name) : String(fallback?.name ?? ""),
        imageUrl: command.payload.imageUrl !== undefined ? command.payload.imageUrl : (fallback?.imageUrl as string | null | undefined) ?? null,
      };
      if (!server) {
        return {
          kind: "conflict",
          reason: SyncConflictReason.TARGET_DELETED,
          resourceType: "artist",
          resourceId: command.id,
          ministryId: null,
          serverRevisions: {},
          serverSnapshot: null,
          proposedSnapshot: proposed,
        };
      }
      const baseRev = lookupBaseRevision(baseRevisions, "artist", command.id) ?? "0";
      if (server.syncRevision !== baseRev) {
        if (deepEqualNormalized({ name: server.name, imageUrl: server.imageUrl }, proposed)) {
          return { kind: "already_reflected", revisions: { [`artist:${command.id}`]: server.syncRevision } };
        }
        return {
          kind: "conflict",
          reason: SyncConflictReason.REVISION_MISMATCH,
          resourceType: "artist",
          resourceId: command.id,
          ministryId: null,
          serverRevisions: { [`artist:${command.id}`]: server.syncRevision },
          serverSnapshot: server,
          proposedSnapshot: proposed,
        };
      }
      const nextNormalized = normalizeCatalogText(proposed.name);
      const collision = await tx.artist.findFirst({
        where: { tenantId, normalizedName: nextNormalized, id: { not: command.id }, isActive: true, deletedAt: null },
        select: { id: true },
      });
      if (collision) {
        const collisionSnapshot = await loadArtistSnapshot(tx, tenantId, collision.id);
        return {
          kind: "conflict",
          reason: SyncConflictReason.UNIQUE_COLLISION,
          resourceType: "artist",
          resourceId: command.id,
          ministryId: null,
          serverRevisions: { [`artist:${command.id}`]: server.syncRevision, [`artist:${collision.id}`]: collisionSnapshot?.syncRevision ?? "1" },
          serverSnapshot: collisionSnapshot ?? server,
          proposedSnapshot: proposed,
        };
      }
      return { kind: "ready" };
    }

    case "song.create": {
      const title = cleanCatalogText(command.payload.title);
      const normalizedTitle = normalizeCatalogText(title);
      const proposed = normalizeSongProposal(command);
      const rawById = await tx.song.findFirst({
        where: { id: command.id, tenantId },
        select: { id: true, isActive: true, deletedAt: true, syncRevision: true },
      });
      if (rawById) {
        const activeSong = await loadSongSnapshot(tx, tenantId, command.id);
        if (!activeSong) {
          return {
            kind: "conflict",
            reason: SyncConflictReason.TARGET_DELETED,
            resourceType: "song",
            resourceId: command.id,
            ministryId: null,
            serverRevisions: { [`song:${command.id}`]: formatRevision(rawById.syncRevision) },
            serverSnapshot: null,
            proposedSnapshot: proposed,
          };
        }
        const serverComparable = normalizeSongProposal(
          { type: "song.create", id: command.id, payload: activeSong as any },
          activeSong,
        );
        if (deepEqualNormalized(serverComparable, proposed)) {
          return { kind: "already_reflected", revisions: { [`song:${command.id}`]: activeSong.syncRevision } };
        }
        return {
          kind: "conflict",
          reason: SyncConflictReason.REVISION_MISMATCH,
          resourceType: "song",
          resourceId: command.id,
          ministryId: null,
          serverRevisions: { [`song:${command.id}`]: activeSong.syncRevision },
          serverSnapshot: activeSong,
          proposedSnapshot: proposed,
        };
      }

      const collision = await tx.song.findFirst({
        where: { tenantId, artistId: command.payload.artistId, normalizedTitle },
        select: { id: true, isActive: true, deletedAt: true, syncRevision: true },
      });
      if (collision) {
        const collisionSnapshot = await loadSongSnapshot(tx, tenantId, collision.id);
        return {
          kind: "conflict",
          reason: SyncConflictReason.UNIQUE_COLLISION,
          resourceType: "song",
          resourceId: command.id,
          ministryId: null,
          serverRevisions: { [`song:${collision.id}`]: formatRevision(collision.syncRevision) },
          serverSnapshot: collisionSnapshot,
          proposedSnapshot: proposed,
        };
      }
      return { kind: "ready" };
    }

    case "song.update": {
      const server = await loadSongSnapshot(tx, tenantId, command.id);
      const fallback = server ?? (op.baseSnapshot as Record<string, unknown> | undefined) ?? await loadSongSnapshot(tx, tenantId, command.id, { includeInactive: true });
      const proposed = normalizeSongProposal(command, fallback);
      if (!server) {
        return {
          kind: "conflict",
          reason: SyncConflictReason.TARGET_DELETED,
          resourceType: "song",
          resourceId: command.id,
          ministryId: null,
          serverRevisions: {},
          serverSnapshot: null,
          proposedSnapshot: proposed,
        };
      }
      const baseRev = lookupBaseRevision(baseRevisions, "song", command.id) ?? "0";
      const serverComparable = normalizeSongProposal(
        { type: "song.create", id: command.id, payload: server as any },
        server,
      );
      if (server.syncRevision !== baseRev) {
        if (deepEqualNormalized(serverComparable, proposed)) {
          return { kind: "already_reflected", revisions: { [`song:${command.id}`]: server.syncRevision } };
        }
        return {
          kind: "conflict",
          reason: SyncConflictReason.REVISION_MISMATCH,
          resourceType: "song",
          resourceId: command.id,
          ministryId: null,
          serverRevisions: { [`song:${command.id}`]: server.syncRevision },
          serverSnapshot: server,
          proposedSnapshot: proposed,
        };
      }
      const nextArtistId = String(proposed.artistId);
      const nextNormalizedTitle = normalizeCatalogText(String(proposed.title));
      const collision = await tx.song.findFirst({
        where: { tenantId, artistId: nextArtistId, normalizedTitle: nextNormalizedTitle, id: { not: command.id } },
        select: { id: true, syncRevision: true },
      });
      if (collision) {
        const collisionSnapshot = await loadSongSnapshot(tx, tenantId, collision.id);
        return {
          kind: "conflict",
          reason: SyncConflictReason.UNIQUE_COLLISION,
          resourceType: "song",
          resourceId: command.id,
          ministryId: null,
          serverRevisions: {
            [`song:${command.id}`]: server.syncRevision,
            [`song:${collision.id}`]: formatRevision(collision.syncRevision),
          },
          serverSnapshot: collisionSnapshot ?? server,
          proposedSnapshot: proposed,
        };
      }
      return { kind: "ready" };
    }

    case "song.delete": {
      const raw = await tx.song.findFirst({
        where: { id: command.id, tenantId },
        select: { id: true, isActive: true, deletedAt: true, syncRevision: true },
      });
      if (!raw || !raw.isActive || raw.deletedAt) {
        return {
          kind: "already_reflected",
          revisions: { [`song:${command.id}`]: formatRevision(raw?.syncRevision ?? 1) },
        };
      }
      const baseRev = lookupBaseRevision(baseRevisions, "song", command.id) ?? "0";
      const currentRev = formatRevision(raw.syncRevision);
      if (currentRev !== baseRev) {
        const server = await loadSongSnapshot(tx, tenantId, command.id);
        return {
          kind: "conflict",
          reason: SyncConflictReason.REVISION_MISMATCH,
          resourceType: "song",
          resourceId: command.id,
          ministryId: null,
          serverRevisions: { [`song:${command.id}`]: currentRev },
          serverSnapshot: server,
          proposedSnapshot: { deleted: true },
        };
      }
      return { kind: "ready" };
    }

    case "song.tag.change": {
      const server = await loadSongSnapshot(tx, tenantId, command.id);
      const prepared = prepareSongTags([command.payload.name])[0];
      if (!server) {
        return {
          kind: "conflict",
          reason: SyncConflictReason.TARGET_DELETED,
          resourceType: "song",
          resourceId: command.id,
          ministryId: null,
          serverRevisions: {},
          serverSnapshot: null,
          proposedSnapshot: { operation: command.payload.operation, tag: prepared?.name ?? command.payload.name },
        };
      }
      const baseRev = lookupBaseRevision(baseRevisions, "song", command.id) ?? "0";
      const hasTag = server.tags.some((t) => normalizeCatalogText(t) === prepared?.normalizedName);
      const nextTags = command.payload.operation === "add"
        ? sortSongTagNames(Array.from(new Set([...server.tags, prepared?.name ?? command.payload.name])))
        : server.tags.filter((t) => normalizeCatalogText(t) !== prepared?.normalizedName);
      if (server.syncRevision !== baseRev) {
        const reflected = command.payload.operation === "add" ? hasTag : !hasTag;
        if (reflected) {
          return { kind: "already_reflected", revisions: { [`song:${command.id}`]: server.syncRevision } };
        }
        return {
          kind: "conflict",
          reason: SyncConflictReason.REVISION_MISMATCH,
          resourceType: "song",
          resourceId: command.id,
          ministryId: null,
          serverRevisions: { [`song:${command.id}`]: server.syncRevision },
          serverSnapshot: server,
          proposedSnapshot: { ...server, tags: nextTags },
        };
      }
      return { kind: "ready" };
    }

    case "song.tags.batch": {
      const serverSongs: Array<Awaited<ReturnType<typeof loadSongSnapshot>>> = [];
      for (const id of command.payload.songIds) {
        serverSongs.push(await loadSongSnapshot(tx, tenantId, id));
      }
      const missingIndex = serverSongs.findIndex((s) => !s);
      if (missingIndex >= 0) {
        return {
          kind: "conflict",
          reason: SyncConflictReason.TARGET_DELETED,
          resourceType: "song",
          resourceId: command.payload.songIds[missingIndex],
          ministryId: null,
          serverRevisions: {},
          serverSnapshot: null,
          proposedSnapshot: { songIds: command.payload.songIds, operation: command.payload.operation },
        };
      }
      const songs = serverSongs.filter((s): s is NonNullable<typeof s> => Boolean(s));
      const mismatches = songs.filter((s) => (lookupBaseRevision(baseRevisions, "song", s.id) ?? "0") !== s.syncRevision);
      if (mismatches.length > 0) {
        const serverRevisions = Object.fromEntries(songs.map((s) => [`song:${s.id}`, s.syncRevision]));
        return {
          kind: "conflict",
          reason: SyncConflictReason.REVISION_MISMATCH,
          resourceType: "song",
          resourceId: mismatches[0].id,
          ministryId: null,
          serverRevisions,
          serverSnapshot: mismatches[0],
          proposedSnapshot: {
            ...mismatches[0],
            songIds: command.payload.songIds,
            operation: command.payload.operation,
            tagIds: command.payload.tagIds,
            newTags: command.payload.newTags,
          },
        };
      }
      return { kind: "ready" };
    }

    case "schedule.create": {
      const proposed = normalizeScheduleProposal(command);
      const rawById = await tx.schedule.findFirst({
        where: { id: command.id, tenantId },
        select: { id: true, isActive: true, deletedAt: true, syncRevision: true, ministryId: true },
      });
      if (rawById) {
        const server = await loadScheduleSnapshot(tx, tenantId, command.id);
        if (!server) {
          return {
            kind: "conflict",
            reason: SyncConflictReason.TARGET_DELETED,
            resourceType: "schedule",
            resourceId: command.id,
            ministryId: rawById.ministryId,
            serverRevisions: { [`schedule:${command.id}`]: formatRevision(rawById.syncRevision) },
            serverSnapshot: null,
            proposedSnapshot: proposed,
          };
        }
        if (
          deepEqualNormalized(
            {
              title: server.title,
              date: server.date,
              comments: server.comments,
              ministryId: server.ministryId,
              worshipPeriod: server.worshipPeriod,
              songIds: server.songIds,
            },
            {
              title: proposed.title,
              date: proposed.date,
              comments: proposed.comments,
              ministryId: proposed.ministryId,
              worshipPeriod: proposed.worshipPeriod,
              songIds: proposed.songIds,
            },
          )
        ) {
          return { kind: "already_reflected", revisions: { [`schedule:${command.id}`]: server.syncRevision } };
        }
        return {
          kind: "conflict",
          reason: SyncConflictReason.REVISION_MISMATCH,
          resourceType: "schedule",
          resourceId: command.id,
          ministryId: server.ministryId,
          serverRevisions: { [`schedule:${command.id}`]: server.syncRevision },
          serverSnapshot: server,
          proposedSnapshot: proposed,
        };
      }
      if (command.payload.worshipPeriod) {
        const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(command.payload.date);
        const existingOrder = await tx.worshipOrder.findFirst({
          where: { tenantId, date: day },
          select: { id: true, morningScheduleId: true, eveningScheduleId: true, syncRevision: true },
        });
        const slot = command.payload.worshipPeriod === "MORNING" ? existingOrder?.morningScheduleId : existingOrder?.eveningScheduleId;
        if (slot && slot !== command.id) {
          const snapshot = await loadWorshipOrderSnapshot(tx, tenantId, day);
          return {
            kind: "conflict",
            reason: SyncConflictReason.UNIQUE_COLLISION,
            resourceType: "schedule",
            resourceId: command.id,
            ministryId: command.payload.ministryId,
            serverRevisions: { [`worshipOrder:${day}`]: formatRevision(existingOrder?.syncRevision ?? 1) },
            serverSnapshot: snapshot,
            proposedSnapshot: proposed,
          };
        }
      }
      return { kind: "ready" };
    }

    case "schedule.update": {
      const server = await loadScheduleSnapshot(tx, tenantId, command.id);
      const proposed = normalizeScheduleProposal(command);
      if (!server) {
        return {
          kind: "conflict",
          reason: SyncConflictReason.TARGET_DELETED,
          resourceType: "schedule",
          resourceId: command.id,
          ministryId: command.payload.ministryId,
          serverRevisions: {},
          serverSnapshot: null,
          proposedSnapshot: proposed,
        };
      }
      const baseRev = lookupBaseRevision(baseRevisions, "schedule", command.id) ?? "0";
      const serverComparable = {
        title: server.title,
        date: server.date,
        comments: server.comments,
        ministryId: server.ministryId,
        worshipPeriod: server.worshipPeriod,
        songIds: server.songIds,
        songDetails: server.songDetails,
        assignments: server.assignments.map((a: { userId: string; role: string }) => ({ userId: a.userId, role: a.role })),
      };
      if (server.syncRevision !== baseRev) {
        if (deepEqualNormalized(serverComparable, proposed)) {
          return { kind: "already_reflected", revisions: { [`schedule:${command.id}`]: server.syncRevision } };
        }
        return {
          kind: "conflict",
          reason: SyncConflictReason.REVISION_MISMATCH,
          resourceType: "schedule",
          resourceId: command.id,
          ministryId: server.ministryId,
          serverRevisions: { [`schedule:${command.id}`]: server.syncRevision },
          serverSnapshot: server,
          proposedSnapshot: proposed,
        };
      }
      if (command.payload.worshipPeriod) {
        const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(command.payload.date);
        const existingOrder = await tx.worshipOrder.findFirst({
          where: { tenantId, date: day },
          select: { morningScheduleId: true, eveningScheduleId: true, syncRevision: true },
        });
        const slot = command.payload.worshipPeriod === "MORNING" ? existingOrder?.morningScheduleId : existingOrder?.eveningScheduleId;
        if (slot && slot !== command.id) {
          const snapshot = await loadWorshipOrderSnapshot(tx, tenantId, day);
          return {
            kind: "conflict",
            reason: SyncConflictReason.UNIQUE_COLLISION,
            resourceType: "schedule",
            resourceId: command.id,
            ministryId: server.ministryId,
            serverRevisions: {
              [`schedule:${command.id}`]: server.syncRevision,
              [`worshipOrder:${day}`]: formatRevision(existingOrder?.syncRevision ?? 1),
            },
            serverSnapshot: snapshot,
            proposedSnapshot: proposed,
          };
        }
      }
      return { kind: "ready" };
    }

    case "schedule.delete": {
      const raw = await tx.schedule.findFirst({
        where: { id: command.id, tenantId },
        select: { id: true, ministryId: true, isActive: true, deletedAt: true, syncRevision: true },
      });
      if (!raw || !raw.isActive || raw.deletedAt) {
        return {
          kind: "already_reflected",
          revisions: { [`schedule:${command.id}`]: formatRevision(raw?.syncRevision ?? 1) },
        };
      }
      const baseRev = lookupBaseRevision(baseRevisions, "schedule", command.id) ?? "0";
      const currentRev = formatRevision(raw.syncRevision);
      if (currentRev !== baseRev) {
        const server = await loadScheduleSnapshot(tx, tenantId, command.id);
        return {
          kind: "conflict",
          reason: SyncConflictReason.REVISION_MISMATCH,
          resourceType: "schedule",
          resourceId: command.id,
          ministryId: raw.ministryId,
          serverRevisions: { [`schedule:${command.id}`]: currentRev },
          serverSnapshot: server,
          proposedSnapshot: { deleted: true },
        };
      }
      return { kind: "ready" };
    }

    case "schedule.assignment.respond": {
      const assignment = await tx.scheduleAssignment.findFirst({
        where: {
          id: command.assignmentId,
          scheduleId: command.scheduleId,
          tenantId,
          isActive: true,
          deletedAt: null,
          schedule: { tenantId, isActive: true, deletedAt: null },
        },
        include: { schedule: { select: { ministryId: true, syncRevision: true } } },
      });
      const proposed = {
        assignmentId: command.assignmentId,
        status: command.payload.status,
        declineReason: command.payload.status === "DECLINED" ? command.payload.declineReason ?? null : null,
        requestSubstitute: Boolean(command.payload.requestSubstitute),
      };
      if (!assignment) {
        return {
          kind: "conflict",
          reason: SyncConflictReason.TARGET_DELETED,
          resourceType: "schedule",
          resourceId: command.scheduleId,
          ministryId: null,
          serverRevisions: {},
          serverSnapshot: null,
          proposedSnapshot: proposed,
        };
      }
      const baseAssignmentRev = lookupBaseRevision(baseRevisions, "assignment", command.assignmentId);
      const baseScheduleRev = lookupBaseRevision(baseRevisions, "schedule", command.scheduleId);
      const currentAssignmentRev = formatRevision(assignment.syncRevision);
      const currentScheduleRev = formatRevision(assignment.schedule.syncRevision);
      const revMismatch = baseAssignmentRev !== undefined
        ? currentAssignmentRev !== baseAssignmentRev
        : (baseScheduleRev ?? "0") !== currentScheduleRev;

      if (
        assignment.status === command.payload.status &&
        (assignment.declineReason ?? null) === proposed.declineReason
      ) {
        return {
          kind: "already_reflected",
          revisions: {
            [`assignment:${assignment.id}`]: currentAssignmentRev,
            [`schedule:${command.scheduleId}`]: currentScheduleRev,
          },
        };
      }

      if (revMismatch) {
        const server = await loadScheduleSnapshot(tx, tenantId, command.scheduleId);
        return {
          kind: "conflict",
          reason: SyncConflictReason.REVISION_MISMATCH,
          resourceType: "schedule",
          resourceId: command.scheduleId,
          ministryId: assignment.schedule.ministryId,
          serverRevisions: {
            [`assignment:${assignment.id}`]: currentAssignmentRev,
            [`schedule:${command.scheduleId}`]: currentScheduleRev,
          },
          serverSnapshot: server,
          proposedSnapshot: proposed,
        };
      }
      return { kind: "ready" };
    }

    case "schedule.substitution.resolve": {
      const assignment = await tx.scheduleAssignment.findFirst({
        where: {
          id: command.assignmentId,
          scheduleId: command.scheduleId,
          tenantId,
          isActive: true,
          deletedAt: null,
          schedule: { tenantId, isActive: true, deletedAt: null },
        },
        include: { schedule: { select: { ministryId: true, syncRevision: true } } },
      });
      const proposed = { assignmentId: command.assignmentId, note: command.payload.note ?? null, resolved: true };
      if (!assignment) {
        return {
          kind: "conflict",
          reason: SyncConflictReason.TARGET_DELETED,
          resourceType: "schedule",
          resourceId: command.scheduleId,
          ministryId: null,
          serverRevisions: {},
          serverSnapshot: null,
          proposedSnapshot: proposed,
        };
      }
      if (assignment.substituteResolvedAt) {
        return {
          kind: "already_reflected",
          revisions: {
            [`assignment:${assignment.id}`]: formatRevision(assignment.syncRevision),
            [`schedule:${command.scheduleId}`]: formatRevision(assignment.schedule.syncRevision),
          },
        };
      }
      const baseAssignmentRev = lookupBaseRevision(baseRevisions, "assignment", command.assignmentId);
      const currentAssignmentRev = formatRevision(assignment.syncRevision);
      if (baseAssignmentRev !== undefined && baseAssignmentRev !== currentAssignmentRev) {
        const server = await loadScheduleSnapshot(tx, tenantId, command.scheduleId);
        return {
          kind: "conflict",
          reason: SyncConflictReason.REVISION_MISMATCH,
          resourceType: "schedule",
          resourceId: command.scheduleId,
          ministryId: assignment.schedule.ministryId,
          serverRevisions: {
            [`assignment:${assignment.id}`]: currentAssignmentRev,
            [`schedule:${command.scheduleId}`]: formatRevision(assignment.schedule.syncRevision),
          },
          serverSnapshot: server,
          proposedSnapshot: proposed,
        };
      }
      return { kind: "ready" };
    }

    case "worshipOrder.save": {
      const serverOrder = await loadWorshipOrderSnapshot(tx, tenantId, command.date);
      const proposed = {
        date: command.date,
        morning: command.payload.morning ?? null,
        evening: command.payload.evening ?? null,
      };
      const serverRevisions: Record<string, string> = {};
      if (serverOrder) serverRevisions[`worshipOrder:${command.date}`] = serverOrder.syncRevision;

      let deletedTarget = false;
      let mismatch = false;
      for (const periodKey of ["morning", "evening"] as const) {
        const period = command.payload[periodKey];
        if (!period) continue;
        const sched = await loadScheduleSnapshot(tx, tenantId, period.scheduleId);
        if (!sched) {
          deletedTarget = true;
        } else {
          serverRevisions[`schedule:${sched.id}`] = sched.syncRevision;
          const expectedSchedRev = lookupBaseRevision(baseRevisions, "schedule", period.scheduleId) ?? "0";
          if (sched.syncRevision !== expectedSchedRev) mismatch = true;
        }
      }

      if (deletedTarget) {
        return {
          kind: "conflict",
          reason: SyncConflictReason.TARGET_DELETED,
          resourceType: "worshipOrder",
          resourceId: command.date,
          ministryId: null,
          serverRevisions,
          serverSnapshot: serverOrder,
          proposedSnapshot: proposed,
        };
      }

      if (serverOrder) {
        const expectedOrderRev = lookupBaseRevision(baseRevisions, "worshipOrder", command.date);
        if (expectedOrderRev !== serverOrder.syncRevision) mismatch = true;
      }

      if (mismatch) {
        if (
          serverOrder &&
          deepEqualNormalized(
            { date: serverOrder.date, morning: serverOrder.morning, evening: serverOrder.evening },
            proposed,
          )
        ) {
          return { kind: "already_reflected", revisions: serverRevisions };
        }
        return {
          kind: "conflict",
          reason: SyncConflictReason.REVISION_MISMATCH,
          resourceType: "worshipOrder",
          resourceId: command.date,
          ministryId: null,
          serverRevisions,
          serverSnapshot: serverOrder,
          proposedSnapshot: proposed,
        };
      }

      return { kind: "ready" };
    }
  }
}

export class SyncOperationsService {
  async applyBatch(actor: SyncActor, input: SyncOperationsBatchInput): Promise<{ results: SyncOperationResult[] }> {
    const results: SyncOperationResult[] = [];
    for (const operation of input.operations) {
      results.push(await this.processOperation(actor, operation));
    }

    const counts = results.reduce(
      (acc, item) => {
        acc[item.status] += 1;
        return acc;
      },
      { applied: 0, conflict: 0, blocked: 0, invalid: 0, retry: 0 },
    );
    logger.info("sync_operations_batch", {
      category: "observability",
      component: "sync",
      tenantId: actor.tenantId,
      total: results.length,
      ...counts,
    });

    return { results };
  }

  private async processOperation(actor: SyncActor, op: SyncOperationInput): Promise<SyncOperationResult> {
    const tenantId = actor.tenantId;
    const commandHash = hashOperation(op);
    const { resourceType, resourceId } = commandTarget(op.command);
    const { receiptExpiresAt } = syncExpirationDates();

    try {
      const existingReceipt = await prisma.syncOperationReceipt.findFirst({
        where: { tenantId, userId: actor.id, operationId: op.operationId },
      });

      if (existingReceipt) {
        if (existingReceipt.commandHash !== commandHash) {
          return { status: "invalid", operationId: op.operationId, code: "OPERATION_ID_MISMATCH" };
        }
        const auth = await authorizeSyncCommand(prisma, tenantId, actor, op.command);
        if (!auth.allowed) {
          return { status: "blocked", operationId: op.operationId, code: "permission" };
        }
        if (existingReceipt.status === SyncOperationStatus.APPLIED) {
          return {
            status: "applied",
            operationId: op.operationId,
            revisions: (existingReceipt.resultRevisions as Record<string, string> | null) ?? {},
          };
        }
        if (existingReceipt.status === SyncOperationStatus.CONFLICT && existingReceipt.conflictId) {
          return {
            status: "conflict",
            operationId: op.operationId,
            conflictId: existingReceipt.conflictId,
          };
        }
        return {
          status: "invalid",
          operationId: op.operationId,
          code: existingReceipt.errorCode ?? "INVALID_OPERATION",
        };
      }

      if (op.dependsOn.length > 0) {
        const uniqueDeps = Array.from(new Set(op.dependsOn));
        const appliedDeps = await prisma.syncOperationReceipt.count({
          where: {
            tenantId,
            userId: actor.id,
            operationId: { in: uniqueDeps },
            status: SyncOperationStatus.APPLIED,
          },
        });
        if (appliedDeps !== uniqueDeps.length) {
          return { status: "blocked", operationId: op.operationId, code: "dependency" };
        }
      }

      let invalidateTagCache = false;
      const result = await prisma.$transaction(
        async (tx) => {
          const raceReceipt = await tx.syncOperationReceipt.findFirst({
            where: { tenantId, userId: actor.id, operationId: op.operationId },
          });
          if (raceReceipt) {
            if (raceReceipt.commandHash !== commandHash) {
              return { status: "invalid", operationId: op.operationId, code: "OPERATION_ID_MISMATCH" } satisfies SyncOperationResult;
            }
            if (raceReceipt.status === SyncOperationStatus.APPLIED) {
              return {
                status: "applied",
                operationId: op.operationId,
                revisions: (raceReceipt.resultRevisions as Record<string, string> | null) ?? {},
              } satisfies SyncOperationResult;
            }
            if (raceReceipt.status === SyncOperationStatus.CONFLICT && raceReceipt.conflictId) {
              return { status: "conflict", operationId: op.operationId, conflictId: raceReceipt.conflictId } satisfies SyncOperationResult;
            }
          }

          const auth = await authorizeSyncCommand(tx, tenantId, actor, op.command);
          if (!auth.allowed) {
            return { status: "blocked", operationId: op.operationId, code: "permission" } satisfies SyncOperationResult;
          }

          const inspection = await inspectOperationState(tx, tenantId, op);
          if (inspection.kind === "already_reflected") {
            await tx.syncOperationReceipt.create({
              data: {
                tenantId,
                userId: actor.id,
                operationId: op.operationId,
                commandType: op.command.type,
                resourceType,
                resourceId,
                commandHash,
                status: SyncOperationStatus.APPLIED,
                resultRevisions: inspection.revisions as Prisma.InputJsonValue,
                expiresAt: receiptExpiresAt,
              },
            });
            return { status: "applied", operationId: op.operationId, revisions: inspection.revisions } satisfies SyncOperationResult;
          }

          if (inspection.kind === "conflict") {
            return this.persistConflict(tx, actor, op, commandHash, receiptExpiresAt, inspection);
          }

          const applied = await executeDomainCommand(tx, tenantId, actor, auth.permissions, op.command);
          invalidateTagCache = Boolean(applied.invalidateTagCache);
          await tx.syncOperationReceipt.create({
            data: {
              tenantId,
              userId: actor.id,
              operationId: op.operationId,
              commandType: op.command.type,
              resourceType,
              resourceId,
              commandHash,
              status: SyncOperationStatus.APPLIED,
              resultRevisions: applied.revisions as Prisma.InputJsonValue,
              expiresAt: receiptExpiresAt,
            },
          });
          return { status: "applied", operationId: op.operationId, revisions: applied.revisions } satisfies SyncOperationResult;
        },
        op.command.type === "worshipOrder.save"
          ? { isolationLevel: "Serializable", timeout: 20_000 }
          : { timeout: 20_000 },
      );

      if (invalidateTagCache) {
        SongRepository.invalidateTagCountsCache(tenantId);
      }
      return result;
    } catch (error) {
      if (error instanceof ForbiddenError) {
        return { status: "blocked", operationId: op.operationId, code: "permission" };
      }
      if (error instanceof ValidationError || error instanceof NotFoundError || error instanceof ZodError) {
        return {
          status: "invalid",
          operationId: op.operationId,
          code: error instanceof NotFoundError ? "NOT_FOUND" : "VALIDATION_ERROR",
        };
      }
      if (
        (error instanceof ConflictError && error.code === "UNIQUE_COLLISION") ||
        (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")
      ) {
        return this.recordCollisionFallback(actor, op, commandHash, receiptExpiresAt, resourceType, resourceId);
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
        return { status: "retry", operationId: op.operationId };
      }
      logger.warn("sync_operation_transient_failure", {
        category: "observability",
        component: "sync",
        tenantId,
        errorName: error instanceof Error ? error.name : "unknown",
      });
      return { status: "retry", operationId: op.operationId };
    }
  }

  private async persistConflict(
    tx: any,
    actor: SyncActor,
    op: SyncOperationInput,
    commandHash: string,
    receiptExpiresAt: Date,
    details: Extract<InspectionOutcome, { kind: "conflict" }>,
  ): Promise<SyncOperationResult> {
    const receipt = await tx.syncOperationReceipt.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.id,
        operationId: op.operationId,
        commandType: op.command.type,
        resourceType: details.resourceType,
        resourceId: details.resourceId,
        commandHash,
        status: SyncOperationStatus.CONFLICT,
        expiresAt: receiptExpiresAt,
      },
      select: { id: true },
    });

    const changedFields = computeChangedFields(op.baseSnapshot ?? null, details.serverSnapshot, details.proposedSnapshot);
    const conflict = await tx.syncConflict.create({
      data: {
        tenantId: actor.tenantId,
        receiptId: receipt.id,
        authorId: actor.id,
        resourceType: details.resourceType,
        resourceId: details.resourceId,
        ministryId: details.ministryId,
        commandType: op.command.type,
        reason: details.reason,
        baseRevisions: op.baseRevisions as Prisma.InputJsonValue,
        serverRevisions: details.serverRevisions as Prisma.InputJsonValue,
        baseSnapshot: (op.baseSnapshot ?? null) as Prisma.InputJsonValue,
        serverSnapshot: (details.serverSnapshot ?? null) as Prisma.InputJsonValue,
        proposedSnapshot: details.proposedSnapshot as Prisma.InputJsonValue,
        changedFields,
      },
      select: {
        id: true,
        authorId: true,
        resourceType: true,
        resourceId: true,
        ministryId: true,
        commandType: true,
      },
    });

    await tx.syncOperationReceipt.update({
      where: { id: receipt.id },
      data: { conflictId: conflict.id },
    });

    const reviewerIds = await listEligibleConflictReviewers(tx, actor.tenantId, conflict);
    if (reviewerIds.length > 0) {
      await enqueueDomainEvent(tx, {
        tenantId: actor.tenantId,
        actorId: actor.id,
        type: "sync.conflict.created",
        aggregateType: "SYNC_CONFLICT",
        aggregateId: conflict.id,
        notifications: reviewerIds.map((userId) => ({
          userId,
          type: NotificationType.SYNC_CONFLICT_REVIEW,
          title: "Revisão necessária",
          body: "Uma alteração offline precisa ser revisada.",
          payload: {
            conflictId: conflict.id,
            resourceType: conflict.resourceType,
            resourceId: conflict.resourceId,
          },
        })),
        payload: { conflictId: conflict.id },
      });
    }

    return {
      status: "conflict",
      operationId: op.operationId,
      conflictId: conflict.id,
    };
  }

  private async recordCollisionFallback(
    actor: SyncActor,
    op: SyncOperationInput,
    commandHash: string,
    receiptExpiresAt: Date,
    resourceType: string,
    resourceId: string,
  ): Promise<SyncOperationResult> {
    return prisma.$transaction(async (tx) => {
      const existing = await tx.syncOperationReceipt.findFirst({
        where: { tenantId: actor.tenantId, userId: actor.id, operationId: op.operationId },
      });
      if (existing?.conflictId) {
        return { status: "conflict", operationId: op.operationId, conflictId: existing.conflictId };
      }
      const payloadObj = "payload" in op.command && op.command.payload && typeof op.command.payload === "object"
        ? (op.command.payload as Record<string, unknown>)
        : {};
      return this.persistConflict(tx, actor, op, commandHash, receiptExpiresAt, {
        kind: "conflict",
        reason: SyncConflictReason.UNIQUE_COLLISION,
        resourceType,
        resourceId,
        ministryId: typeof payloadObj.ministryId === "string" ? payloadObj.ministryId : null,
        serverRevisions: {},
        serverSnapshot: null,
        proposedSnapshot: normalizeCanonicalValue(payloadObj) as Record<string, unknown>,
      });
    });
  }
}
