import { Prisma, Role, SyncChangeOperation } from "@prisma/client";
import { prepareSongTags, sortSongTagNames } from "../../constants/songTags";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../../errors/AppError";
import { SongRepository } from "../../repositories/songRepository";
import { applySongTagChanges, lockActiveSongs, replaceSongTags, resolveSongTags } from "../../repositories/songTagRepository";
import {
  normalizeScheduleAssignments,
  normalizeScheduleSongIds,
  scheduleAssignmentsChanged,
  scheduleSongsChanged,
} from "../../security/scheduleMutationPolicy";
import { cleanCatalogText, normalizeCatalogText } from "../../utils/catalogNormalization";
import { normalizeChordText } from "../../utils/chordText";
import { createArtistSchema, updateArtistSchema } from "../../validators/artist.schema";
import { CreateScheduleSchema, UpdateScheduleSchema } from "../../validators/schedule.validator";
import { createSongSchema, updateSongSchema } from "../../validators/song.schema";
import { worshipOrderSchema } from "../../validators/worshipOrder.schema";
import type { SyncCommandInput } from "../../validators/sync.schema";
import { effectivePermissionKeys } from "../permissionService";
import {
  enqueueAssignmentResponse,
  enqueueScheduleCancelled,
  enqueueScheduleCreated,
  enqueueScheduleUpdated,
  enqueueSubstitutionResolved,
  loadScheduleNotificationSnapshot,
} from "../scheduleNotificationService";
import { parseReadings } from "../worshipOrderItems";
import { formatRevision, recordSyncChanges, type SyncChangeEntry } from "./syncJournal";

export type SyncActorInfo = {
  id: string;
  role: Role;
  tenantId: string;
};

export function lookupBaseRevision(
  baseRevisions: Record<string, string>,
  kind: string,
  id: string,
): string | undefined {
  return baseRevisions[`${kind}:${id}`] ?? baseRevisions[id];
}

export function normalizeCanonicalValue(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(normalizeCanonicalValue);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = normalizeCanonicalValue(v);
    }
    return out;
  }
  return value;
}

export function deepEqualNormalized(a: unknown, b: unknown): boolean {
  return JSON.stringify(normalizeCanonicalValue(a)) === JSON.stringify(normalizeCanonicalValue(b));
}

export function computeChangedFields(
  baseSnapshot: Record<string, unknown> | null | undefined,
  serverSnapshot: Record<string, unknown> | null | undefined,
  proposedSnapshot: Record<string, unknown>,
): string[] {
  const keys = new Set<string>([
    ...Object.keys(proposedSnapshot),
    ...Object.keys(serverSnapshot ?? {}),
    ...Object.keys(baseSnapshot ?? {}),
  ]);
  const ignored = new Set(["id", "syncRevision", "updatedAt", "createdAt"]);
  const changed: string[] = [];
  for (const key of keys) {
    if (ignored.has(key)) continue;
    const inServer = serverSnapshot?.[key];
    const inProposed = proposedSnapshot[key];
    const inBase = baseSnapshot?.[key];
    if (
      !deepEqualNormalized(inServer ?? null, inProposed ?? null) ||
      (baseSnapshot && !deepEqualNormalized(inBase ?? null, inProposed ?? null))
    ) {
      changed.push(key);
    }
  }
  return changed.sort();
}

export async function authorizeSyncCommand(
  tx: any,
  tenantId: string,
  actor: SyncActorInfo,
  command: SyncCommandInput,
): Promise<{ allowed: boolean; permissions: Set<string>; isLeaderOfScheduleMinistry?: boolean }> {
  const effective = await effectivePermissionKeys({ id: actor.id, role: actor.role, tenantId }, tenantId);
  const permissions = new Set<string>(effective);
  const isAdmin = actor.role === Role.GLOBAL_ADMIN;

  const has = (key: string) => isAdmin || permissions.has(key);

  switch (command.type) {
    case "artist.create":
      return { allowed: has("song:create") || has("song:edit"), permissions };
    case "artist.update":
      return { allowed: has("song:edit") || has("song:create"), permissions };
    case "song.create":
      return { allowed: has("song:create"), permissions };
    case "song.update":
    case "song.tag.change":
    case "song.tags.batch":
      return { allowed: has("song:edit"), permissions };
    case "song.delete":
      return { allowed: has("song:delete"), permissions };
    case "worshipOrder.save": {
      if (!has("schedule:edit")) return { allowed: false, permissions };
      return { allowed: true, permissions };
    }
    case "schedule.create": {
      if (!has("schedule:create")) return { allowed: false, permissions };
      if (command.payload.songIds.length > 0 && !has("song:attach_to_schedule")) {
        return { allowed: false, permissions };
      }
      if (actor.role === Role.MINISTRY_LEADER) {
        const leadership = await tx.ministryMember.findFirst({
          where: {
            tenantId,
            ministryId: command.payload.ministryId,
            userId: actor.id,
            isLeader: true,
            status: "ACTIVE",
            isActive: true,
            deletedAt: null,
          },
          select: { id: true },
        });
        if (!leadership) return { allowed: false, permissions, isLeaderOfScheduleMinistry: false };
        return { allowed: true, permissions, isLeaderOfScheduleMinistry: true };
      }
      if (command.payload.assignments.length > 0 && !has("schedule:assign_members")) {
        return { allowed: false, permissions };
      }
      return { allowed: true, permissions };
    }
    case "schedule.update": {
      if (!has("schedule:edit")) return { allowed: false, permissions };
      if (actor.role === Role.MINISTRY_LEADER && !has("schedule:assign_members")) {
        const leadership = await tx.ministryMember.findFirst({
          where: {
            tenantId,
            ministryId: command.payload.ministryId,
            userId: actor.id,
            isLeader: true,
            status: "ACTIVE",
            isActive: true,
            deletedAt: null,
          },
          select: { id: true },
        });
        if (!leadership) return { allowed: false, permissions, isLeaderOfScheduleMinistry: false };
      }
      return { allowed: true, permissions };
    }
    case "schedule.delete": {
      if (!has("schedule:delete")) return { allowed: false, permissions };
      return { allowed: true, permissions };
    }
    case "schedule.assignment.respond":
      return { allowed: has("schedule:respond"), permissions };
    case "schedule.substitution.resolve":
      return { allowed: has("schedule:edit"), permissions };
  }
}

function normalizeScheduleCommandPayload(payload: any) {
  if (payload && payload.date instanceof Date) {
    return { ...payload, date: payload.date.toISOString() };
  }
  return payload;
}

export async function loadArtistSnapshot(
  tx: any,
  tenantId: string,
  artistId: string,
  options: { includeInactive?: boolean } = {},
) {
  const artist = await tx.artist.findFirst({
    where: { id: artistId, tenantId },
    select: {
      id: true,
      name: true,
      imageUrl: true,
      isActive: true,
      deletedAt: true,
      syncRevision: true,
    },
  });
  if (!artist || (!options.includeInactive && (!artist.isActive || artist.deletedAt))) return null;
  return {
    id: artist.id,
    name: artist.name,
    imageUrl: artist.imageUrl,
    syncRevision: formatRevision(artist.syncRevision),
  };
}

export async function loadSongSnapshot(
  tx: any,
  tenantId: string,
  songId: string,
  options: { includeInactive?: boolean } = {},
) {
  const song = await tx.song.findFirst({
    where: { id: songId, tenantId },
    select: {
      id: true,
      title: true,
      artistId: true,
      composer: true,
      originalKey: true,
      content: true,
      comments: true,
      bpm: true,
      cifraUrl: true,
      letraUrl: true,
      audioUrl: true,
      videoUrl: true,
      isActive: true,
      deletedAt: true,
      syncRevision: true,
      artist: { select: { name: true } },
      tags: { select: { tag: { select: { name: true } } } },
    },
  });
  if (!song || (!options.includeInactive && (!song.isActive || song.deletedAt))) return null;
  return {
    id: song.id,
    title: song.title,
    artistId: song.artistId,
    artistName: song.artist.name,
    composer: song.composer,
    originalKey: song.originalKey,
    content: normalizeChordText(song.content),
    comments: song.comments,
    bpm: song.bpm,
    cifraUrl: song.cifraUrl,
    letraUrl: song.letraUrl,
    audioUrl: song.audioUrl,
    videoUrl: song.videoUrl,
    tags: sortSongTagNames(song.tags.map((item: { tag: { name: string } }) => item.tag.name)),
    syncRevision: formatRevision(song.syncRevision),
  };
}

export async function loadScheduleSnapshot(
  tx: any,
  tenantId: string,
  scheduleId: string,
  options: { includeInactive?: boolean } = {},
) {
  const schedule = await tx.schedule.findFirst({
    where: { id: scheduleId, tenantId },
    select: {
      id: true,
      title: true,
      date: true,
      comments: true,
      ministryId: true,
      readings: true,
      isActive: true,
      deletedAt: true,
      syncRevision: true,
      morningOrders: { select: { date: true } },
      eveningOrders: { select: { date: true } },
      assignments: {
        where: { tenantId, isActive: true, deletedAt: null },
        orderBy: { createdAt: "asc" },
        select: { id: true, userId: true, role: true, status: true, declineReason: true, substituteRequestedAt: true, substituteResolvedAt: true, syncRevision: true },
      },
      songs: {
        where: { tenantId, isActive: true, deletedAt: null },
        orderBy: { order: "asc" },
        select: { songId: true, order: true, moment: true, momentDescription: true, videoUrlOverride: true },
      },
    },
  });
  if (!schedule || (!options.includeInactive && (!schedule.isActive || schedule.deletedAt))) return null;
  const worshipPeriod = schedule.morningOrders.length
    ? "MORNING"
    : schedule.eveningOrders.length
      ? "EVENING"
      : null;
  return {
    id: schedule.id,
    title: schedule.title,
    date: schedule.date.toISOString(),
    comments: schedule.comments,
    ministryId: schedule.ministryId,
    worshipPeriod,
    readings: parseReadings(schedule.readings),
    songIds: schedule.songs.map((entry: { songId: string }) => entry.songId),
    songDetails: schedule.songs.map((entry: any) => ({
      songId: entry.songId,
      moment: entry.moment,
      momentDescription: entry.momentDescription ?? null,
      videoUrlOverride: entry.videoUrlOverride ?? null,
    })),
    assignments: schedule.assignments.map((entry: any) => ({
      id: entry.id,
      userId: entry.userId,
      role: entry.role,
      status: entry.status,
      declineReason: entry.declineReason ?? null,
      syncRevision: formatRevision(entry.syncRevision),
    })),
    syncRevision: formatRevision(schedule.syncRevision),
  };
}

export async function loadWorshipOrderSnapshot(tx: any, tenantId: string, date: string) {
  const order = await tx.worshipOrder.findFirst({
    where: { tenantId, date },
    select: {
      id: true,
      date: true,
      morningScheduleId: true,
      eveningScheduleId: true,
      syncRevision: true,
    },
  });
  if (!order) return null;
  const morning = order.morningScheduleId ? await loadScheduleSnapshot(tx, tenantId, order.morningScheduleId) : null;
  const evening = order.eveningScheduleId ? await loadScheduleSnapshot(tx, tenantId, order.eveningScheduleId) : null;
  return {
    date: order.date,
    morning: morning
      ? {
          scheduleId: morning.id,
          readings: morning.readings,
          songs: morning.songDetails,
        }
      : null,
    evening: evening
      ? {
          scheduleId: evening.id,
          readings: evening.readings,
          songs: evening.songDetails,
        }
      : null,
    syncRevision: formatRevision(order.syncRevision),
    morningScheduleRevision: morning?.syncRevision ?? null,
    eveningScheduleRevision: evening?.syncRevision ?? null,
  };
}

function buildScheduleMetadata(
  songDetails: Array<{ songId: string; moment: string; momentDescription?: string | null; videoUrlOverride?: string | null }> | undefined,
  songId: string,
  previous?: { moment: string; momentDescription: string | null; videoUrlOverride: string | null },
) {
  const details = songDetails?.find((entry) => entry.songId === songId);
  const moment = details?.moment ?? previous?.moment ?? "Louvor";
  return {
    moment,
    momentDescription:
      moment === "Outro"
        ? details?.momentDescription === undefined
          ? previous?.momentDescription ?? null
          : details.momentDescription || null
        : null,
    videoUrlOverride:
      details?.videoUrlOverride === undefined
        ? previous?.videoUrlOverride ?? null
        : details.videoUrlOverride || null,
  };
}

async function associateScheduleWorshipPeriod(
  tx: any,
  tenantId: string,
  scheduleId: string,
  date: Date,
  period: "MORNING" | "EVENING" | null | undefined,
): Promise<SyncChangeEntry[]> {
  if (period === undefined) return [];
  const previousOrders = await tx.worshipOrder.findMany({
    where: { tenantId, OR: [{ morningScheduleId: scheduleId }, { eveningScheduleId: scheduleId }] },
    select: { id: true, date: true },
  });
  const affectedDates = new Set<string>(previousOrders.map((o: { date: string }) => o.date));
  await tx.worshipOrder.updateMany({
    where: { tenantId, morningScheduleId: scheduleId },
    data: { morningScheduleId: null, syncRevision: { increment: 1 } },
  });
  await tx.worshipOrder.updateMany({
    where: { tenantId, eveningScheduleId: scheduleId },
    data: { eveningScheduleId: null, syncRevision: { increment: 1 } },
  });
  if (period !== null) {
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(date);
    affectedDates.add(day);
    await tx.worshipOrder.upsert({
      where: { tenantId_date: { tenantId, date: day } },
      create: { tenantId, date: day },
      update: {},
    });
    const field = period === "MORNING" ? "morningScheduleId" : "eveningScheduleId";
    const claimed = await tx.worshipOrder.updateMany({
      where: { tenantId, date: day, [field]: null },
      data: { [field]: scheduleId, syncRevision: { increment: 1 } },
    });
    if (!claimed.count) {
      throw new ConflictError("Já existe uma escala neste período e data.", { code: "UNIQUE_COLLISION" });
    }
  }
  if (!affectedDates.size) return [];
  const orders = await tx.worshipOrder.findMany({
    where: { tenantId, date: { in: Array.from(affectedDates) } },
    select: { date: true, syncRevision: true },
  });
  return orders.map((order: { date: string; syncRevision: number }) => ({
    collection: "worshipOrder" as const,
    resourceId: order.date,
    operation: SyncChangeOperation.UPSERT,
    revision: order.syncRevision,
  }));
}

async function ensureScheduleReferencesValid(
  tx: any,
  tenantId: string,
  ministryId: string,
  songIds: string[],
  assignments: Array<{ userId: string; role: string }>,
  actor: SyncActorInfo,
  permissions: Set<string>,
  existingRoles = new Map<string, string>(),
) {
  const ministry = await tx.ministry.findFirst({
    where: { id: ministryId, tenantId, isActive: true, deletedAt: null },
    select: { id: true },
  });
  if (!ministry) throw new NotFoundError("Ministério não encontrado");

  const uniqueSongIds = Array.from(new Set(songIds));
  if (uniqueSongIds.length > 0) {
    const count = await tx.song.count({
      where: { id: { in: uniqueSongIds }, tenantId, isActive: true, deletedAt: null },
    });
    if (count !== uniqueSongIds.length) {
      throw new NotFoundError("Uma ou mais músicas não foram encontradas neste tenant");
    }
  }

  const toValidate = assignments.filter((a) => existingRoles.get(a.userId) !== a.role);
  if (toValidate.length > 0) {
    const users = await tx.user.findMany({
      where: { id: { in: Array.from(new Set(toValidate.map((a) => a.userId))) }, tenantId, isActive: true, deletedAt: null },
      select: {
        id: true,
        name: true,
        instruments: {
          where: { tenantId, isActive: true, deletedAt: null, instrument: { isActive: true, deletedAt: null } },
          select: { instrument: { select: { name: true } } },
        },
      },
    });
    const byId = new Map<string, any>(users.map((u: any) => [u.id, u]));
    for (const assignment of toValidate) {
      const target = byId.get(assignment.userId);
      if (!target) throw new NotFoundError("Usuário não encontrado neste tenant");
      const allowedRoles = new Set(target.instruments.map((entry: any) => entry.instrument.name));
      if (!allowedRoles.has(assignment.role)) {
        throw new ValidationError(`A função "${assignment.role}" não está vinculada ao perfil de ${target.name}`);
      }
    }
  }

  if (assignments.length > 0) {
    const uniqueUserIds = Array.from(new Set(assignments.map((a) => a.userId)));
    const foundCount = await tx.user.count({
      where: { id: { in: uniqueUserIds }, tenantId, isActive: true, deletedAt: null },
    });
    if (foundCount !== uniqueUserIds.length) {
      throw new NotFoundError("Usuário não encontrado neste tenant");
    }
    if (actor.role === Role.MINISTRY_LEADER && !permissions.has("schedule:assign_members")) {
      const memberCount = await tx.ministryMember.count({
        where: { tenantId, ministryId, userId: { in: uniqueUserIds }, status: "ACTIVE", isActive: true, deletedAt: null },
      });
      if (memberCount !== uniqueUserIds.length) {
        throw new ForbiddenError("Líder só pode escalar membros do próprio ministério");
      }
    }
  }
}

export async function executeDomainCommand(
  tx: any,
  tenantId: string,
  actor: SyncActorInfo,
  permissions: Set<string>,
  command: SyncCommandInput,
  options: { allowRecreate?: boolean } = {},
): Promise<{ revisions: Record<string, string>; invalidateTagCache?: boolean }> {
  const syncChanges: SyncChangeEntry[] = [];
  const revisions: Record<string, string> = {};
  let invalidateTagCache = false;

  switch (command.type) {
    case "artist.create": {
      const parsed = createArtistSchema.parse(command.payload);
      const name = cleanCatalogText(parsed.name);
      const normalizedName = normalizeCatalogText(name);
      const collision = await tx.artist.findFirst({
        where: { tenantId, normalizedName },
        select: { id: true },
      });
      if (collision && collision.id !== command.id) {
        throw new ConflictError("Já existe um artista com este nome", { code: "UNIQUE_COLLISION" });
      }
      const created = collision
        ? await tx.artist.update({
            where: { id: collision.id },
            data: { name, normalizedName, imageUrl: parsed.imageUrl ?? null, isActive: true, deletedAt: null, syncRevision: { increment: 1 } },
            select: { id: true, syncRevision: true },
          })
        : await tx.artist.create({
            data: { id: command.id, tenantId, name, normalizedName, imageUrl: parsed.imageUrl ?? null },
            select: { id: true, syncRevision: true },
          });
      const rev = formatRevision(created.syncRevision);
      revisions[`artist:${created.id}`] = rev;
      syncChanges.push({ collection: "artist", resourceId: created.id, operation: SyncChangeOperation.UPSERT, revision: created.syncRevision });
      break;
    }

    case "artist.update": {
      const parsed = updateArtistSchema.parse(command.payload);
      const existing = await tx.artist.findFirst({
        where: { id: command.id, tenantId },
        select: { id: true, name: true, isActive: true, deletedAt: true },
      });
      if (!existing) throw new NotFoundError("Artista não encontrado");
      if ((!existing.isActive || existing.deletedAt) && !options.allowRecreate) {
        throw new NotFoundError("Artista não encontrado");
      }
      const name = parsed.name === undefined ? undefined : cleanCatalogText(parsed.name);
      const normalizedName = name !== undefined ? normalizeCatalogText(name) : undefined;
      if (normalizedName) {
        const collision = await tx.artist.findFirst({
          where: { tenantId, normalizedName, id: { not: command.id } },
          select: { id: true },
        });
        if (collision) throw new ConflictError("Já existe um artista com este nome", { code: "UNIQUE_COLLISION" });
      }
      const updated = await tx.artist.update({
        where: { id: command.id },
        data: {
          ...(name !== undefined ? { name, normalizedName } : {}),
          ...(parsed.imageUrl !== undefined ? { imageUrl: parsed.imageUrl } : {}),
          ...(options.allowRecreate ? { isActive: true, deletedAt: null } : {}),
          syncRevision: { increment: 1 },
        },
        select: { id: true, syncRevision: true },
      });
      revisions[`artist:${updated.id}`] = formatRevision(updated.syncRevision);
      syncChanges.push({ collection: "artist", resourceId: updated.id, operation: SyncChangeOperation.UPSERT, revision: updated.syncRevision });
      break;
    }

    case "song.create": {
      const parsed = createSongSchema.parse(command.payload);
      const artist = await tx.artist.findFirst({
        where: { id: parsed.artistId, tenantId, isActive: true, deletedAt: null },
        select: { id: true },
      });
      if (!artist) throw new NotFoundError("Artista não encontrado");
      const title = cleanCatalogText(parsed.title);
      const normalizedTitle = normalizeCatalogText(title);
      const existingById = await tx.song.findFirst({ where: { id: command.id, tenantId }, select: { id: true } });
      if (existingById) {
        const recreateCollision = await tx.song.findFirst({
          where: { tenantId, artistId: parsed.artistId, normalizedTitle, id: { not: existingById.id } },
          select: { id: true },
        });
        if (recreateCollision) {
          throw new ConflictError("Já existe uma música com este título para o artista selecionado", { code: "UNIQUE_COLLISION" });
        }
        // Idempotent/recreate path
        const updated = await tx.song.update({
          where: { id: existingById.id },
          data: {
            title,
            normalizedTitle,
            artistId: parsed.artistId,
            composer: parsed.composer ? cleanCatalogText(parsed.composer) : null,
            originalKey: parsed.originalKey,
            content: normalizeChordText(parsed.content),
            comments: parsed.comments ?? null,
            bpm: parsed.bpm ?? null,
            cifraUrl: parsed.cifraUrl ?? null,
            letraUrl: parsed.letraUrl ?? null,
            audioUrl: parsed.audioUrl ?? null,
            videoUrl: parsed.videoUrl ?? null,
            isActive: true,
            deletedAt: null,
            updatedById: actor.id,
            syncRevision: { increment: 1 },
          },
          select: { id: true, syncRevision: true },
        });
        const savedTags = parsed.tags ? await replaceSongTags(tx, tenantId, updated.id, prepareSongTags(parsed.tags)) : [];
        for (const tag of savedTags) {
          if (tag.created) syncChanges.push({ collection: "songTag", resourceId: tag.id, operation: SyncChangeOperation.UPSERT, revision: tag.syncRevision ?? 1 });
        }
        revisions[`song:${updated.id}`] = formatRevision(updated.syncRevision);
        syncChanges.push({ collection: "song", resourceId: updated.id, operation: SyncChangeOperation.UPSERT, revision: updated.syncRevision });
        invalidateTagCache = true;
        break;
      }

      const collision = await tx.song.findFirst({
        where: { tenantId, artistId: parsed.artistId, normalizedTitle },
        select: { id: true },
      });
      if (collision) {
        throw new ConflictError("Já existe uma música com este título para o artista selecionado", { code: "UNIQUE_COLLISION" });
      }
      const created = await tx.song.create({
        data: {
          id: command.id,
          tenantId,
          title,
          normalizedTitle,
          artistId: parsed.artistId,
          composer: parsed.composer ? cleanCatalogText(parsed.composer) : null,
          originalKey: parsed.originalKey,
          content: normalizeChordText(parsed.content),
          comments: parsed.comments ?? null,
          bpm: parsed.bpm ?? null,
          cifraUrl: parsed.cifraUrl ?? null,
          letraUrl: parsed.letraUrl ?? null,
          audioUrl: parsed.audioUrl ?? null,
          videoUrl: parsed.videoUrl ?? null,
          createdById: actor.id,
          updatedById: actor.id,
        },
        select: { id: true, syncRevision: true },
      });
      const savedTags = parsed.tags?.length ? await replaceSongTags(tx, tenantId, created.id, prepareSongTags(parsed.tags)) : [];
      for (const tag of savedTags) {
        if (tag.created) syncChanges.push({ collection: "songTag", resourceId: tag.id, operation: SyncChangeOperation.UPSERT, revision: tag.syncRevision ?? 1 });
      }
      revisions[`song:${created.id}`] = formatRevision(created.syncRevision);
      syncChanges.push({ collection: "song", resourceId: created.id, operation: SyncChangeOperation.UPSERT, revision: created.syncRevision });
      invalidateTagCache = true;
      break;
    }

    case "song.update": {
      const parsed = updateSongSchema.parse(command.payload);
      const existing = await tx.song.findFirst({
        where: { id: command.id, tenantId },
        select: { id: true, artistId: true, normalizedTitle: true, isActive: true, deletedAt: true },
      });
      if (!existing || ((!existing.isActive || existing.deletedAt) && !options.allowRecreate)) {
        throw new NotFoundError("Música não encontrada");
      }
      if (parsed.artistId) {
        const artist = await tx.artist.findFirst({
          where: { id: parsed.artistId, tenantId, isActive: true, deletedAt: null },
          select: { id: true },
        });
        if (!artist) throw new NotFoundError("Artista não encontrado");
      }
      const nextArtistId = parsed.artistId ?? existing.artistId;
      const title = parsed.title === undefined ? undefined : cleanCatalogText(parsed.title);
      const nextNormalizedTitle = title !== undefined ? normalizeCatalogText(title) : existing.normalizedTitle;
      const collision = await tx.song.findFirst({
        where: { tenantId, artistId: nextArtistId, normalizedTitle: nextNormalizedTitle, id: { not: command.id } },
        select: { id: true },
      });
      if (collision) {
        throw new ConflictError("Já existe uma música com este título para o artista selecionado", { code: "UNIQUE_COLLISION" });
      }
      const updated = await tx.song.update({
        where: { id: command.id },
        data: {
          ...(title !== undefined ? { title, normalizedTitle: nextNormalizedTitle } : {}),
          ...(parsed.artistId !== undefined ? { artistId: parsed.artistId } : {}),
          ...(parsed.composer !== undefined ? { composer: parsed.composer ? cleanCatalogText(parsed.composer) : null } : {}),
          ...(parsed.originalKey !== undefined ? { originalKey: parsed.originalKey } : {}),
          ...(parsed.content !== undefined ? { content: normalizeChordText(parsed.content) } : {}),
          ...(parsed.comments !== undefined ? { comments: parsed.comments } : {}),
          ...(parsed.bpm !== undefined ? { bpm: parsed.bpm } : {}),
          ...(parsed.cifraUrl !== undefined ? { cifraUrl: parsed.cifraUrl } : {}),
          ...(parsed.letraUrl !== undefined ? { letraUrl: parsed.letraUrl } : {}),
          ...(parsed.audioUrl !== undefined ? { audioUrl: parsed.audioUrl } : {}),
          ...(parsed.videoUrl !== undefined ? { videoUrl: parsed.videoUrl } : {}),
          ...(options.allowRecreate ? { isActive: true, deletedAt: null } : {}),
          updatedById: actor.id,
          syncRevision: { increment: 1 },
        },
        select: { id: true, syncRevision: true },
      });
      const savedTags = parsed.tags !== undefined ? await replaceSongTags(tx, tenantId, command.id, prepareSongTags(parsed.tags)) : [];
      for (const tag of savedTags) {
        if (tag.created) syncChanges.push({ collection: "songTag", resourceId: tag.id, operation: SyncChangeOperation.UPSERT, revision: tag.syncRevision ?? 1 });
      }
      revisions[`song:${updated.id}`] = formatRevision(updated.syncRevision);
      syncChanges.push({ collection: "song", resourceId: updated.id, operation: SyncChangeOperation.UPSERT, revision: updated.syncRevision });
      invalidateTagCache = true;
      break;
    }

    case "song.delete": {
      const existing = await tx.song.findFirst({
        where: { id: command.id, tenantId, isActive: true, deletedAt: null },
        select: { id: true },
      });
      if (!existing) throw new NotFoundError("Música não encontrada");
      const deleted = await tx.song.update({
        where: { id: command.id },
        data: { isActive: false, deletedAt: new Date(), updatedById: actor.id, syncRevision: { increment: 1 } },
        select: { id: true, syncRevision: true },
      });
      revisions[`song:${deleted.id}`] = formatRevision(deleted.syncRevision);
      syncChanges.push({ collection: "song", resourceId: deleted.id, operation: SyncChangeOperation.REMOVE, revision: deleted.syncRevision });
      invalidateTagCache = true;
      break;
    }

    case "song.tag.change": {
      await lockActiveSongs(tx, tenantId, [command.id]);
      const tags = await resolveSongTags(tx, tenantId, prepareSongTags([command.payload.name]), command.payload.operation === "add");
      await applySongTagChanges(tx, tenantId, actor.id, [command.id], tags, command.payload.operation);
      const song = await tx.song.findFirstOrThrow({ where: { id: command.id, tenantId }, select: { syncRevision: true } });
      revisions[`song:${command.id}`] = formatRevision(song.syncRevision);
      invalidateTagCache = true;
      break;
    }

    case "song.tags.batch": {
      await lockActiveSongs(tx, tenantId, command.payload.songIds);
      const existing = await tx.songTag.findMany({
        where: { tenantId, id: { in: command.payload.tagIds } },
        select: { id: true, name: true },
      });
      if (existing.length !== command.payload.tagIds.length) throw new NotFoundError("Um ou mais temas não foram encontrados");
      const added = await resolveSongTags(tx, tenantId, prepareSongTags(command.payload.newTags), command.payload.operation === "add");
      await applySongTagChanges(tx, tenantId, actor.id, command.payload.songIds, [...existing, ...added], command.payload.operation);
      const songs = await tx.song.findMany({
        where: { tenantId, id: { in: command.payload.songIds } },
        select: { id: true, syncRevision: true },
      });
      for (const song of songs) {
        revisions[`song:${song.id}`] = formatRevision(song.syncRevision);
      }
      invalidateTagCache = true;
      break;
    }

    case "schedule.create": {
      const parsed = CreateScheduleSchema.parse(normalizeScheduleCommandPayload(command.payload));
      const songIds = Array.from(new Set(parsed.songIds));
      const assignments = Array.from(new Map(parsed.assignments.map((a) => [a.userId, a])).values());
      await ensureScheduleReferencesValid(tx, tenantId, parsed.ministryId, songIds, assignments, actor, permissions);
      const existingById = await tx.schedule.findFirst({
        where: { id: command.id, tenantId },
        select: { id: true, isActive: true, deletedAt: true },
      });
      let created: { id: string; ministryId: string; syncRevision: number };
      if (existingById) {
        if ((existingById.isActive && !existingById.deletedAt) || !options.allowRecreate) {
          throw new ConflictError("Já existe uma escala com este identificador", { code: "UNIQUE_COLLISION" });
        }
        await tx.scheduleSong.deleteMany({ where: { scheduleId: command.id, tenantId } });
        await tx.scheduleAssignment.deleteMany({ where: { scheduleId: command.id, tenantId } });
        created = await tx.schedule.update({
          where: { id: command.id },
          data: {
            title: parsed.title,
            date: parsed.date,
            comments: parsed.comments ?? null,
            ministryId: parsed.ministryId,
            isActive: true,
            deletedAt: null,
            syncRevision: { increment: 1 },
            assignments: {
              create: assignments.map((assignment) => ({
                userId: assignment.userId,
                role: assignment.role,
                status: "PENDING",
                tenantId,
              })),
            },
            songs: {
              create: songIds.map((songId, order) => ({
                songId,
                order,
                tenantId,
                ...buildScheduleMetadata(parsed.songDetails, songId),
              })),
            },
          },
          select: { id: true, ministryId: true, syncRevision: true },
        });
      } else {
        created = await tx.schedule.create({
          data: {
            id: command.id,
            tenantId,
            title: parsed.title,
            date: parsed.date,
            comments: parsed.comments ?? null,
            ministryId: parsed.ministryId,
            createdById: actor.id,
            assignments: {
              create: assignments.map((assignment) => ({
                userId: assignment.userId,
                role: assignment.role,
                status: "PENDING",
                tenantId,
              })),
            },
            songs: {
              create: songIds.map((songId, order) => ({
                songId,
                order,
                tenantId,
                ...buildScheduleMetadata(parsed.songDetails, songId),
              })),
            },
          },
          select: { id: true, ministryId: true, syncRevision: true },
        });
      }
      const worshipChanges = await associateScheduleWorshipPeriod(tx, tenantId, created.id, parsed.date, parsed.worshipPeriod);
      const snapshot = await loadScheduleNotificationSnapshot(tenantId, created.id, tx);
      if (snapshot) await enqueueScheduleCreated(tx, snapshot, actor.id);
      revisions[`schedule:${created.id}`] = formatRevision(created.syncRevision);
      for (const wc of worshipChanges) revisions[`worshipOrder:${wc.resourceId}`] = formatRevision(wc.revision);
      syncChanges.push(
        {
          collection: "schedule",
          resourceId: created.id,
          operation: SyncChangeOperation.UPSERT,
          revision: created.syncRevision,
          ministryId: created.ministryId,
        },
        ...worshipChanges,
      );
      break;
    }

    case "schedule.update": {
      const parsed = UpdateScheduleSchema.parse(normalizeScheduleCommandPayload(command.payload));
      const songIds = normalizeScheduleSongIds(parsed.songIds);
      const assignments = normalizeScheduleAssignments(parsed.assignments);
      const before = await loadScheduleNotificationSnapshot(tenantId, command.id, tx);
      const existing = await tx.schedule.findFirst({
        where: { id: command.id, tenantId },
        select: {
          id: true,
          ministryId: true,
          isActive: true,
          deletedAt: true,
          assignments: { where: { tenantId, isActive: true, deletedAt: null }, select: { id: true, userId: true, role: true } },
          songs: { where: { tenantId, isActive: true, deletedAt: null }, select: { songId: true, order: true, moment: true, momentDescription: true, videoUrlOverride: true }, orderBy: { order: "asc" } },
        },
      });
      if (!existing || ((!existing.isActive || existing.deletedAt) && !options.allowRecreate)) {
        throw new NotFoundError("Escala não encontrada");
      }
      const canModifySongs = actor.role === Role.GLOBAL_ADMIN || permissions.has("song:attach_to_schedule");
      const canModifyAssignments = actor.role === Role.GLOBAL_ADMIN || permissions.has("schedule:assign_members");
      if (!canModifyAssignments && scheduleAssignmentsChanged(existing.assignments, assignments, existing.ministryId !== parsed.ministryId)) {
        throw new ForbiddenError("Usuário sem permissão para alterar membros da escala");
      }
      if (!canModifySongs && scheduleSongsChanged(existing.songs.map((s: any) => s.songId), songIds)) {
        throw new ForbiddenError("Usuário sem permissão para alterar músicas da escala");
      }
      await ensureScheduleReferencesValid(
        tx,
        tenantId,
        parsed.ministryId,
        songIds,
        assignments,
        actor,
        permissions,
        new Map(existing.assignments.map((a: any) => [a.userId, a.role])),
      );

      const savedSchedule = await tx.schedule.update({
        where: { id: command.id },
        data: {
          title: parsed.title,
          date: parsed.date,
          comments: parsed.comments ?? null,
          ministryId: parsed.ministryId,
          ...(options.allowRecreate ? { isActive: true, deletedAt: null } : {}),
          syncRevision: { increment: 1 },
        },
        select: { id: true, ministryId: true, syncRevision: true },
      });

      await tx.scheduleSong.deleteMany({ where: { scheduleId: command.id, tenantId } });
      if (songIds.length) {
        await tx.scheduleSong.createMany({
          data: songIds.map((songId, order) => {
            const previous = existing.songs.find((s: any) => s.songId === songId);
            return { scheduleId: command.id, songId, order, tenantId, ...buildScheduleMetadata(parsed.songDetails, songId, previous) };
          }),
          skipDuplicates: true,
        });
      }

      const nextUserIds = assignments.map((a) => a.userId);
      await tx.scheduleAssignment.deleteMany({
        where: { scheduleId: command.id, tenantId, ...(nextUserIds.length ? { userId: { notIn: nextUserIds } } : {}) },
      });
      const existingByUser = new Map<string, any>(existing.assignments.map((a: any) => [a.userId, a]));
      for (const assignment of assignments) {
        const current = existingByUser.get(assignment.userId);
        if (!current) {
          await tx.scheduleAssignment.create({
            data: { scheduleId: command.id, userId: assignment.userId, role: assignment.role, status: "PENDING", tenantId },
          });
        } else if (current.role !== assignment.role) {
          await tx.scheduleAssignment.update({
            where: { id: current.id },
            data: {
              role: assignment.role,
              status: "PENDING",
              declineReason: null,
              substituteRequestedAt: null,
              substituteResolvedAt: null,
              substituteResolvedById: null,
              substituteResolutionNote: null,
              syncRevision: { increment: 1 },
            },
          });
        }
      }

      const worshipChanges = await associateScheduleWorshipPeriod(tx, tenantId, command.id, parsed.date, parsed.worshipPeriod);
      const after = await loadScheduleNotificationSnapshot(tenantId, command.id, tx);
      if (before && after) await enqueueScheduleUpdated(tx, before, after, actor.id);
      revisions[`schedule:${savedSchedule.id}`] = formatRevision(savedSchedule.syncRevision);
      for (const wc of worshipChanges) revisions[`worshipOrder:${wc.resourceId}`] = formatRevision(wc.revision);
      syncChanges.push(
        {
          collection: "schedule",
          resourceId: savedSchedule.id,
          operation: SyncChangeOperation.UPSERT,
          revision: savedSchedule.syncRevision,
          ministryId: savedSchedule.ministryId,
        },
        ...worshipChanges,
      );
      break;
    }

    case "schedule.delete": {
      const before = await loadScheduleNotificationSnapshot(tenantId, command.id, tx);
      const schedule = await tx.schedule.findFirst({
        where: { id: command.id, tenantId, isActive: true, deletedAt: null },
        select: { id: true, ministryId: true },
      });
      if (!schedule) throw new NotFoundError("Escala não encontrada");
      if (actor.role === Role.MINISTRY_LEADER && !permissions.has("schedule:edit") && !permissions.has("schedule:assign_members")) {
        const leadership = await tx.ministryMember.findFirst({
          where: { tenantId, ministryId: schedule.ministryId, userId: actor.id, isLeader: true, status: "ACTIVE", isActive: true, deletedAt: null },
          select: { id: true },
        });
        if (!leadership) throw new ForbiddenError("Líder só pode gerenciar escalas dos ministérios que lidera");
      }
      const deletedAt = new Date();
      await tx.scheduleAssignment.updateMany({
        where: { scheduleId: command.id, tenantId, deletedAt: null },
        data: { isActive: false, deletedAt, syncRevision: { increment: 1 } },
      });
      await tx.scheduleSong.updateMany({
        where: { scheduleId: command.id, tenantId, deletedAt: null },
        data: { isActive: false, deletedAt },
      });
      const deleted = await tx.schedule.update({
        where: { id: command.id },
        data: { isActive: false, deletedAt, syncRevision: { increment: 1 } },
        select: { id: true, ministryId: true, syncRevision: true },
      });
      const affectedOrders = await tx.worshipOrder.findMany({
        where: { tenantId, OR: [{ morningScheduleId: command.id }, { eveningScheduleId: command.id }] },
        select: { id: true, date: true },
      });
      if (affectedOrders.length) {
        await tx.worshipOrder.updateMany({
          where: { tenantId, id: { in: affectedOrders.map((o: { id: string }) => o.id) } },
          data: { syncRevision: { increment: 1 } },
        });
        const refreshed = await tx.worshipOrder.findMany({
          where: { tenantId, id: { in: affectedOrders.map((o: { id: string }) => o.id) } },
          select: { date: true, syncRevision: true },
        });
        for (const order of refreshed) {
          revisions[`worshipOrder:${order.date}`] = formatRevision(order.syncRevision);
          syncChanges.push({ collection: "worshipOrder", resourceId: order.date, operation: SyncChangeOperation.UPSERT, revision: order.syncRevision });
        }
      }
      if (before) await enqueueScheduleCancelled(tx, before, actor.id);
      revisions[`schedule:${deleted.id}`] = formatRevision(deleted.syncRevision);
      syncChanges.push({
        collection: "schedule",
        resourceId: deleted.id,
        operation: SyncChangeOperation.REMOVE,
        revision: deleted.syncRevision,
        ministryId: deleted.ministryId,
      });
      break;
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
        include: { schedule: { select: { id: true, ministryId: true } } },
      });
      if (!assignment) throw new NotFoundError("Atribuição não encontrada");
      if (assignment.userId === actor.id) {
        if (assignment.status !== "PENDING") {
          throw new ValidationError("Esta escala já foi respondida.");
        }
      } else {
        const canManageStatus =
          actor.role === Role.GLOBAL_ADMIN ||
          permissions.has("schedule:edit") ||
          permissions.has("schedule:assign_members");
        if (!canManageStatus) {
          if (actor.role === Role.MINISTRY_LEADER) {
            const leadership = await tx.ministryMember.findFirst({
              where: { tenantId, ministryId: assignment.schedule.ministryId, userId: actor.id, isLeader: true, status: "ACTIVE", isActive: true, deletedAt: null },
              select: { id: true },
            });
            if (!leadership) throw new ForbiddenError("Você só pode alterar a sua própria atribuição");
          } else {
            throw new ForbiddenError("Você só pode alterar a sua própria atribuição");
          }
        }
      }
      const now = new Date();
      const updatedAssignment = await tx.scheduleAssignment.update({
        where: { id: command.assignmentId },
        data: {
          status: command.payload.status,
          declineReason: command.payload.status === "DECLINED" ? command.payload.declineReason ?? null : null,
          substituteRequestedAt: command.payload.requestSubstitute ? now : undefined,
          substituteResolvedAt: command.payload.requestSubstitute ? null : undefined,
          substituteResolvedById: command.payload.requestSubstitute ? null : undefined,
          substituteResolutionNote: command.payload.requestSubstitute ? null : undefined,
          syncRevision: { increment: 1 },
        },
        select: { id: true, syncRevision: true },
      });
      const updatedSchedule = await tx.schedule.update({
        where: { id: command.scheduleId },
        data: { syncRevision: { increment: 1 } },
        select: { id: true, ministryId: true, syncRevision: true },
      });
      const snapshot = await loadScheduleNotificationSnapshot(tenantId, command.scheduleId, tx);
      if (snapshot) await enqueueAssignmentResponse(tx, snapshot, command.assignmentId, actor.id);
      revisions[`assignment:${updatedAssignment.id}`] = formatRevision(updatedAssignment.syncRevision);
      revisions[`schedule:${updatedSchedule.id}`] = formatRevision(updatedSchedule.syncRevision);
      syncChanges.push({
        collection: "schedule",
        resourceId: updatedSchedule.id,
        operation: SyncChangeOperation.UPSERT,
        revision: updatedSchedule.syncRevision,
        ministryId: updatedSchedule.ministryId,
      });
      break;
    }

    case "schedule.substitution.resolve": {
      const existing = await tx.scheduleAssignment.findFirst({
        where: {
          id: command.assignmentId,
          scheduleId: command.scheduleId,
          tenantId,
          isActive: true,
          deletedAt: null,
          substituteRequestedAt: { not: null },
          substituteResolvedAt: null,
          schedule: { tenantId, isActive: true, deletedAt: null },
        },
        include: { schedule: { select: { id: true, ministryId: true } } },
      });
      if (!existing) throw new NotFoundError("Solicitação de substituto não encontrada ou já resolvida");
      const updatedAssignment = await tx.scheduleAssignment.update({
        where: { id: command.assignmentId },
        data: {
          substituteResolvedAt: new Date(),
          substituteResolvedById: actor.id,
          substituteResolutionNote: command.payload.note ?? null,
          syncRevision: { increment: 1 },
        },
        select: { id: true, syncRevision: true },
      });
      const updatedSchedule = await tx.schedule.update({
        where: { id: command.scheduleId },
        data: { syncRevision: { increment: 1 } },
        select: { id: true, ministryId: true, syncRevision: true },
      });
      const snapshot = await loadScheduleNotificationSnapshot(tenantId, command.scheduleId, tx);
      if (snapshot) await enqueueSubstitutionResolved(tx, snapshot, command.assignmentId, actor.id);
      revisions[`assignment:${updatedAssignment.id}`] = formatRevision(updatedAssignment.syncRevision);
      revisions[`schedule:${updatedSchedule.id}`] = formatRevision(updatedSchedule.syncRevision);
      syncChanges.push({
        collection: "schedule",
        resourceId: updatedSchedule.id,
        operation: SyncChangeOperation.UPSERT,
        revision: updatedSchedule.syncRevision,
        ministryId: updatedSchedule.ministryId,
      });
      break;
    }

    case "worshipOrder.save": {
      const parsed = worshipOrderSchema.parse(command.payload);
      const canModifySongs = actor.role === Role.GLOBAL_ADMIN || permissions.has("song:attach_to_schedule");
      const active = { isActive: true, deletedAt: null };
      for (const period of [parsed.morning, parsed.evening]) {
        if (!period) continue;
        const schedule = await tx.schedule.findFirst({
          where: { id: period.scheduleId, tenantId, ...active },
          include: {
            songs: { where: { ...active, tenantId }, orderBy: { order: "asc" }, select: { songId: true } },
          },
        });
        if (!schedule) throw new NotFoundError("Escala não encontrada nesta igreja");
        const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(schedule.date);
        if (day !== command.date) throw new ValidationError("A escala deve pertencer à data do culto");
        if (!canModifySongs && scheduleSongsChanged(schedule.songs.map((s: { songId: string }) => s.songId), period.songs.map((s) => s.songId))) {
          throw new ForbiddenError("Sem permissão para alterar músicas da escala");
        }
        const ids = period.songs.map((s) => s.songId);
        if (ids.length > 0) {
          const count = await tx.song.count({
            where: { id: { in: ids }, tenantId, ...active, artist: { tenantId, ...active } },
          });
          if (count !== ids.length) throw new NotFoundError("Uma ou mais músicas não estão disponíveis nesta igreja");
        }
        const before = await loadScheduleNotificationSnapshot(tenantId, schedule.id, tx);
        await tx.scheduleSong.deleteMany({ where: { tenantId, scheduleId: schedule.id, songId: { notIn: ids } } });
        for (const [order, entry] of period.songs.entries()) {
          const data = {
            order,
            moment: entry.moment,
            momentDescription: entry.moment === "Outro" ? entry.momentDescription || null : null,
            videoUrlOverride: entry.videoUrlOverride || null,
            isActive: true,
            deletedAt: null,
          };
          await tx.scheduleSong.upsert({
            where: { scheduleId_songId: { scheduleId: schedule.id, songId: entry.songId }, tenantId },
            create: { ...data, tenantId, scheduleId: schedule.id, songId: entry.songId },
            update: data,
          });
        }
        const updatedSchedule = await tx.schedule.update({
          where: { id: schedule.id },
          data: {
            updatedAt: new Date(),
            ...(period.readings !== undefined ? { readings: period.readings } : {}),
            syncRevision: { increment: 1 },
          },
          select: { id: true, ministryId: true, syncRevision: true },
        });
        revisions[`schedule:${updatedSchedule.id}`] = formatRevision(updatedSchedule.syncRevision);
        syncChanges.push({
          collection: "schedule",
          resourceId: updatedSchedule.id,
          operation: SyncChangeOperation.UPSERT,
          revision: updatedSchedule.syncRevision,
          ministryId: updatedSchedule.ministryId,
        });
        const after = await loadScheduleNotificationSnapshot(tenantId, schedule.id, tx);
        if (before && after) await enqueueScheduleUpdated(tx, before, after, actor.id);
      }

      const orderData = {
        morningScheduleId: parsed.morning?.scheduleId ?? null,
        eveningScheduleId: parsed.evening?.scheduleId ?? null,
      };
      const savedOrder = await tx.worshipOrder.upsert({
        where: { tenantId_date: { tenantId, date: command.date } },
        create: { tenantId, date: command.date, ...orderData },
        update: { ...orderData, syncRevision: { increment: 1 } },
        select: { date: true, syncRevision: true },
      });
      revisions[`worshipOrder:${savedOrder.date}`] = formatRevision(savedOrder.syncRevision);
      syncChanges.push({
        collection: "worshipOrder",
        resourceId: savedOrder.date,
        operation: SyncChangeOperation.UPSERT,
        revision: savedOrder.syncRevision,
      });
      break;
    }
  }

  if (syncChanges.length) {
    await recordSyncChanges(tx, tenantId, syncChanges);
  }
  return { revisions, invalidateTagCache };
}

export function normalizeScheduleProposal(command: Extract<SyncCommandInput, { type: "schedule.create" | "schedule.update" }>) {
  const dateValue = (command.payload as { date: Date | string }).date;
  return {
    title: command.payload.title,
    date: dateValue instanceof Date ? dateValue.toISOString() : new Date(dateValue).toISOString(),
    comments: command.payload.comments ?? null,
    ministryId: command.payload.ministryId,
    worshipPeriod: command.payload.worshipPeriod ?? null,
    songIds: command.payload.songIds,
    songDetails: command.payload.songDetails ?? command.payload.songIds.map((songId) => ({
      songId,
      moment: "Louvor",
      momentDescription: null,
      videoUrlOverride: null,
    })),
    assignments: command.payload.assignments,
  };
}

export function normalizeSongProposal(
  command: Extract<SyncCommandInput, { type: "song.create" | "song.update" | "song.delete" }>,
  existing?: Record<string, unknown> | null,
) {
  if (command.type === "song.delete") {
    return { deleted: true };
  }
  const base = existing ?? {};
  return {
    title: command.payload.title !== undefined ? cleanCatalogText(command.payload.title) : base.title ?? "",
    artistId: command.payload.artistId ?? base.artistId ?? "",
    composer: command.payload.composer !== undefined
      ? (command.payload.composer ? cleanCatalogText(command.payload.composer) : null)
      : base.composer ?? null,
    originalKey: command.payload.originalKey ?? base.originalKey ?? "C",
    content: command.payload.content !== undefined ? normalizeChordText(command.payload.content) : base.content ?? "",
    comments: command.payload.comments !== undefined ? command.payload.comments : base.comments ?? null,
    bpm: command.payload.bpm !== undefined ? command.payload.bpm : base.bpm ?? null,
    cifraUrl: command.payload.cifraUrl !== undefined ? command.payload.cifraUrl : base.cifraUrl ?? null,
    letraUrl: command.payload.letraUrl !== undefined ? command.payload.letraUrl : base.letraUrl ?? null,
    audioUrl: command.payload.audioUrl !== undefined ? command.payload.audioUrl : base.audioUrl ?? null,
    videoUrl: command.payload.videoUrl !== undefined ? command.payload.videoUrl : base.videoUrl ?? null,
    tags: command.payload.tags !== undefined
      ? sortSongTagNames(prepareSongTags(command.payload.tags).map((t) => t.name))
      : base.tags ?? [],
  };
}

export function isParsedMergePayloadValid(resourceType: string, payload: Record<string, unknown>, isCreate: boolean) {
  if (resourceType === "artist") {
    return isCreate ? createArtistSchema.parse(payload) : updateArtistSchema.parse(payload);
  }
  if (resourceType === "song") {
    return isCreate ? createSongSchema.parse(payload) : updateSongSchema.parse(payload);
  }
  if (resourceType === "schedule") {
    const normalized = normalizeScheduleCommandPayload(payload);
    return isCreate ? CreateScheduleSchema.parse(normalized) : UpdateScheduleSchema.parse(normalized);
  }
  if (resourceType === "worshipOrder") {
    return worshipOrderSchema.parse(payload);
  }
  throw new ValidationError("Tipo de recurso não suportado para mesclagem");
}
