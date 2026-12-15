import type { PermissionEffect, PermissionKey } from "../../../src/constants/permissionContract";

export type Role = "GLOBAL_ADMIN" | "TENANT_ADMIN" | "MINISTRY_LEADER" | "MEMBER";
export type { PermissionEffect, PermissionKey };
export type MemberStatus = "PENDING" | "ACTIVE" | "INACTIVE";
export type AssignmentStatus = "PENDING" | "ACCEPTED" | "DECLINED";
export type NotificationType =
  | "SCHEDULE_ASSIGNED"
  | "SCHEDULE_UPDATED"
  | "SCHEDULE_CANCELLED"
  | "ASSIGNMENT_ROLE_CHANGED"
  | "ASSIGNMENT_REMOVED"
  | "ASSIGNMENT_ACCEPTED"
  | "ASSIGNMENT_DECLINED"
  | "SUBSTITUTION_REQUESTED"
  | "SUBSTITUTION_RESOLVED"
  | "SYNC_CONFLICT_REVIEW";

export interface AppNotification {
  id: string;
  type: NotificationType;
  title: string;
  body: string;
  resourceType: string;
  resourceId: string;
  payload: {
    scheduleId?: string;
    assignmentId?: string;
    date?: string;
    role?: string;
    status?: AssignmentStatus;
    changedFields?: string[];
    [key: string]: unknown;
  };
  readAt?: string | null;
  createdAt: string;
  actor?: { id: string; name: string } | null;
}

export interface Tenant {
  id: string;
  name: string;
  comments?: string | null;
  domain?: string | null;
  isActive?: boolean;
  deletedAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface Instrument {
  iconKey?: string | null;
  id: string;
  name: string;
  colorHex?: string | null;
  tenantId?: string;
  isActive?: boolean;
  deletedAt?: string | null;
  syncRevision?: string | number;
}

export type OnboardingStatus = "not_started" | "dismissed" | "completed";

export interface UserOnboardingState {
  version: string;
  status: OnboardingStatus;
  shouldAutoStart: boolean;
  completedAt?: string | null;
  dismissedAt?: string | null;
  updatedAt?: string | null;
}

export interface User {
  id: string;
  name: string;
  email?: string;
  phone?: string | null;
  avatarUrl?: string | null;
  role: Role;
  tenantId: string | null;
  permissions?: PermissionKey[];
  isActive?: boolean;
  deletedAt?: string | null;
  instruments?: Instrument[];
  onboarding?: UserOnboardingState;
  mfaEnabled?: boolean;
}

export interface Ministry {
  id: string;
  name: string;
  description?: string | null;
  comments?: string | null;
  tenantId: string;
  isActive?: boolean;
  deletedAt?: string | null;
  createdAt: string;
  syncRevision?: string | number;
  _count?: { members: number };
}

export interface MinistryMember {
  id: string;
  userId: string;
  user: Pick<User, "id" | "name" | "email">;
  ministryId: string;
  ministry?: Pick<Ministry, "id" | "name" | "tenantId">;
  roleId?: string | null;
  role?: string | null;
  skills: string[];
  status: MemberStatus;
  joinedAt: string;
  notes?: string | null;
  isLeader: boolean;
  isActive?: boolean;
  deletedAt?: string | null;
  createdAt: string;
}

export interface PaginatedMinistryMembers {
  items: MinistryMember[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

export interface Member {
  id: string;
  name: string;
  email?: string;
  phone?: string | null;
  comments?: string | null;
  avatarUrl?: string | null;
  role: Role;
  tenantId: string | null;
  instruments?: Instrument[];
  onboarding?: UserOnboardingState;
  syncRevision?: string | number;
  ministries: Array<{ ministry: { id: string; name: string }; isLeader: boolean }>;
}

export interface ScheduleMinistry {
  id: string;
  name: string;
}

export interface Schedule {
  readings?: WorshipReading[];
  morningOrders?: Array<{ date: string }>;
  eveningOrders?: Array<{ date: string }>;
  id: string;
  title: string;
  date: string;
  comments?: string | null;
  ministryId: string;
  tenantId: string;
  isActive?: boolean;
  deletedAt?: string | null;
  syncRevision?: string | number;
  ministry?: ScheduleMinistry | null;
  assignments?: ScheduleAssignment[];
  songs?: ScheduleSong[];
}

export type WorshipReading = { id: string; text: string; position: number };

export interface ScheduleAssignment {
  id: string;
  scheduleId: string;
  userId: string;
  role: string;
  status: AssignmentStatus;
  declineReason?: string | null;
  substituteRequestedAt?: string | null;
  substituteResolvedAt?: string | null;
  substituteResolvedById?: string | null;
  substituteResolutionNote?: string | null;
  tenantId?: string;
  isActive?: boolean;
  deletedAt?: string | null;
  syncRevision?: string | number;
  user?: Pick<User, "id" | "name" | "email">;
  schedule: Schedule;
}

export interface ScheduleSong {
  moment?: string;
  momentDescription?: string | null;
  videoUrlOverride?: string | null;
  id: string;
  scheduleId: string;
  songId: string;
  order: number;
  isActive?: boolean;
  deletedAt?: string | null;
  song: Pick<Song, "id" | "title" | "originalKey" | "bpm" | "artistId" | "artist" | "videoUrl">;
}

export type ScheduleSongDetails = {
  songId: string;
  moment: string;
  momentDescription?: string | null;
  videoUrlOverride?: string | null;
};
export type WorshipPeriod = "MORNING" | "EVENING" | null;

export type MySchedule = Omit<ScheduleAssignment, "id" | "scheduleId" | "userId" | "tenantId" | "schedule"> & {
  id?: string;
  assignmentId?: string;
  scheduleId?: string;
  userId?: string;
  tenantId?: string;
  schedule: Omit<Schedule, "tenantId"> & { tenantId?: string };
};

export interface GlobalTenant extends Tenant {
  createdAt: string;
  updatedAt?: string;
  _count: { users: number; ministries: number; schedules: number; instruments: number };
}

export interface GlobalUser extends User {
  email: string;
  tenant?: Tenant | null;
  createdAt: string;
  updatedAt?: string;
}

export interface Permission {
  id: string;
  key: PermissionKey;
  description: string;
  category: string;
  assignable: boolean;
}

export interface UserPermission {
  id: string;
  userId: string;
  tenantId?: string | null;
  permissionId: string;
  permission: Permission;
  grantedById: string;
  effect: PermissionEffect;
  createdAt: string;
}

export interface UserPermissionsResponse {
  user: Pick<User, "id" | "name" | "email" | "role" | "tenantId">;
  grants: UserPermission[];
  baseline: PermissionKey[];
  overrides: UserPermission[];
  effective: PermissionKey[];
}

export interface GlobalMinistry extends Ministry {
  tenant: Tenant;
  _count?: { members: number; schedules: number };
}

export interface Artist {
  id: string;
  name: string;
  normalizedName?: string;
  imageUrl?: string | null;
  tenantId?: string;
  tenant?: Tenant;
  isActive?: boolean;
  deletedAt?: string | null;
  syncRevision?: string | number;
  createdAt: string;
  updatedAt: string;
}

export const MUSICAL_KEYS = [
  "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B",
  "Cm", "C#m", "Dm", "D#m", "Em", "Fm", "F#m", "Gm", "G#m", "Am", "A#m", "Bm",
] as const;

export type MusicalKey = (typeof MUSICAL_KEYS)[number];

export interface Song {
  id: string;
  title: string;
  normalizedTitle?: string;
  composer?: string | null;
  originalKey: MusicalKey;
  content: string;
  comments?: string | null;
  bpm?: number | null;
  cifraUrl?: string | null;
  letraUrl?: string | null;
  audioUrl?: string | null;
  videoUrl?: string | null;
  artistId: string;
  artist: Pick<Artist, "id" | "name" | "imageUrl">;
  tags?: string[];
  isActive?: boolean;
  deletedAt?: string | null;
  syncRevision?: string | number;
  createdAt: string;
  updatedAt: string;
}

export interface GlobalSong extends Song {
  tenantId: string;
  tenant: Tenant;
}

export interface GlobalSchedule {
  id: string;
  title: string;
  date: string;
  ministryId: string;
  tenantId: string;
  isActive?: boolean;
  deletedAt?: string | null;
  tenant: Tenant;
  ministry: Pick<Ministry, "id" | "name">;
  createdAt: string;
  updatedAt: string;
  songs: Array<Pick<ScheduleSong, "id" | "songId" | "order" | "song" | "isActive" | "deletedAt">>;
  assignments: Array<{
    id: string;
    userId: string;
    role: string;
    status: AssignmentStatus;
    isActive?: boolean;
    deletedAt?: string | null;
    user: Pick<User, "id" | "name" | "email">;
  }>;
}

export type GlobalResourceName =
  | "tenants"
  | "users"
  | "ministries"
  | "ministry-members"
  | "member-invites"
  | "instruments"
  | "user-instruments"
  | "artists"
  | "songs"
  | "ministry-songs"
  | "schedules"
  | "schedule-songs"
  | "schedule-assignments"
  | "audit-logs";

export interface AdminResourceListResponse<T = Record<string, unknown>> {
  items: T[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

export interface Pagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface ChurchSummary {
  tenant: Tenant;
  _count: { users: number; ministries: number; schedules: number; instruments: number };
}

export interface ChurchOverview {
  tenant: Tenant;
  members: Member[];
  ministries: Ministry[];
  instruments: Instrument[];
  schedules: Schedule[];
}
