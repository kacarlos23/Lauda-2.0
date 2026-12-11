import { Prisma, PrismaClient, Role, SyncChangeOperation } from "@prisma/client";
import { basePrisma } from "../config/prisma";
import {
  enqueueScheduleCancelled,
  enqueueScheduleCreated,
  enqueueScheduleUpdated,
  loadScheduleNotificationSnapshot,
} from "../services/scheduleNotificationService";
import { recordSyncChanges, type SyncCollection } from "../services/sync/syncJournal";

export const adminResourceNames = [
  "tenants",
  "users",
  "ministries",
  "ministry-members",
  "member-invites",
  "instruments",
  "user-instruments",
  "artists",
  "songs",
  "ministry-songs",
  "schedules",
  "schedule-songs",
  "schedule-assignments",
  "audit-logs",
] as const;

export type AdminResourceName = (typeof adminResourceNames)[number];

const tenantSummarySelect = { id: true, name: true, comments: true, domain: true, isActive: true, deletedAt: true, createdAt: true, updatedAt: true } as const;
const tenantMiniSelect = { id: true, name: true } as const;
const userMiniSelect = { id: true, name: true, email: true } as const;
const ministryMiniSelect = { id: true, name: true } as const;
const artistMiniSelect = { id: true, name: true, imageUrl: true } as const;
const songMiniSelect = { id: true, title: true, originalKey: true, bpm: true, artistId: true, artist: { select: { id: true, name: true } } } as const;

const userPublicSelect = {
  id: true,
  name: true,
  email: true,
  phone: true,
  avatarUrl: true,
  comments: true,
  role: true,
  tenantId: true,
  isActive: true,
  deletedAt: true,
  mfaEnabledAt: true,
  createdAt: true,
  updatedAt: true,
  tenant: { select: tenantMiniSelect },
} as const;

const ministryPublicSelect = {
  id: true,
  name: true,
  description: true,
  comments: true,
  tenantId: true,
  isActive: true,
  deletedAt: true,
  createdAt: true,
  updatedAt: true,
  tenant: { select: tenantMiniSelect },
  _count: { select: { members: true, schedules: true } },
} as const;

const instrumentPublicSelect = {
  iconKey: true,
  id: true,
  name: true,
  colorHex: true,
  tenantId: true,
  isActive: true,
  deletedAt: true,
  createdAt: true,
  updatedAt: true,
  tenant: { select: tenantMiniSelect },
} as const;

const artistPublicSelect = {
  id: true,
  name: true,
  normalizedName: true,
  imageUrl: true,
  tenantId: true,
  isActive: true,
  deletedAt: true,
  createdAt: true,
  updatedAt: true,
  tenant: { select: tenantMiniSelect },
} as const;

const songListSelect = {
  id: true,
  title: true,
  normalizedTitle: true,
  composer: true,
  originalKey: true,
  bpm: true,
  cifraUrl: true,
  letraUrl: true,
  audioUrl: true,
  videoUrl: true,
  artistId: true,
  tenantId: true,
  isActive: true,
  deletedAt: true,
  createdAt: true,
  updatedAt: true,
  artist: { select: artistMiniSelect },
  tenant: { select: tenantMiniSelect },
} as const;

const songPublicSelect = {
  ...songListSelect,
  content: true,
  comments: true,
} as const;

const schedulePublicSelect = {
  id: true,
  title: true,
  date: true,
  comments: true,
  tenantId: true,
  ministryId: true,
  isActive: true,
  deletedAt: true,
  createdAt: true,
  updatedAt: true,
  tenant: { select: tenantMiniSelect },
  ministry: { select: ministryMiniSelect },
  songs: {
    orderBy: { order: "asc" },
    select: {
      id: true,
      songId: true,
      order: true,
      isActive: true,
      deletedAt: true,
      song: { select: songMiniSelect },
    },
  },
  assignments: {
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      userId: true,
      role: true,
      status: true,
      isActive: true,
      deletedAt: true,
      user: { select: userMiniSelect },
    },
  },
} as const;

const resourceConfig = {
  tenants: {
    delegate: "tenant",
    tenantField: "id",
    orderBy: { createdAt: "desc" },
    select: { ...tenantSummarySelect, _count: { select: { users: true, ministries: true, schedules: true, instruments: true } } },
  },
  users: { delegate: "user", tenantField: "tenantId", orderBy: { createdAt: "desc" }, select: userPublicSelect },
  ministries: { delegate: "ministry", tenantField: "tenantId", orderBy: [{ tenant: { name: "asc" } }, { name: "asc" }], select: ministryPublicSelect },
  "ministry-members": {
    delegate: "ministryMember",
    tenantField: "tenantId",
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      userId: true,
      ministryId: true,
      tenantId: true,
      roleId: true,
      role: true,
      skills: true,
      status: true,
      joinedAt: true,
      notes: true,
      isLeader: true,
      isActive: true,
      deletedAt: true,
      createdAt: true,
      tenant: { select: tenantMiniSelect },
      user: { select: userMiniSelect },
      ministry: { select: ministryMiniSelect },
    },
  },
  "member-invites": {
    delegate: "memberInvite",
    tenantField: "tenantId",
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      tenantId: true,
      ministryId: true,
      code: true,
      active: true,
      isActive: true,
      deletedAt: true,
      expiresAt: true,
      createdAt: true,
      updatedAt: true,
      tenant: { select: tenantMiniSelect },
      ministry: { select: ministryMiniSelect },
    },
  },
  instruments: { delegate: "instrument", tenantField: "tenantId", orderBy: [{ tenant: { name: "asc" } }, { name: "asc" }], select: instrumentPublicSelect },
  "user-instruments": {
    delegate: "userInstrument",
    tenantField: "tenantId",
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      userId: true,
      instrumentId: true,
      tenantId: true,
      isActive: true,
      deletedAt: true,
      createdAt: true,
      tenant: { select: tenantMiniSelect },
      user: { select: userMiniSelect },
      instrument: { select: { id: true, name: true, colorHex: true, iconKey: true } },
    },
  },
  artists: { delegate: "artist", tenantField: "tenantId", orderBy: [{ tenant: { name: "asc" } }, { name: "asc" }], select: artistPublicSelect },
  songs: { delegate: "song", tenantField: "tenantId", orderBy: { updatedAt: "desc" }, select: songListSelect },
  "ministry-songs": {
    delegate: "ministrySong",
    tenantField: "tenantId",
    orderBy: { id: "desc" },
    select: {
      id: true,
      songId: true,
      ministryId: true,
      tenantId: true,
      isActive: true,
      deletedAt: true,
      tenant: { select: tenantMiniSelect },
      song: { select: songMiniSelect },
      ministry: { select: ministryMiniSelect },
    },
  },
  schedules: { delegate: "schedule", tenantField: "tenantId", orderBy: { date: "desc" }, select: schedulePublicSelect },
  "schedule-songs": {
    delegate: "scheduleSong",
    tenantField: "tenantId",
    orderBy: [{ schedule: { date: "desc" } }, { order: "asc" }],
    select: {
      id: true,
      scheduleId: true,
      songId: true,
      tenantId: true,
      order: true,
      isActive: true,
      deletedAt: true,
      createdAt: true,
      tenant: { select: tenantMiniSelect },
      schedule: { select: { id: true, title: true, date: true } },
      song: { select: songMiniSelect },
    },
  },
  "schedule-assignments": {
    delegate: "scheduleAssignment",
    tenantField: "tenantId",
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      scheduleId: true,
      userId: true,
      role: true,
      tenantId: true,
      status: true,
      isActive: true,
      deletedAt: true,
      createdAt: true,
      tenant: { select: tenantMiniSelect },
      schedule: { select: { id: true, title: true, date: true } },
      user: { select: userMiniSelect },
    },
  },
  "audit-logs": {
    delegate: "adminAuditLog",
    tenantField: "tenantId",
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      actorId: true,
      actorRole: true,
      action: true,
      resource: true,
      resourceId: true,
      tenantId: true,
      payload: true,
      createdAt: true,
      tenant: { select: tenantMiniSelect },
    },
  },
} as const;

type ResourceConfig = (typeof resourceConfig)[AdminResourceName];

export function isAdminResourceName(value: string): value is AdminResourceName {
  return adminResourceNames.includes(value as AdminResourceName);
}

export type AdminListOptions = {
  tenantId?: string;
  search?: string;
  page?: number;
  limit?: number;
};

export class AdminRepository {
  constructor(private readonly db: PrismaClient = basePrisma) {}

  private config(resource: AdminResourceName): ResourceConfig {
    return resourceConfig[resource];
  }

  private delegate(resource: AdminResourceName): any {
    const delegateName = this.config(resource).delegate;
    return (this.db as any)[delegateName];
  }

  private detailSelect(resource: AdminResourceName) {
    return resource === "songs" ? songPublicSelect : this.config(resource).select;
  }

  listResource(resource: AdminResourceName, options: { tenantId?: string; search?: string; page?: number; limit?: number }) {
    const config = this.config(resource);
    const where = this.buildWhere(resource, config, options);
    const page = options.page ?? 1;
    const limit = options.limit ?? 25;
    return this.delegate(resource).findMany({
      where,
      orderBy: config.orderBy,
      skip: (page - 1) * limit,
      take: limit,
      select: config.select,
    });
  }

  countResource(resource: AdminResourceName, options: { tenantId?: string; search?: string }) {
    const config = this.config(resource);
    return this.delegate(resource).count({ where: this.buildWhere(resource, config, options) });
  }

  getResource(resource: AdminResourceName, id: string) {
    return this.delegate(resource).findUnique({ where: { id }, select: this.detailSelect(resource) });
  }

  getResourceScoped(resource: AdminResourceName, id: string, tenantId: string) {
    const config = this.config(resource);
    return this.delegate(resource).findFirst({
      where: { id, [config.tenantField]: tenantId },
      select: this.detailSelect(resource),
    });
  }

  private directSyncCollection(resource: AdminResourceName): SyncCollection | null {
    switch (resource) {
      case "users": return "member";
      case "ministries": return "ministry";
      case "instruments": return "instrument";
      case "artists": return "artist";
      case "songs": return "song";
      case "schedules": return "schedule";
      default: return null;
    }
  }

  private async emitAdminResourceSync(
    tx: any,
    resource: AdminResourceName,
    mode: "create" | "update" | "delete",
    record: Record<string, any> | null | undefined,
  ) {
    if (!record || typeof record.tenantId !== "string") return;
    const tenantId = record.tenantId;
    const direct = this.directSyncCollection(resource);
    if (direct && typeof record.id === "string") {
      const inactive = record.isActive === false || Boolean(record.deletedAt);
      const operation = mode === "delete" || inactive ? SyncChangeOperation.REMOVE : SyncChangeOperation.UPSERT;
      const revision = (typeof record.syncRevision === "number" ? record.syncRevision : 1) + (mode === "delete" ? 1 : 0);
      await recordSyncChanges(tx, tenantId, [{
        collection: direct,
        resourceId: record.id,
        operation,
        revision,
        ...(direct === "schedule" && typeof record.ministryId === "string" ? { ministryId: record.ministryId } : {}),
      }]);
      return;
    }
    if ((resource === "ministry-members" || resource === "user-instruments") && typeof record.userId === "string") {
      const user = await tx.user.update({
        where: { id: record.userId },
        data: { syncRevision: { increment: 1 } },
        select: { id: true, syncRevision: true },
      });
      await recordSyncChanges(tx, tenantId, [{
        collection: "member",
        resourceId: user.id,
        operation: SyncChangeOperation.UPSERT,
        revision: user.syncRevision,
      }]);
      return;
    }
    if (resource === "ministry-songs" && typeof record.songId === "string") {
      const song = await tx.song.update({
        where: { id: record.songId },
        data: { syncRevision: { increment: 1 } },
        select: { id: true, syncRevision: true },
      });
      await recordSyncChanges(tx, tenantId, [{
        collection: "song",
        resourceId: song.id,
        operation: SyncChangeOperation.UPSERT,
        revision: song.syncRevision,
      }]);
    }
  }

  createResource(resource: AdminResourceName, data: Record<string, unknown>) {
    if (typeof this.db.$transaction !== "function") {
      return this.delegate(resource).create({ data, select: this.detailSelect(resource) });
    }
    const delegateName = this.config(resource).delegate;
    return this.db.$transaction(async (tx: any) => {
      const created = await tx[delegateName].create({ data, select: this.detailSelect(resource) });
      await this.emitAdminResourceSync(tx, resource, "create", created);
      return created;
    });
  }

  createScheduleResource(data: Record<string, unknown>, actorId: string) {
    return this.db.$transaction(async (tx) => {
      const created = await tx.schedule.create({
        data: { ...(data as Prisma.ScheduleUncheckedCreateInput), createdById: actorId },
        select: { ...schedulePublicSelect, syncRevision: true },
      });
      const snapshot = await loadScheduleNotificationSnapshot(created.tenantId, created.id, tx);
      if (snapshot) await enqueueScheduleCreated(tx, snapshot, actorId);
      const { syncRevision, ...schedule } = created;
      await recordSyncChanges(tx, created.tenantId, [{
        collection: "schedule",
        resourceId: created.id,
        operation: SyncChangeOperation.UPSERT,
        revision: syncRevision,
        ministryId: created.ministryId,
      }]);
      return schedule;
    });
  }

  mutateScheduleChildResource(
    resource: "schedule-assignments" | "schedule-songs",
    operation: "create" | "update" | "delete",
    actorId: string,
    data: Record<string, unknown> = {},
    id?: string,
  ) {
    return this.db.$transaction(async (tx) => {
      const current = id
        ? resource === "schedule-assignments"
          ? await tx.scheduleAssignment.findUnique({ where: { id }, select: { scheduleId: true, tenantId: true } })
          : await tx.scheduleSong.findUnique({ where: { id }, select: { scheduleId: true, tenantId: true } })
        : null;
      const nextScheduleId = typeof data.scheduleId === "string" ? data.scheduleId : current?.scheduleId;
      const nextTenantId = typeof data.tenantId === "string" ? data.tenantId : current?.tenantId;
      if (!nextScheduleId || !nextTenantId) throw new Error("Escala e igreja são obrigatórias");

      const affected = new Map<string, string>();
      if (current) affected.set(current.scheduleId, current.tenantId);
      affected.set(nextScheduleId, nextTenantId);
      const before = new Map<string, Awaited<ReturnType<typeof loadScheduleNotificationSnapshot>>>();
      for (const [scheduleId, tenantId] of affected) {
        before.set(scheduleId, await loadScheduleNotificationSnapshot(tenantId, scheduleId, tx));
      }

      let result: unknown;
      if (resource === "schedule-assignments") {
        if (operation === "create") {
          result = await tx.scheduleAssignment.create({
            data: { ...(data as Prisma.ScheduleAssignmentUncheckedCreateInput), status: "PENDING" },
            select: resourceConfig["schedule-assignments"].select,
          });
        } else if (operation === "update" && id) {
          result = await tx.scheduleAssignment.update({
            where: { id },
            data: data as Prisma.ScheduleAssignmentUncheckedUpdateInput,
            select: resourceConfig["schedule-assignments"].select,
          });
        } else if (id) {
          result = await tx.scheduleAssignment.delete({
            where: { id },
            select: resourceConfig["schedule-assignments"].select,
          });
        }
      } else if (operation === "create") {
        result = await tx.scheduleSong.create({
          data: data as unknown as Prisma.ScheduleSongUncheckedCreateInput,
          select: resourceConfig["schedule-songs"].select,
        });
      } else if (operation === "update" && id) {
        result = await tx.scheduleSong.update({
          where: { id },
          data: data as Prisma.ScheduleSongUncheckedUpdateInput,
          select: resourceConfig["schedule-songs"].select,
        });
      } else if (id) {
        result = await tx.scheduleSong.delete({
          where: { id },
          select: resourceConfig["schedule-songs"].select,
        });
      }

      for (const [scheduleId, tenantId] of affected) {
        const updatedSchedule = await tx.schedule.update({
          where: { id: scheduleId },
          data: { syncRevision: { increment: 1 } },
          select: { id: true, ministryId: true, syncRevision: true },
        });
        const previous = before.get(scheduleId);
        const after = await loadScheduleNotificationSnapshot(tenantId, scheduleId, tx);
        if (previous && after) await enqueueScheduleUpdated(tx, previous, after, actorId);
        await recordSyncChanges(tx, tenantId, [{
          collection: "schedule",
          resourceId: updatedSchedule.id,
          operation: SyncChangeOperation.UPSERT,
          revision: updatedSchedule.syncRevision,
          ministryId: updatedSchedule.ministryId,
        }]);
      }
      return result;
    });
  }

  updateResource(resource: AdminResourceName, id: string, data: Record<string, unknown>) {
    const direct = this.directSyncCollection(resource);
    const updatePayload = direct ? { ...data, syncRevision: { increment: 1 } } : data;
    if (typeof this.db.$transaction !== "function") {
      return this.delegate(resource).update({ where: { id }, data: updatePayload, select: this.detailSelect(resource) });
    }
    const delegateName = this.config(resource).delegate;
    return this.db.$transaction(async (tx: any) => {
      const updated = await tx[delegateName].update({
        where: { id },
        data: updatePayload,
        select: direct ? { ...this.detailSelect(resource), syncRevision: true } : this.detailSelect(resource),
      });
      await this.emitAdminResourceSync(tx, resource, "update", updated);
      if (direct && updated && "syncRevision" in updated) {
        const { syncRevision: _syncRevision, ...cleaned } = updated;
        return cleaned;
      }
      return updated;
    });
  }

  updateScheduleLifecycle(scheduleId: string, data: Record<string, unknown>, actorId: string) {
    return this.db.$transaction(async (tx) => {
      const current = await tx.schedule.findUniqueOrThrow({ where: { id: scheduleId }, select: { tenantId: true } });
      const before = await loadScheduleNotificationSnapshot(current.tenantId, scheduleId, tx);
      const updated = await tx.schedule.update({
        where: { id: scheduleId },
        data: { ...(data as Prisma.ScheduleUncheckedUpdateInput), syncRevision: { increment: 1 } },
        select: { ...schedulePublicSelect, syncRevision: true },
      });
      const cancelled = data.isActive === false || data.deletedAt instanceof Date;
      if (before && cancelled) {
        await enqueueScheduleCancelled(tx, before, actorId);
      } else if (before) {
        const after = await loadScheduleNotificationSnapshot(current.tenantId, scheduleId, tx);
        if (after) await enqueueScheduleUpdated(tx, before, after, actorId);
      }
      const { syncRevision, ...schedule } = updated;
      await recordSyncChanges(tx, current.tenantId, [{
        collection: "schedule",
        resourceId: scheduleId,
        operation: cancelled ? SyncChangeOperation.REMOVE : SyncChangeOperation.UPSERT,
        revision: syncRevision,
        ministryId: updated.ministryId,
      }]);
      return schedule;
    });
  }

  activateResource(resource: AdminResourceName, id: string) {
    return this.updateResource(resource, id, { isActive: true, deletedAt: null, ...(resource === "member-invites" ? { active: true } : {}) });
  }

  deactivateResource(resource: AdminResourceName, id: string) {
    return this.updateResource(resource, id, { isActive: false, deletedAt: new Date(), ...(resource === "member-invites" ? { active: false } : {}) });
  }

  deleteResource(resource: AdminResourceName, id: string) {
    if (typeof this.db.$transaction !== "function") {
      return this.delegate(resource).delete({ where: { id }, select: this.detailSelect(resource) });
    }
    const delegateName = this.config(resource).delegate;
    const direct = this.directSyncCollection(resource);
    return this.db.$transaction(async (tx: any) => {
      const deleted = await tx[delegateName].delete({
        where: { id },
        select: direct ? { ...this.detailSelect(resource), syncRevision: true } : this.detailSelect(resource),
      });
      await this.emitAdminResourceSync(tx, resource, "delete", deleted);
      if (direct && deleted && "syncRevision" in deleted) {
        const { syncRevision: _syncRevision, ...cleaned } = deleted;
        return cleaned;
      }
      return deleted;
    });
  }

  deleteScheduleResource(scheduleId: string, actorId: string) {
    return this.db.$transaction(async (tx) => {
      const current = await tx.schedule.findUniqueOrThrow({ where: { id: scheduleId }, select: { tenantId: true, syncRevision: true, ministryId: true } });
      const before = await loadScheduleNotificationSnapshot(current.tenantId, scheduleId, tx);
      const deleted = await tx.schedule.delete({ where: { id: scheduleId }, select: schedulePublicSelect });
      if (before) await enqueueScheduleCancelled(tx, before, actorId);
      await recordSyncChanges(tx, current.tenantId, [{
        collection: "schedule",
        resourceId: scheduleId,
        operation: SyncChangeOperation.REMOVE,
        revision: current.syncRevision + 1,
        ministryId: current.ministryId,
      }]);
      return deleted;
    });
  }

  private listWithDefaultLimit(resource: AdminResourceName, input: string | AdminListOptions | undefined, defaultLimit: number) {
    const options = typeof input === "string" ? { tenantId: input } : (input ?? {});
    return this.listResource(resource, {
      ...options,
      page: options.page ?? 1,
      limit: options.limit ?? defaultLimit,
    });
  }

  listTenants(options?: AdminListOptions) {
    return this.listWithDefaultLimit("tenants", options, 200);
  }

  getTenantById(tenantId: string) {
    return this.db.tenant.findUnique({
      where: { id: tenantId },
      select: {
        ...tenantSummarySelect,
        users: { select: userPublicSelect, orderBy: { name: "asc" } },
        ministries: { orderBy: { name: "asc" }, select: ministryPublicSelect },
        instruments: { orderBy: { name: "asc" }, select: instrumentPublicSelect },
        _count: { select: { users: true, ministries: true, schedules: true, instruments: true } },
      },
    });
  }

  updateTenant(tenantId: string, data: Prisma.TenantUpdateInput) {
    return this.updateResource("tenants", tenantId, data as Record<string, unknown>);
  }

  listUsers(tenantIdOrOptions?: string | AdminListOptions) {
    return this.listWithDefaultLimit("users", tenantIdOrOptions, 500);
  }

  findUserById(userId: string) {
    return this.db.user.findUnique({ where: { id: userId }, select: userPublicSelect });
  }

  findUserByEmail(email: string) {
    return this.db.user.findUnique({ where: { email }, select: { id: true } });
  }

  updateUser(userId: string, data: Prisma.UserUpdateInput) {
    return this.updateResource("users", userId, data as Record<string, unknown>);
  }

  countGlobalAdmins() {
    return this.db.user.count({ where: { role: Role.GLOBAL_ADMIN, isActive: true, deletedAt: null } });
  }

  updateUserAndCleanupPermissions(userId: string, data: Prisma.UserUpdateInput, cleanupPermissions: boolean) {
    return this.db.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id: userId },
        data: { ...data, syncRevision: { increment: 1 } },
        select: { ...userPublicSelect, syncRevision: true },
      });
      if (cleanupPermissions) await tx.userPermission.deleteMany({ where: { userId } });
      const { syncRevision, ...user } = updated;
      if (user.tenantId) {
        await recordSyncChanges(tx, user.tenantId, [{
          collection: "member",
          resourceId: user.id,
          operation: user.isActive === false || Boolean(user.deletedAt) ? SyncChangeOperation.REMOVE : SyncChangeOperation.UPSERT,
          revision: syncRevision,
        }]);
      }
      return user;
    });
  }

  listMinistries(options?: AdminListOptions) {
    return this.listWithDefaultLimit("ministries", options, 500);
  }

  findTenantById(tenantId: string) {
    return this.db.tenant.findUnique({ where: { id: tenantId }, select: { id: true } });
  }

  listSongs(tenantIdOrOptions?: string | AdminListOptions) {
    return this.listWithDefaultLimit("songs", tenantIdOrOptions, 500);
  }

  getSongById(songId: string) {
    return this.db.song.findUnique({ where: { id: songId }, select: { id: true, tenantId: true, artistId: true } });
  }

  updateSong(songId: string, data: Prisma.SongUpdateInput) {
    return this.updateResource("songs", songId, data as Record<string, unknown>);
  }

  listSchedules(tenantIdOrOptions?: string | AdminListOptions) {
    return this.listWithDefaultLimit("schedules", tenantIdOrOptions, 500);
  }

  getScheduleById(scheduleId: string) {
    return this.db.schedule.findUnique({
      where: { id: scheduleId },
      select: { id: true, tenantId: true, ministryId: true, assignments: { select: { id: true, userId: true, role: true, status: true } } },
    });
  }

  updateSchedule(
    scheduleId: string,
    data: Prisma.ScheduleUpdateInput,
    songIds?: string[],
    assignments?: Array<{ userId: string; role: string }>,
    actorId?: string,
  ) {
    return this.db.$transaction(async (tx) => {
      const currentSchedule = await tx.schedule.findUnique({ where: { id: scheduleId }, select: { tenantId: true } });
      const before = actorId && currentSchedule ? await loadScheduleNotificationSnapshot(currentSchedule.tenantId, scheduleId, tx) : null;
      const schedule = await tx.schedule.update({
        where: { id: scheduleId },
        data: { ...data, syncRevision: { increment: 1 } },
        select: { id: true, tenantId: true, ministryId: true, syncRevision: true },
      });

      if (songIds) {
        await tx.scheduleSong.deleteMany({ where: { scheduleId } });
        if (songIds.length > 0) {
          await tx.scheduleSong.createMany({ data: songIds.map((songId, order) => ({ scheduleId, songId, tenantId: schedule.tenantId, order })) });
        }
      }

      if (assignments) {
        const existing = await tx.scheduleAssignment.findMany({ where: { scheduleId } });
        const requestedUserIds = new Set(assignments.map((assignment) => assignment.userId));
        await tx.scheduleAssignment.deleteMany({ where: { scheduleId, userId: { notIn: [...requestedUserIds] } } });
        for (const assignment of assignments) {
          const current = existing.find((item) => item.userId === assignment.userId);
          if (!current) {
            await tx.scheduleAssignment.create({ data: { scheduleId, userId: assignment.userId, role: assignment.role, status: "PENDING", tenantId: schedule.tenantId } });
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
              },
            });
          }
        }
      }

      const updated = await tx.schedule.findUniqueOrThrow({ where: { id: scheduleId }, select: schedulePublicSelect });
      if (actorId && before) {
        const after = await loadScheduleNotificationSnapshot(schedule.tenantId, scheduleId, tx);
        if (after) await enqueueScheduleUpdated(tx, before, after, actorId);
      }
      await recordSyncChanges(tx, schedule.tenantId, [{
        collection: "schedule",
        resourceId: schedule.id,
        operation: SyncChangeOperation.UPSERT,
        revision: schedule.syncRevision,
        ministryId: schedule.ministryId,
      }]);
      return updated;
    });
  }

  countSongsByIds(tenantId: string, songIds: string[]) {
    return this.db.song.count({ where: { tenantId, id: { in: songIds } } });
  }

  countUsersByIds(tenantId: string, userIds: string[]) {
    return this.db.user.count({ where: { tenantId, id: { in: userIds }, isActive: true, deletedAt: null } });
  }

  findUsersWithAssignmentRoles(tenantId: string, userIds: string[]) {
    return this.db.user.findMany({
      where: { tenantId, id: { in: userIds }, isActive: true, deletedAt: null },
      select: {
        id: true,
        instruments: {
          where: { isActive: true, deletedAt: null, instrument: { isActive: true, deletedAt: null, tenantId } },
          select: { instrument: { select: { name: true } } },
        },
      },
    });
  }

  getScheduleAssignmentById(id: string) {
    return this.db.scheduleAssignment.findUnique({ where: { id }, select: { id: true, tenantId: true, userId: true, role: true } });
  }

  findMinistryById(tenantId: string, ministryId: string) {
    return this.db.ministry.findFirst({ where: { id: ministryId, tenantId }, select: { id: true } });
  }

  findArtistById(tenantId: string, artistId: string) {
    return this.db.artist.findFirst({ where: { id: artistId, tenantId }, select: { id: true } });
  }

  findTenantIdFor(resource: AdminResourceName, id: string): Promise<{ tenantId: string | null } | null> {
    const config = this.config(resource);
    const tenantField = config.tenantField;
    if (resource === "tenants") return this.db.tenant.findUnique({ where: { id }, select: { id: true } }).then((tenant) => tenant ? { tenantId: tenant.id } : null);
    if (tenantField === "tenantId") return this.delegate(resource).findUnique({ where: { id }, select: { tenantId: true } });
    return Promise.resolve(null);
  }

  findEntityTenant(resource: "users" | "ministries" | "instruments" | "artists" | "songs" | "schedules", id: string) {
    return this.delegate(resource).findUnique({ where: { id }, select: { id: true, tenantId: true } });
  }

  createAuditLog(data: { actorId: string; actorRole: string; action: string; resource: string; resourceId?: string | null; tenantId?: string | null; requestId?: string | null; payload?: Prisma.InputJsonValue }) {
    return this.db.adminAuditLog.create({ data: data as any });
  }

  async cleanupAuditLogs(retentionDays = 90, batchSize = 5000): Promise<{ deletedCount: number; cutoff: Date }> {
    const safeDays = Math.max(1, Math.floor(retentionDays));
    const safeBatch = Math.max(1, Math.min(10_000, Math.floor(batchSize)));
    const cutoff = new Date(Date.now() - safeDays * 24 * 60 * 60 * 1000);
    const staleLogs = await this.db.adminAuditLog.findMany({
      where: { createdAt: { lt: cutoff } },
      select: { id: true },
      orderBy: { createdAt: "asc" },
      take: safeBatch,
    });
    if (!staleLogs.length) {
      return { deletedCount: 0, cutoff };
    }
    const result = await this.db.adminAuditLog.deleteMany({
      where: { id: { in: staleLogs.map((entry) => entry.id) } },
    });
    return { deletedCount: result.count, cutoff };
  }

  private buildWhere(resource: AdminResourceName, config: ResourceConfig, options: { tenantId?: string; search?: string }) {
    const and: Array<Record<string, unknown>> = [];
    if (options.tenantId) {
      and.push(resource === "tenants" ? { id: options.tenantId } : { [config.tenantField]: options.tenantId });
    }

    const search = options.search?.trim();
    if (search) {
      if (resource === "tenants" || resource === "ministries" || resource === "instruments" || resource === "artists") {
        and.push({ name: { contains: search, mode: "insensitive" } });
      } else if (resource === "users") {
        and.push({ OR: [{ name: { contains: search, mode: "insensitive" } }, { email: { contains: search, mode: "insensitive" } }] });
      } else if (resource === "songs" || resource === "schedules") {
        and.push({ title: { contains: search, mode: "insensitive" } });
      } else if (resource === "member-invites") {
        and.push({ code: { contains: search, mode: "insensitive" } });
      } else if (resource === "audit-logs") {
        and.push({ OR: [{ action: { contains: search, mode: "insensitive" } }, { resource: { contains: search, mode: "insensitive" } }] });
      }
    }

    return and.length > 0 ? { AND: and } : undefined;
  }
}
