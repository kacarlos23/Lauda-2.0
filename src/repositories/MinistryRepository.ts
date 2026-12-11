import { prisma } from "./prismaClient";
import { CreateMinistryInput, UpdateMinistryInput } from "../validators/ministry.schema";
import { AssignMemberToMinistryInput, ListMinistryMembersInput, UpdateMemberAssignmentInput } from "../validators/member.schema";
import { Prisma, Role, SyncChangeOperation } from "@prisma/client";
import { recordSyncChanges, type SyncChangeEntry } from "../services/sync/syncJournal";

const ministryMemberUserSelect = {
  id: true,
  name: true,
  email: true,
  phone: true,
  role: true,
} satisfies Prisma.UserSelect;

const ministryMemberInclude = {
  user: { select: ministryMemberUserSelect },
  ministry: { select: { id: true, name: true, tenantId: true } },
};

const activeMinistryMembershipWhere = {
  status: "ACTIVE" as const,
  isActive: true,
  deletedAt: null,
};

const activeMinistryMemberWithActiveUserWhere = {
  ...activeMinistryMembershipWhere,
  user: { isActive: true, deletedAt: null },
};

export class MinistryRepository {
  constructor(private readonly tenantId: string) {}

  findAll(user?: { id: string; role: string }) {
    const canSeeAll = user?.role === Role.TENANT_ADMIN || user?.role === Role.GLOBAL_ADMIN;
    const where =
      user && !canSeeAll
        ? { tenantId: this.tenantId, members: { some: { userId: user.id, ...activeMinistryMembershipWhere } } }
        : { tenantId: this.tenantId };

    return prisma.ministry.findMany({
      where,
      include: { _count: { select: { members: { where: activeMinistryMemberWithActiveUserWhere } } } },
      orderBy: { name: "asc" },
    });
  }

  findById(id: string, user?: { id: string; role: string }) {
    const canSeeAll = user?.role === Role.TENANT_ADMIN || user?.role === Role.GLOBAL_ADMIN;
    const where =
      user && !canSeeAll
        ? { id, tenantId: this.tenantId, members: { some: { userId: user.id, ...activeMinistryMembershipWhere } } }
        : { id, tenantId: this.tenantId };

    return prisma.ministry.findFirst({
      where,
      include: {
        members: {
          where: activeMinistryMemberWithActiveUserWhere,
          orderBy: { user: { name: "asc" } },
          include: {
            user: { select: { id: true, name: true, email: true, phone: true } },
          },
        },
      },
    });
  }

  create(data: CreateMinistryInput) {
    return prisma.$transaction(async (tx) => {
      const created = await tx.ministry.create({
        data: { ...data, tenantId: this.tenantId },
      });
      await recordSyncChanges(tx, this.tenantId, [{
        collection: "ministry",
        resourceId: created.id,
        operation: SyncChangeOperation.UPSERT,
        revision: created.syncRevision,
      }]);
      return created;
    });
  }

  update(id: string, data: UpdateMinistryInput) {
    return prisma.$transaction(async (tx) => {
      const result = await tx.ministry.updateMany({
        where: { id, tenantId: this.tenantId },
        data: { ...data, syncRevision: { increment: 1 } },
      });
      if (result.count > 0) {
        const updated = await tx.ministry.findFirst({
          where: { id, tenantId: this.tenantId },
          select: { id: true, syncRevision: true },
        });
        if (updated) {
          await recordSyncChanges(tx, this.tenantId, [{
            collection: "ministry",
            resourceId: updated.id,
            operation: SyncChangeOperation.UPSERT,
            revision: updated.syncRevision,
          }]);
        }
      }
      return result;
    });
  }

  delete(id: string) {
    return prisma.$transaction(async (tx) => {
      const existing = await tx.ministry.findFirst({
        where: { id, tenantId: this.tenantId },
        select: { id: true, syncRevision: true },
      });
      const schedules = await tx.schedule.findMany({
        where: { ministryId: id, tenantId: this.tenantId },
        select: { id: true, syncRevision: true },
      });
      await tx.scheduleAssignment.deleteMany({
        where: { tenantId: this.tenantId, schedule: { ministryId: id, tenantId: this.tenantId } },
      });
      await tx.schedule.deleteMany({
        where: { ministryId: id, tenantId: this.tenantId },
      });
      await tx.ministryMember.deleteMany({
        where: { ministryId: id, tenantId: this.tenantId },
      });
      await tx.ministrySong.deleteMany({
        where: { ministryId: id, tenantId: this.tenantId },
      });
      await tx.memberInvite.deleteMany({
        where: { ministryId: id, tenantId: this.tenantId },
      });

      const deleted = await tx.ministry.deleteMany({
        where: { id, tenantId: this.tenantId },
      });

      if (deleted.count > 0) {
        const syncChanges: SyncChangeEntry[] = schedules.map((schedule) => ({
          collection: "schedule",
          resourceId: schedule.id,
          operation: SyncChangeOperation.REMOVE,
          revision: schedule.syncRevision + 1,
          ministryId: id,
        }));
        syncChanges.push({
          collection: "ministry",
          resourceId: id,
          operation: SyncChangeOperation.REMOVE,
          revision: (existing?.syncRevision ?? 1) + 1,
        });
        await recordSyncChanges(tx, this.tenantId, syncChanges);
      }

      return deleted;
    });
  }

  private async bumpMemberRevision(tx: Pick<typeof prisma, "user" | "syncChange"> & Record<string, unknown>, userId: string) {
    const updated = await tx.user.update({
      where: { id: userId },
      data: { syncRevision: { increment: 1 } },
      select: { syncRevision: true },
    });
    await recordSyncChanges(tx, this.tenantId, [{
      collection: "member",
      resourceId: userId,
      operation: SyncChangeOperation.UPSERT,
      revision: updated.syncRevision,
    }]);
  }

  addMember(ministryId: string, userId: string, isLeader: boolean) {
    return prisma.$transaction(async (tx) => {
      const [ministry, user] = await Promise.all([
        tx.ministry.findFirst({ where: { id: ministryId, tenantId: this.tenantId }, select: { id: true } }),
        tx.user.findFirst({ where: { id: userId, tenantId: this.tenantId }, select: { id: true } }),
      ]);

      if (!ministry || !user) {
        return null;
      }

      const membership = await tx.ministryMember.upsert({
        where: { userId_ministryId: { userId, ministryId } },
        update: {
          isLeader,
          status: "ACTIVE",
          isActive: true,
          deletedAt: null,
          tenantId: this.tenantId,
        },
        create: { userId, ministryId, isLeader, tenantId: this.tenantId, status: "ACTIVE" },
      });
      await this.bumpMemberRevision(tx, userId);
      return membership;
    });
  }

  removeMember(ministryId: string, userId: string) {
    return prisma.$transaction(async (tx) => {
      const result = await tx.ministryMember.deleteMany({
        where: { userId, ministryId, tenantId: this.tenantId },
      });
      if (result.count > 0) {
        await this.bumpMemberRevision(tx, userId);
      }
      return result;
    });
  }

  findUserById(userId: string) {
    return prisma.user.findFirst({
      where: { id: userId, tenantId: this.tenantId },
      select: { id: true, name: true, email: true, role: true, tenantId: true },
    });
  }

  findAssignmentById(assignmentId: string) {
    return prisma.ministryMember.findFirst({
      where: { id: assignmentId, tenantId: this.tenantId },
      include: ministryMemberInclude,
    });
  }

  findAssignmentByUserAndMinistry(userId: string, ministryId: string) {
    return prisma.ministryMember.findFirst({
      where: { userId, ministryId, tenantId: this.tenantId },
      include: ministryMemberInclude,
    });
  }

  createMembership(ministryId: string, userId: string) {
    return prisma.$transaction(async (tx) => {
      const [ministry, user] = await Promise.all([
        tx.ministry.findFirst({ where: { id: ministryId, tenantId: this.tenantId }, select: { id: true } }),
        tx.user.findFirst({ where: { id: userId, tenantId: this.tenantId }, select: { id: true } }),
      ]);

      if (!ministry || !user) {
        return null;
      }

      const created = await tx.ministryMember.create({
        data: {
          userId,
          ministryId,
          tenantId: this.tenantId,
          isLeader: false,
          status: "ACTIVE",
        },
        include: ministryMemberInclude,
      });
      await this.bumpMemberRevision(tx, userId);
      return created;
    });
  }

  assignMemberToMinistry(data: AssignMemberToMinistryInput) {
    const { userId, ministryId, roleId, role, skills, status, notes, isLeader } = data;

    return prisma.$transaction(async (tx) => {
      const [ministry, user] = await Promise.all([
        tx.ministry.findFirst({ where: { id: ministryId, tenantId: this.tenantId }, select: { id: true } }),
        tx.user.findFirst({ where: { id: userId, tenantId: this.tenantId }, select: { id: true } }),
      ]);

      if (!ministry || !user) {
        return null;
      }

      const created = await tx.ministryMember.create({
        data: {
          userId,
          ministryId,
          tenantId: this.tenantId,
          roleId: roleId ?? null,
          role: role ?? null,
          skills,
          status,
          notes: notes ?? null,
          isLeader,
        },
        include: ministryMemberInclude,
      });
      await this.bumpMemberRevision(tx, userId);
      return created;
    });
  }

  async updateMemberAssignment(assignmentId: string, data: Omit<UpdateMemberAssignmentInput, "assignmentId">) {
    const { roleId, role, skills, status, notes, isLeader } = data;

    const updated = await prisma.$transaction(async (tx) => {
      const result = await tx.ministryMember.updateMany({
        where: { id: assignmentId, tenantId: this.tenantId },
        data: {
          ...(roleId !== undefined ? { roleId } : {}),
          ...(role !== undefined ? { role } : {}),
          ...(skills !== undefined ? { skills } : {}),
          ...(status !== undefined ? { status } : {}),
          ...(notes !== undefined ? { notes } : {}),
          ...(status !== undefined && status !== "ACTIVE"
            ? { isLeader: false }
            : isLeader !== undefined
              ? { isLeader }
              : {}),
        },
      });

      if (result.count === 0) {
        return null;
      }

      const assignment = await tx.ministryMember.findFirst({
        where: { id: assignmentId, tenantId: this.tenantId },
        include: ministryMemberInclude,
      });
      if (assignment) {
        await this.bumpMemberRevision(tx, assignment.userId);
      }
      return assignment;
    });

    return updated;
  }

  async getMinistryMembers(ministryId: string, filters: ListMinistryMembersInput) {
    const search = filters.search?.trim();
    const where: Prisma.MinistryMemberWhereInput = {
      ministryId,
      tenantId: this.tenantId,
      ...(filters.status ? { status: filters.status } : {}),
      ...(search
        ? {
            user: {
              OR: [
                { name: { contains: search, mode: "insensitive" } },
                { email: { contains: search, mode: "insensitive" } },
              ],
            },
          }
        : {}),
    };

    const skip = (filters.page - 1) * filters.limit;
    const [items, total] = await prisma.$transaction([
      prisma.ministryMember.findMany({
        where,
        include: ministryMemberInclude,
        orderBy: [{ status: "asc" }, { user: { name: "asc" } }],
        skip,
        take: filters.limit,
      }),
      prisma.ministryMember.count({ where }),
    ]);

    return {
      items,
      pagination: {
        page: filters.page,
        limit: filters.limit,
        total,
        totalPages: Math.ceil(total / filters.limit),
      },
    };
  }

  getMemberAssignments(userId: string, tenantId: string) {
    return prisma.ministryMember.findMany({
      where: { userId, tenantId },
      include: ministryMemberInclude,
      orderBy: [{ ministry: { name: "asc" } }],
    });
  }

  removeMemberFromMinistry(assignmentId: string) {
    return prisma.$transaction(async (tx) => {
      const assignment = await tx.ministryMember.findFirst({
        where: { id: assignmentId, tenantId: this.tenantId },
        select: { userId: true },
      });
      const result = await tx.ministryMember.deleteMany({
        where: { id: assignmentId, tenantId: this.tenantId },
      });
      if (result.count > 0 && assignment) {
        await this.bumpMemberRevision(tx, assignment.userId);
      }
      return result;
    });
  }
}
