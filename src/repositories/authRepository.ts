import { Prisma, Role, SyncChangeOperation, User } from "@prisma/client";
import { DEFAULT_INSTRUMENTS } from "../constants/defaultInstruments";
import { CURRENT_ONBOARDING_VERSION, PrismaOnboardingStatusValue } from "../constants/onboarding";
import { prisma } from "./prismaClient";
import { basePrisma } from "../config/prisma";
import { writeAdminAuditEvent } from "../audit/adminAudit";
import { revokeUserSessionsInTransaction } from "../services/authSessionService";
import { recordSyncChanges } from "../services/sync/syncJournal";

export type AuthUserOnboarding = {
  tenantId: string;
  version: string;
  status: PrismaOnboardingStatusValue;
  completedAt: Date | null;
  dismissedAt: Date | null;
  updatedAt: Date;
};

const userOnboardingSelect = {
  where: { version: CURRENT_ONBOARDING_VERSION },
  select: {
    tenantId: true,
    version: true,
    status: true,
    completedAt: true,
    dismissedAt: true,
    updatedAt: true,
  },
} as const;

export type AuthUser = Pick<User, "id" | "name" | "email" | "password" | "phone" | "avatarUrl" | "role" | "tenantId" | "isActive" | "deletedAt" | "mfaSecretEncrypted" | "mfaEnabledAt"> & {
  instruments?: Array<{ instrument: { id: string; name: string; colorHex: string | null; iconKey?: string | null } }>;
  tenant?: { id: string; name: string; isActive: boolean; deletedAt: Date | null } | null;
  onboardings?: AuthUserOnboarding[];
};

export class AuthRepository {
  /**
   * Finds a user by e-mail for authentication.
   *
   * @param email User e-mail address.
   * @returns The matching user or null.
   */
  async findUserByEmail(email: string): Promise<AuthUser | null> {
    return prisma.user.findUnique({
      where: { email },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        avatarUrl: true,
        password: true,
        role: true,
        isActive: true,
        deletedAt: true,
        tenantId: true,
        mfaSecretEncrypted: true,
        mfaEnabledAt: true,
        tenant: { select: { id: true, name: true, isActive: true, deletedAt: true } },
        instruments: {
          include: {
            instrument: { select: { id: true, name: true, colorHex: true, iconKey: true } },
          },
        },
        onboardings: userOnboardingSelect,
      },
    });
  }

  /**
   * Finds a user by id for refresh-token validation.
   *
   * @param id User id from the refresh-token payload.
   * @returns The matching user or null.
   */
  async findUserById(id: string): Promise<AuthUser | null> {
    return prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        avatarUrl: true,
        password: true,
        role: true,
        isActive: true,
        deletedAt: true,
        tenantId: true,
        mfaSecretEncrypted: true,
        mfaEnabledAt: true,
        tenant: { select: { id: true, name: true, isActive: true, deletedAt: true } },
        instruments: {
          include: {
            instrument: { select: { id: true, name: true, colorHex: true, iconKey: true } },
          },
        },
        onboardings: userOnboardingSelect,
      },
    });
  }

  /**
   * Creates a tenant and its first administrator in a single Prisma write.
   *
   * @param data Tenant registration data.
   * @returns Tenant with created administrator.
   */
  async createTenantWithAdmin(data: {
    churchName: string;
    name: string;
    email: string;
    hashedPassword: string;
  }) {
    return prisma.$transaction(async (tx) => {
      const tenant = await tx.tenant.create({
        data: {
          name: data.churchName,
          users: {
            create: {
              name: data.name,
              email: data.email,
              password: data.hashedPassword,
              role: "TENANT_ADMIN",
            },
          },
          instruments: {
            create: DEFAULT_INSTRUMENTS.map((instrument) => ({
              name: instrument.name,
              colorHex: instrument.colorHex,
            })),
          },
        },
        include: { users: true },
      });

      const adminUser = tenant.users[0];
      const onboarding = await tx.userOnboarding.create({
        data: {
          userId: adminUser.id,
          tenantId: tenant.id,
          version: CURRENT_ONBOARDING_VERSION,
          status: "NOT_STARTED",
        },
        select: {
          tenantId: true,
          version: true,
          status: true,
          completedAt: true,
          dismissedAt: true,
          updatedAt: true,
        },
      });

      return {
        ...tenant,
        users: [{ ...adminUser, onboardings: [onboarding] }],
      };
    });
  }

  async findActiveMemberInviteByCode(code: string) {
    return prisma.memberInvite.findFirst({
      where: {
        code,
        active: true,
        isActive: true,
        deletedAt: null,
        tenant: { isActive: true, deletedAt: null },
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
      include: {
        tenant: { select: { id: true, name: true } },
        ministry: { select: { id: true, name: true } },
      },
    });
  }

  async findCurrentMemberInvite(tenantId: string, ministryId?: string) {
    return prisma.memberInvite.findFirst({
      where: {
        tenantId,
        ministryId: ministryId ?? null,
        active: true,
        isActive: true,
        deletedAt: null,
        tenant: { isActive: true, deletedAt: null },
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        code: true,
        active: true,
        expiresAt: true,
        createdAt: true,
        ministryId: true,
        ministry: { select: { id: true, name: true } },
      },
    });
  }

  async createMemberInvite(tenantId: string, code: string, ministryId?: string) {
    return prisma.memberInvite.create({
      data: { tenantId, code, ministryId: ministryId ?? null },
      select: {
        id: true,
        code: true,
        active: true,
        expiresAt: true,
        createdAt: true,
        ministryId: true,
        ministry: { select: { id: true, name: true } },
      },
    });
  }

  async deactivateMemberInvites(tenantId: string, ministryId?: string) {
    return prisma.memberInvite.updateMany({
      where: { tenantId, ministryId: ministryId ?? null, active: true },
      data: { active: false },
    });
  }

  async findMinistryById(tenantId: string, ministryId: string) {
    return prisma.ministry.findFirst({
      where: { id: ministryId, tenantId },
      select: { id: true, name: true },
    });
  }

  async createPublicMember(data: {
    tenantId: string;
    name: string;
    email: string;
    phone?: string;
    hashedPassword: string;
    ministryId?: string | null;
  }): Promise<AuthUser> {
    return prisma.$transaction(async (tx) => {
      if (data.ministryId) {
        const ministry = await tx.ministry.findFirst({
          where: { id: data.ministryId, tenantId: data.tenantId },
          select: { id: true },
        });

        if (!ministry) {
          throw new Error("Ministry not found in tenant");
        }
      }

      const createdUser = await tx.user.create({
        data: {
          tenantId: data.tenantId,
          name: data.name,
          email: data.email,
          phone: data.phone ?? null,
          password: data.hashedPassword,
          role: "MEMBER",
          onboardings: {
            create: {
              tenantId: data.tenantId,
              version: CURRENT_ONBOARDING_VERSION,
              status: "NOT_STARTED",
            },
          },
          ministries: data.ministryId
            ? {
                create: {
                  tenantId: data.tenantId,
                  ministryId: data.ministryId,
                  isLeader: false,
                },
              }
            : undefined,
        },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          avatarUrl: true,
          password: true,
          role: true,
          isActive: true,
          deletedAt: true,
          tenantId: true,
          mfaSecretEncrypted: true,
          mfaEnabledAt: true,
          instruments: {
            include: {
              instrument: { select: { id: true, name: true, colorHex: true, iconKey: true } },
            },
          },
          onboardings: userOnboardingSelect,
        },
      });
      await recordSyncChanges(tx, data.tenantId, [{
        collection: "member",
        resourceId: createdUser.id,
        operation: SyncChangeOperation.UPSERT,
        revision: 1,
      }]);
      return createdUser;
    });
  }

  async addUserToMinistry(data: { tenantId: string; userId: string; ministryId: string }) {
    return prisma.$transaction(async (tx) => {
      const [user, ministry] = await Promise.all([
        tx.user.findFirst({ where: { id: data.userId, tenantId: data.tenantId }, select: { id: true } }),
        tx.ministry.findFirst({ where: { id: data.ministryId, tenantId: data.tenantId }, select: { id: true } }),
      ]);

      if (!user || !ministry) {
        return null;
      }

      const membership = await tx.ministryMember.upsert({
        where: { userId_ministryId: { userId: data.userId, ministryId: data.ministryId } },
        update: {},
        create: {
          tenantId: data.tenantId,
          userId: data.userId,
          ministryId: data.ministryId,
          isLeader: false,
        },
      });
      const updatedUser = await tx.user.update({
        where: { id: data.userId },
        data: { syncRevision: { increment: 1 } },
        select: { syncRevision: true },
      });
      await recordSyncChanges(tx, data.tenantId, [{
        collection: "member",
        resourceId: data.userId,
        operation: SyncChangeOperation.UPSERT,
        revision: updatedUser.syncRevision,
      }]);
      return membership;
    });
  }

  async savePasswordResetChallenge(data: {
    userId: string;
    tokenHmac: string;
    challengeId: string;
    pepperVersion: number;
    expiresAt: Date;
  }) {
    return prisma.user.update({
      where: { id: data.userId },
      data: {
        resetPasswordToken: data.tokenHmac,
        resetPasswordChallengeId: data.challengeId,
        resetPasswordPepperVersion: data.pepperVersion,
        resetPasswordAttempts: 0,
        resetPasswordConsumedAt: null,
        resetPasswordExpires: data.expiresAt,
      },
    });
  }

  async savePendingMfaSecret(userId: string, encryptedSecret: string) {
    return basePrisma.user.updateMany({
      where: { id: userId, isActive: true, deletedAt: null },
      data: { mfaSecretEncrypted: encryptedSecret, mfaEnabledAt: null },
    });
  }

  async enableMfa(userId: string) {
    return basePrisma.user.updateMany({
      where: { id: userId, mfaSecretEncrypted: { not: null }, isActive: true, deletedAt: null },
      data: { mfaEnabledAt: new Date() },
    });
  }

  async saveInitialGlobalAdminMfaSecret(userId: string, encryptedSecret: string) {
    return basePrisma.user.updateMany({
      where: {
        id: userId,
        role: Role.GLOBAL_ADMIN,
        mfaEnabledAt: null,
        isActive: true,
        deletedAt: null,
      },
      data: { mfaSecretEncrypted: encryptedSecret, mfaEnabledAt: null },
    });
  }

  async enableInitialGlobalAdminMfa(userId: string, enabledAt: Date) {
    return basePrisma.$transaction(async (tx) => {
      const updated = await tx.user.updateMany({
        where: {
          id: userId,
          role: Role.GLOBAL_ADMIN,
          mfaEnabledAt: null,
          mfaSecretEncrypted: { not: null },
          isActive: true,
          deletedAt: null,
        },
        data: { mfaEnabledAt: enabledAt },
      });
      if (updated.count === 1) {
        await writeAdminAuditEvent(tx, {
          actorId: userId,
          actorRole: Role.GLOBAL_ADMIN,
          action: "global_admin_mfa_bootstrapped",
          resource: "users",
          resourceId: userId,
          payload: { method: "login_enrollment" },
        });
      }
      return updated;
    });
  }

  async findUserForPasswordReset(email: string) {
    return prisma.user.findUnique({
      where: { email },
      select: {
        id: true,
        resetPasswordToken: true,
        resetPasswordChallengeId: true,
        resetPasswordPepperVersion: true,
        resetPasswordAttempts: true,
        resetPasswordConsumedAt: true,
        resetPasswordExpires: true,
      },
    });
  }

  async recordInvalidPasswordResetAttempt(data: {
    userId: string;
    challengeId: string;
    maxAttempts: number;
    now: Date;
  }) {
    return prisma.user.updateMany({
      where: {
        id: data.userId,
        resetPasswordChallengeId: data.challengeId,
        resetPasswordConsumedAt: null,
        resetPasswordExpires: { gt: data.now },
        resetPasswordAttempts: { lt: data.maxAttempts },
      },
      data: { resetPasswordAttempts: { increment: 1 } },
    });
  }

  async invalidatePasswordResetChallenge(data: {
    userId: string;
    challengeId: string;
    now: Date;
  }) {
    return prisma.user.updateMany({
      where: {
        id: data.userId,
        resetPasswordChallengeId: data.challengeId,
      },
      data: {
        resetPasswordToken: null,
        resetPasswordChallengeId: null,
        resetPasswordPepperVersion: null,
        resetPasswordExpires: null,
        resetPasswordConsumedAt: data.now,
      },
    });
  }

  async consumePasswordResetChallenge(data: {
    userId: string;
    challengeId: string;
    tokenHmac: string;
    maxAttempts: number;
    now: Date;
    hashedPassword: string;
  }) {
    return basePrisma.$transaction(async (tx) => {
      const result = await tx.user.updateMany({
        where: {
          id: data.userId,
          resetPasswordChallengeId: data.challengeId,
          resetPasswordToken: data.tokenHmac,
          resetPasswordConsumedAt: null,
          resetPasswordExpires: { gt: data.now },
          resetPasswordAttempts: { lt: data.maxAttempts },
        },
        data: {
          password: data.hashedPassword,
          resetPasswordToken: null,
          resetPasswordChallengeId: null,
          resetPasswordPepperVersion: null,
          resetPasswordExpires: null,
          resetPasswordConsumedAt: data.now,
        },
      });
      if (result.count === 1) {
        await revokeUserSessionsInTransaction(tx, data.userId, "password_reset");
      }
      return result;
    });
  }

  async changePasswordAndRevokeSessions(userId: string, hashedPassword: string) {
    return basePrisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: userId }, data: { password: hashedPassword } });
      await revokeUserSessionsInTransaction(tx, userId, "password_changed");
    });
  }
}
