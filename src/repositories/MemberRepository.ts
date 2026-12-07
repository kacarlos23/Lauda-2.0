import { prisma } from "./prismaClient";
import { basePrisma } from "../config/prisma";
import { NotFoundError } from "../errors/AppError";
import { revokeUserSessionsInTransaction } from "../services/authSessionService";
import { Prisma, Role, SyncChangeOperation } from "@prisma/client";
import { recordSyncChanges } from "../services/sync/syncJournal";
import {
  CURRENT_ONBOARDING_VERSION,
  PrismaOnboardingStatusValue,
  toOnboardingStateView,
  type UserOnboardingRecordLike,
} from "../constants/onboarding";
import { CreateMemberInput, UpdateMemberInput } from "../validators/member.schema";

const userInstrumentInclude = {
  include: {
    instrument: { select: { id: true, name: true, colorHex: true, iconKey: true } },
  },
};

function memberOnboardingInclude(tenantId: string) {
  return {
    where: { tenantId, version: CURRENT_ONBOARDING_VERSION },
    select: {
      version: true,
      status: true,
      completedAt: true,
      dismissedAt: true,
      updatedAt: true,
    },
  };
}

function mapMemberInstruments<T extends { instruments?: Array<{ instrument: { id: string; name: string; colorHex: string | null; iconKey?: string | null } }> }>(
  member: T
) {
  const { instruments = [], ...rest } = member;
  return {
    ...rest,
    instruments: instruments.map((item) => item.instrument),
  };
}

function mapMemberDetails<
  T extends {
    instruments?: Array<{ instrument: { id: string; name: string; colorHex: string | null; iconKey?: string | null } }>;
    onboardings?: UserOnboardingRecordLike[];
  },
>(member: T) {
  const { onboardings = [], ...withoutOnboarding } = member;
  return {
    ...mapMemberInstruments(withoutOnboarding),
    onboarding: toOnboardingStateView(onboardings[0] ?? null),
  };
}

export class MemberRepository {
  constructor(private readonly tenantId: string) {}

  async findAll() {
    const members = await prisma.user.findMany({
      where: { tenantId: this.tenantId, isActive: true, deletedAt: null },
      select: {
        id: true,
        name: true,
        comments: true,
        role: true,
        tenantId: true,
        createdAt: true,
        ministries: {
          include: {
            ministry: { select: { id: true, name: true } },
          },
        },
        instruments: userInstrumentInclude,
      },
      orderBy: { name: "asc" },
    });

    return members.map(mapMemberInstruments);
  }

  async findById(id: string) {
    const member = await prisma.user.findFirst({
      where: { id, tenantId: this.tenantId, isActive: true, deletedAt: null },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        avatarUrl: true,
        comments: true,
        role: true,
        tenantId: true,
        createdAt: true,
        updatedAt: true,
        ministries: {
          include: {
            ministry: { select: { id: true, name: true } },
          },
        },
        instruments: userInstrumentInclude,
        onboardings: memberOnboardingInclude(this.tenantId),
      },
    });

    return member ? mapMemberDetails(member) : null;
  }

  findByEmail(email: string) {
    return prisma.user.findUnique({ where: { email } });
  }

  findMinistryById(ministryId: string) {
    return prisma.ministry.findFirst({
      where: { id: ministryId, tenantId: this.tenantId },
      select: { id: true },
    });
  }

  create(data: CreateMemberInput & { password: string; ministries?: Array<{ ministryId: string; isLeader: boolean }> }) {
    const { name, email, phone, role, password, comments, ministries = [] } = data;
    const select = {
      id: true,
      name: true,
      email: true,
      phone: true,
      avatarUrl: true,
      comments: true,
      role: true,
      tenantId: true,
      createdAt: true,
      ministries: {
        include: {
          ministry: { select: { id: true, name: true } },
        },
        orderBy: { ministry: { name: "asc" as const } },
      },
      instruments: userInstrumentInclude,
      onboardings: memberOnboardingInclude(this.tenantId),
    };

    const onboardingCreate = {
      create: {
        tenantId: this.tenantId,
        version: CURRENT_ONBOARDING_VERSION,
        status: "NOT_STARTED" as const,
      },
    };

    if (ministries.length === 0) {
      return prisma.$transaction(async (tx) => {
        const created = await tx.user.create({
          data: {
            name,
            email,
            phone: phone ?? null,
            role,
            comments: comments ?? null,
            password,
            tenantId: this.tenantId,
            onboardings: onboardingCreate,
          },
          select: { ...select, syncRevision: true },
        });
        const { syncRevision, ...member } = created;
        await recordSyncChanges(tx, this.tenantId, [{
          collection: "member",
          resourceId: member.id,
          operation: SyncChangeOperation.UPSERT,
          revision: syncRevision,
        }]);
        return mapMemberDetails(member);
      });
    }

    return prisma.$transaction(async (tx) => {
      const ministryIds = ministries.map((item) => item.ministryId);
      const found = await tx.ministry.findMany({
        where: { id: { in: ministryIds }, tenantId: this.tenantId },
        select: { id: true },
      });
      if (found.length !== ministryIds.length) {
        throw new NotFoundError("Ministério não encontrado.");
      }

      const created = await tx.user.create({
        data: {
          name,
          email,
          phone: phone ?? null,
          role,
          comments: comments ?? null,
          password,
          tenantId: this.tenantId,
          onboardings: onboardingCreate,
        },
        select: { id: true },
      });

      await tx.ministryMember.createMany({
        data: ministries.map((item) => ({
          userId: created.id,
          ministryId: item.ministryId,
          isLeader: item.isLeader,
          tenantId: this.tenantId,
          status: "ACTIVE",
        })),
        skipDuplicates: true,
      });

      const hydrated = await tx.user.findFirstOrThrow({
        where: { id: created.id, tenantId: this.tenantId },
        select: { ...select, syncRevision: true },
      });
      const { syncRevision, ...member } = hydrated;
      await recordSyncChanges(tx, this.tenantId, [{
        collection: "member",
        resourceId: member.id,
        operation: SyncChangeOperation.UPSERT,
        revision: syncRevision,
      }]);

      return mapMemberDetails(member);
    });
  }

  addMinistry(userId: string, ministryId: string, isLeader: boolean) {
    return prisma.$transaction(async (tx) => {
      const [user, ministry] = await Promise.all([
        tx.user.findFirst({ where: { id: userId, tenantId: this.tenantId }, select: { id: true } }),
        tx.ministry.findFirst({ where: { id: ministryId, tenantId: this.tenantId }, select: { id: true } }),
      ]);

      if (!user || !ministry) {
        return null;
      }

      const membership = await tx.ministryMember.upsert({
        where: { userId_ministryId: { userId, ministryId } },
        update: { isLeader, tenantId: this.tenantId },
        create: { userId, ministryId, isLeader, tenantId: this.tenantId, status: "ACTIVE" },
        include: {
          ministry: { select: { id: true, name: true } },
        },
      });
      const updatedUser = await tx.user.update({
        where: { id: userId },
        data: { syncRevision: { increment: 1 } },
        select: { syncRevision: true },
      });
      await recordSyncChanges(tx, this.tenantId, [{
        collection: "member",
        resourceId: userId,
        operation: SyncChangeOperation.UPSERT,
        revision: updatedUser.syncRevision,
      }]);
      return membership;
    });
  }

  findMinistryIds(ids: string[]) {
    return prisma.ministry.findMany({
      where: { id: { in: ids }, tenantId: this.tenantId },
      select: { id: true },
    });
  }

  async updateProfile(userId: string, data: { name?: string; phone?: string | null; avatarUrl?: string | null }) {
    const count = await prisma.$transaction(async (tx) => {
      const result = await tx.user.updateMany({
        where: { id: userId, tenantId: this.tenantId },
        data: { ...data, syncRevision: { increment: 1 } },
      });
      if (result.count > 0) {
        const updated = await tx.user.findFirst({
          where: { id: userId, tenantId: this.tenantId },
          select: { syncRevision: true },
        });
        if (updated) {
          await recordSyncChanges(tx, this.tenantId, [{
            collection: "member",
            resourceId: userId,
            operation: SyncChangeOperation.UPSERT,
            revision: updated.syncRevision,
          }]);
        }
      }
      return result.count;
    });
    return count ? this.findById(userId) : null;
  }

  async updateMember(userId: string, data: UpdateMemberInput) {
    const count = await prisma.$transaction(async (tx) => {
      const result = await tx.user.updateMany({
        where: { id: userId, tenantId: this.tenantId, isActive: true, deletedAt: null },
        data: { ...data, ...(data.email ? { email: data.email.toLowerCase() } : {}), syncRevision: { increment: 1 } },
      });
      if (result.count > 0) {
        const updated = await tx.user.findFirst({
          where: { id: userId, tenantId: this.tenantId },
          select: { syncRevision: true },
        });
        if (updated) {
          await recordSyncChanges(tx, this.tenantId, [{
            collection: "member",
            resourceId: userId,
            operation: SyncChangeOperation.UPSERT,
            revision: updated.syncRevision,
          }]);
        }
      }
      return result.count;
    });
    return count ? this.findById(userId) : null;
  }

  async deactivateMember(userId: string) {
    const now = new Date();
    return basePrisma.$transaction(async (tx) => {
      const result = await tx.user.updateMany({
        where: { id: userId, tenantId: this.tenantId, isActive: true, deletedAt: null },
        data: { isActive: false, deletedAt: now, syncRevision: { increment: 1 } },
      });
      if (result.count) {
        await tx.ministryMember.updateMany({
          where: { userId, tenantId: this.tenantId, deletedAt: null },
          data: { status: "INACTIVE", isActive: false, isLeader: false, deletedAt: now },
        });
        await revokeUserSessionsInTransaction(tx, userId, "user_deactivated");
        const updated = await tx.user.findFirst({
          where: { id: userId, tenantId: this.tenantId },
          select: { syncRevision: true },
        });
        await recordSyncChanges(tx, this.tenantId, [{
          collection: "member",
          resourceId: userId,
          operation: SyncChangeOperation.REMOVE,
          revision: updated?.syncRevision ?? 1,
        }]);
      }
      return result.count;
    });
  }

  async findInstrumentIds(ids: string[]) {
    return prisma.instrument.findMany({
      where: { id: { in: ids }, tenantId: this.tenantId },
      select: { id: true },
    });
  }

  async replaceInstruments(userId: string, instrumentIds: string[]) {
    const rows = await prisma.$transaction(async (tx) => {
      const user = await tx.user.findFirst({
        where: { id: userId, tenantId: this.tenantId },
        select: { id: true },
      });

      if (!user) {
        return null;
      }

      if (instrumentIds.length > 0) {
        const instruments = await tx.instrument.findMany({
          where: { id: { in: instrumentIds }, tenantId: this.tenantId },
          select: { id: true },
        });

        if (instruments.length !== instrumentIds.length) {
          return null;
        }
      }

      await tx.userInstrument.deleteMany({
        where: { userId, tenantId: this.tenantId },
      });

      if (instrumentIds.length > 0) {
        await tx.userInstrument.createMany({
          data: instrumentIds.map((instrumentId) => ({
            userId,
            instrumentId,
            tenantId: this.tenantId,
          })),
          skipDuplicates: true,
        });
      }

      const updatedUser = await tx.user.update({
        where: { id: userId },
        data: { syncRevision: { increment: 1 } },
        select: { syncRevision: true },
      });
      await recordSyncChanges(tx, this.tenantId, [{
        collection: "member",
        resourceId: userId,
        operation: SyncChangeOperation.UPSERT,
        revision: updatedUser.syncRevision,
      }]);

      return tx.userInstrument.findMany({
        where: { userId, tenantId: this.tenantId },
        include: {
          instrument: { select: { id: true, name: true, colorHex: true, iconKey: true } },
        },
        orderBy: { instrument: { name: "asc" } },
      });
    });

    return rows ? rows.map((row) => row.instrument) : null;
  }

  async updatePermissions(
    userId: string,
    data: { role: Role; ministries: Array<{ ministryId: string; isLeader: boolean }> }
  ) {
    return prisma.$transaction(async (tx) => {
      const user = await tx.user.findFirst({
        where: { id: userId, tenantId: this.tenantId },
        select: { id: true },
      });

      if (!user) {
        return null;
      }

      const ministryIds = data.ministries.map((item) => item.ministryId);
      if (ministryIds.length > 0) {
        const ministries = await tx.ministry.findMany({
          where: { id: { in: ministryIds }, tenantId: this.tenantId },
          select: { id: true },
        });

        if (ministries.length !== ministryIds.length) {
          return null;
        }
      }

      const updatedUser = await tx.user.update({
        where: { id: userId },
        data: { role: data.role, syncRevision: { increment: 1 } },
        select: { syncRevision: true },
      });

      await tx.ministryMember.deleteMany({
        where: { userId, tenantId: this.tenantId, ministryId: { notIn: ministryIds } },
      });

      for (const ministry of data.ministries) {
        await tx.ministryMember.upsert({
          where: { userId_ministryId: { userId, ministryId: ministry.ministryId } },
          update: {
            isLeader: ministry.isLeader,
            status: "ACTIVE",
            tenantId: this.tenantId,
          },
          create: {
            userId,
            ministryId: ministry.ministryId,
            isLeader: ministry.isLeader,
            tenantId: this.tenantId,
            status: "ACTIVE",
          },
        });
      }

      await recordSyncChanges(tx, this.tenantId, [{
        collection: "member",
        resourceId: userId,
        operation: SyncChangeOperation.UPSERT,
        revision: updatedUser.syncRevision,
      }]);

      return tx.user.findFirst({
        where: { id: userId, tenantId: this.tenantId },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          avatarUrl: true,
          comments: true,
          role: true,
          tenantId: true,
          createdAt: true,
          updatedAt: true,
          ministries: {
            include: {
              ministry: { select: { id: true, name: true } },
            },
            orderBy: { ministry: { name: "asc" } },
          },
          instruments: userInstrumentInclude,
          onboardings: memberOnboardingInclude(this.tenantId),
        },
      });
    }).then((member) => (member ? mapMemberDetails(member) : null));
  }

  async findMyOnboarding(userId: string, version: string) {
    const record = await prisma.userOnboarding.findFirst({
      where: { tenantId: this.tenantId, userId, version },
      select: {
        version: true,
        status: true,
        completedAt: true,
        dismissedAt: true,
        updatedAt: true,
      },
    });
    return toOnboardingStateView(record, version);
  }

  async upsertMyOnboarding(userId: string, version: string, nextStatus: PrismaOnboardingStatusValue) {
    const apply = async () => prisma.$transaction(async (tx) => {
      const existing = await tx.userOnboarding.findFirst({
        where: { tenantId: this.tenantId, userId, version },
        select: {
          id: true,
          version: true,
          status: true,
          startedAt: true,
          dismissedAt: true,
          completedAt: true,
          updatedAt: true,
        },
      });
      const now = new Date();

      if (!existing) {
        const created = await tx.userOnboarding.create({
          data: {
            userId,
            tenantId: this.tenantId,
            version,
            status: nextStatus,
            startedAt: now,
            dismissedAt: nextStatus === "DISMISSED" ? now : null,
            completedAt: nextStatus === "COMPLETED" ? now : null,
          },
          select: {
            version: true,
            status: true,
            completedAt: true,
            dismissedAt: true,
            updatedAt: true,
          },
        });
        return toOnboardingStateView(created, version);
      }

      if (existing.status === "COMPLETED") {
        return toOnboardingStateView(existing, version);
      }
      if (existing.status === "DISMISSED" && nextStatus === "NOT_STARTED") {
        return toOnboardingStateView(existing, version);
      }
      if (existing.status === nextStatus) {
        return toOnboardingStateView(existing, version);
      }

      const allowedPreviousStatuses: PrismaOnboardingStatusValue[] =
        nextStatus === "COMPLETED" ? ["NOT_STARTED", "DISMISSED"] : ["NOT_STARTED"];

      await tx.userOnboarding.updateMany({
        where: {
          id: existing.id,
          tenantId: this.tenantId,
          status: { in: allowedPreviousStatuses },
        },
        data: {
          status: nextStatus,
          startedAt: existing.startedAt ?? now,
          ...(nextStatus === "DISMISSED" ? { dismissedAt: now } : {}),
          ...(nextStatus === "COMPLETED" ? { completedAt: now } : {}),
        },
      });

      const current = await tx.userOnboarding.findFirstOrThrow({
        where: { id: existing.id, tenantId: this.tenantId },
        select: {
          version: true,
          status: true,
          completedAt: true,
          dismissedAt: true,
          updatedAt: true,
        },
      });
      return toOnboardingStateView(current, version);
    });

    try {
      return await apply();
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        return apply();
      }
      throw error;
    }
  }
}
