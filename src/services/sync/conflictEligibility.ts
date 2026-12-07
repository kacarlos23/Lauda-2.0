import { Role } from "@prisma/client";
import { isEligibleForAuthentication } from "../../security/authEligibility";
import { effectivePermissionKeys } from "../permissionService";

export type ConflictAccessTarget = {
  authorId: string;
  resourceType: string;
  resourceId: string;
  ministryId: string | null;
  commandType: string;
};

export type ConflictAccessUser = {
  id: string;
  role: Role;
  tenantId?: string | null;
};

export type ConflictAccessResult = {
  canView: boolean;
  canResolve: boolean;
  canRecreate: boolean;
  permissions: Set<string>;
};

type EligibilityDb = {
  ministryMember: {
    findFirst: (args: any) => Promise<{ id: string } | null>;
  };
  scheduleAssignment: {
    findFirst: (args: any) => Promise<{ id: string } | null>;
  };
  user: {
    findMany: (args: any) => Promise<Array<{ id: string; role: Role; tenantId: string | null }>>;
    findFirst: (args: any) => Promise<{
      id: string;
      role: Role;
      tenantId: string | null;
      isActive: boolean;
      deletedAt: Date | null;
      tenant: { isActive: boolean; deletedAt: Date | null } | null;
    } | null>;
  };
  syncConflict: {
    findFirst: (args: any) => Promise<(ConflictAccessTarget & { id: string; tenantId: string }) | null>;
  };
};

async function isActiveMinistryLeader(
  db: Pick<EligibilityDb, "ministryMember">,
  tenantId: string,
  ministryId: string | null,
  userId: string,
): Promise<boolean> {
  if (!ministryId) return false;
  const leadership = await db.ministryMember.findFirst({
    where: {
      tenantId,
      ministryId,
      userId,
      isLeader: true,
      status: "ACTIVE",
      isActive: true,
      deletedAt: null,
      user: { isActive: true, deletedAt: null },
    },
    select: { id: true },
  });
  return Boolean(leadership);
}

export async function resolveConflictAccess(
  db: Pick<EligibilityDb, "ministryMember" | "scheduleAssignment">,
  tenantId: string,
  user: ConflictAccessUser,
  conflict: ConflictAccessTarget,
): Promise<ConflictAccessResult> {
  const effective = await effectivePermissionKeys(
    { id: user.id, role: user.role, tenantId },
    tenantId,
  );
  const permissions = new Set<string>(effective);

  if (conflict.resourceType === "song" || conflict.resourceType === "artist") {
    const canResolve = user.role === Role.GLOBAL_ADMIN || permissions.has("song:edit");
    const canRecreate = user.role === Role.GLOBAL_ADMIN || permissions.has("song:create");
    const canView = canResolve || (conflict.authorId === user.id && permissions.has("song:view"));
    return { canView, canResolve, canRecreate, permissions };
  }

  if (conflict.resourceType === "worshipOrder") {
    const canResolve = user.role === Role.GLOBAL_ADMIN || permissions.has("schedule:edit");
    const canView = canResolve || (conflict.authorId === user.id && permissions.has("schedule:view"));
    return { canView, canResolve, canRecreate: canResolve, permissions };
  }

  if (conflict.resourceType === "schedule") {
    const isAdmin = user.role === Role.GLOBAL_ADMIN;
    const hasScheduleEdit = isAdmin || permissions.has("schedule:edit");
    const hasDelete = isAdmin || permissions.has("schedule:delete");
    const hasAssign = isAdmin || permissions.has("schedule:assign_members");
    const isLeader = user.role === Role.MINISTRY_LEADER
      ? await isActiveMinistryLeader(db, tenantId, conflict.ministryId, user.id)
      : false;

    const canManageByRole = user.role !== Role.MINISTRY_LEADER || isAdmin || isLeader || hasScheduleEdit || hasDelete || hasAssign;

    let canResolve = false;
    if (conflict.commandType === "schedule.delete") {
      canResolve = (isAdmin || permissions.has("schedule:delete") || hasScheduleEdit) && canManageByRole;
    } else if (conflict.commandType === "schedule.assignment.respond") {
      const canManageAssignment = hasScheduleEdit || hasAssign || (user.role === Role.MINISTRY_LEADER && isLeader);
      if (canManageAssignment) {
        canResolve = true;
      } else if (conflict.authorId === user.id && permissions.has("schedule:respond")) {
        const ownAssignment = await db.scheduleAssignment.findFirst({
          where: {
            tenantId,
            scheduleId: conflict.resourceId,
            userId: user.id,
            isActive: true,
            deletedAt: null,
          },
          select: { id: true },
        });
        canResolve = Boolean(ownAssignment);
      }
    } else {
      canResolve = hasScheduleEdit && canManageByRole;
    }

    const canRecreate =
      (isAdmin || permissions.has("schedule:create")) &&
      (user.role !== Role.MINISTRY_LEADER || isLeader || isAdmin);
    const canView =
      canResolve ||
      (conflict.authorId === user.id &&
        (permissions.has("schedule:view") || permissions.has("schedule:respond") || permissions.has("schedule:create")));

    return { canView, canResolve, canRecreate, permissions };
  }

  return { canView: false, canResolve: false, canRecreate: false, permissions };
}

export async function listEligibleConflictReviewers(
  db: EligibilityDb,
  tenantId: string,
  conflict: ConflictAccessTarget,
): Promise<string[]> {
  const candidates = await db.user.findMany({
    where: {
      tenantId,
      isActive: true,
      deletedAt: null,
      tenant: { isActive: true, deletedAt: null },
    },
    select: { id: true, role: true, tenantId: true },
  });

  const eligibleIds: string[] = [];
  for (const candidate of candidates) {
    const access = await resolveConflictAccess(db, tenantId, candidate, conflict);
    if (access.canResolve || (candidate.id === conflict.authorId && access.canView)) {
      eligibleIds.push(candidate.id);
    }
  }
  return eligibleIds;
}

export async function canUserReceiveConflictNotification(
  db: EligibilityDb,
  tenantId: string,
  userId: string,
  conflictId: string,
): Promise<boolean> {
  const [user, conflict] = await Promise.all([
    db.user.findFirst({
      where: { id: userId, tenantId },
      select: {
        id: true,
        role: true,
        tenantId: true,
        isActive: true,
        deletedAt: true,
        tenant: { select: { isActive: true, deletedAt: true } },
      },
    }),
    db.syncConflict.findFirst({
      where: { id: conflictId, tenantId },
      select: {
        id: true,
        tenantId: true,
        authorId: true,
        resourceType: true,
        resourceId: true,
        ministryId: true,
        commandType: true,
      },
    }),
  ]);

  if (!user || !isEligibleForAuthentication(user) || !conflict) {
    return false;
  }

  const access = await resolveConflictAccess(db, tenantId, user, conflict);
  return access.canView || access.canResolve;
}
