import { sortSongTagNames } from "../../constants/songTags";
import { normalizeSongContent } from "../../utils/chordText";
import { parseReadings } from "../worshipOrderItems";
import { formatRevision } from "./syncJournal";

export const syncSongSelect = {
  id: true,
  title: true,
  normalizedTitle: true,
  composer: true,
  originalKey: true,
  content: true,
  comments: true,
  bpm: true,
  cifraUrl: true,
  letraUrl: true,
  audioUrl: true,
  videoUrl: true,
  artistId: true,
  createdAt: true,
  updatedAt: true,
  syncRevision: true,
  artist: { select: { id: true, name: true, imageUrl: true } },
  tags: { select: { tag: { select: { name: true } } } },
  ministries: {
    where: { isActive: true, deletedAt: null },
    select: { ministryId: true },
  },
} as const;

export const syncArtistSelect = {
  id: true,
  name: true,
  normalizedName: true,
  imageUrl: true,
  createdAt: true,
  updatedAt: true,
  syncRevision: true,
} as const;

export const syncSongTagSelect = {
  id: true,
  name: true,
  normalizedName: true,
  syncRevision: true,
} as const;

export const syncInstrumentSelect = {
  id: true,
  name: true,
  colorHex: true,
  iconKey: true,
  tenantId: true,
  syncRevision: true,
} as const;

export const syncMinistrySelect = {
  id: true,
  name: true,
  description: true,
  comments: true,
  tenantId: true,
  createdAt: true,
  syncRevision: true,
  _count: {
    select: {
      members: {
        where: {
          status: "ACTIVE" as const,
          isActive: true,
          deletedAt: null,
          user: { isActive: true, deletedAt: null },
        },
      },
    },
  },
} as const;

export const syncScheduleInclude = (tenantId: string) => ({
  morningOrders: { select: { date: true } },
  eveningOrders: { select: { date: true } },
  ministry: { select: { id: true, name: true } },
  assignments: {
    where: { tenantId, isActive: true, deletedAt: null },
    orderBy: { createdAt: "asc" as const },
    include: { user: { select: { id: true, name: true } } },
  },
  songs: {
    where: {
      tenantId,
      isActive: true,
      deletedAt: null,
      song: { tenantId, isActive: true, deletedAt: null, artist: { tenantId, isActive: true, deletedAt: null } },
    },
    orderBy: { order: "asc" as const },
    include: {
      song: {
        select: {
          id: true,
          title: true,
          videoUrl: true,
          originalKey: true,
          bpm: true,
          artistId: true,
          artist: { select: { id: true, name: true, imageUrl: true } },
        },
      },
    },
  },
});

export const syncMemberSelect = {
  id: true,
  name: true,
  comments: true,
  role: true,
  tenantId: true,
  createdAt: true,
  syncRevision: true,
  ministries: {
    where: { isActive: true, deletedAt: null },
    include: { ministry: { select: { id: true, name: true } } },
  },
  instruments: {
    where: { isActive: true, deletedAt: null },
    include: { instrument: { select: { id: true, name: true, colorHex: true, iconKey: true } } },
  },
} as const;

export function serializeSyncSong(song: {
  id: string;
  title: string;
  normalizedTitle: string;
  composer: string | null;
  originalKey: string;
  content: string;
  comments: string | null;
  bpm: number | null;
  cifraUrl: string | null;
  letraUrl: string | null;
  audioUrl: string | null;
  videoUrl: string | null;
  artistId: string;
  createdAt: Date;
  updatedAt: Date;
  syncRevision: number;
  artist: { id: string; name: string; imageUrl: string | null };
  tags: Array<{ tag: { name: string } }>;
  ministries?: Array<{ ministryId: string }>;
}) {
  const { tags, ministries = [], syncRevision, ...rest } = song;
  const normalized = normalizeSongContent(rest);
  return {
    ...normalized,
    tags: sortSongTagNames(tags.map((entry) => entry.tag.name)),
    ministryIds: ministries.map((entry) => entry.ministryId),
    syncRevision: formatRevision(syncRevision),
  };
}

export function serializeSyncArtist(artist: {
  id: string;
  name: string;
  normalizedName: string;
  imageUrl: string | null;
  createdAt: Date;
  updatedAt: Date;
  syncRevision: number;
}) {
  const { syncRevision, ...rest } = artist;
  return {
    ...rest,
    syncRevision: formatRevision(syncRevision),
  };
}

export function serializeSyncSongTag(tag: {
  id: string;
  name: string;
  normalizedName: string;
  syncRevision: number;
}) {
  const { syncRevision, ...rest } = tag;
  return {
    ...rest,
    syncRevision: formatRevision(syncRevision),
  };
}

export function serializeSyncInstrument(instrument: {
  id: string;
  name: string;
  colorHex: string | null;
  iconKey: string | null;
  tenantId: string;
  syncRevision: number;
}) {
  const { syncRevision, ...rest } = instrument;
  return {
    ...rest,
    syncRevision: formatRevision(syncRevision),
  };
}

export function serializeSyncMinistry(ministry: {
  id: string;
  name: string;
  description: string | null;
  comments: string | null;
  tenantId: string;
  createdAt: Date;
  syncRevision: number;
  _count?: { members: number };
}) {
  const { syncRevision, ...rest } = ministry;
  return {
    ...rest,
    syncRevision: formatRevision(syncRevision),
  };
}

export function serializeSyncSchedule(schedule: {
  id: string;
  title: string;
  date: Date;
  comments: string | null;
  ministryId: string;
  tenantId: string;
  readings: unknown;
  syncRevision: number;
  createdAt: Date;
  updatedAt: Date;
  morningOrders?: Array<{ date: string }>;
  eveningOrders?: Array<{ date: string }>;
  ministry?: { id: string; name: string } | null;
  assignments?: Array<{
    id: string;
    scheduleId: string;
    userId: string;
    role: string;
    status: string;
    declineReason: string | null;
    substituteRequestedAt: Date | null;
    substituteResolvedAt: Date | null;
    substituteResolvedById: string | null;
    substituteResolutionNote: string | null;
    syncRevision: number;
    user?: { id: string; name: string } | null;
  }>;
  songs?: Array<{
    id: string;
    scheduleId: string;
    songId: string;
    order: number;
    moment: string;
    momentDescription: string | null;
    videoUrlOverride: string | null;
    song: {
      id: string;
      title: string;
      videoUrl: string | null;
      originalKey: string;
      bpm: number | null;
      artistId: string;
      artist: { id: string; name: string; imageUrl: string | null };
    };
  }>;
}) {
  const { syncRevision, assignments = [], readings, ...rest } = schedule;
  return {
    ...rest,
    readings: parseReadings(readings),
    assignments: assignments.map((assignment) => ({
      ...assignment,
      syncRevision: formatRevision(assignment.syncRevision),
    })),
    syncRevision: formatRevision(syncRevision),
  };
}

export function serializeSyncWorshipOrder(order: {
  id: string;
  date: string;
  morningScheduleId: string | null;
  eveningScheduleId: string | null;
  updatedAt: Date;
  syncRevision: number;
  churchName: string | null;
  morning: ReturnType<typeof serializeSyncSchedule> | null;
  evening: ReturnType<typeof serializeSyncSchedule> | null;
}) {
  return {
    id: order.date,
    worshipOrderId: order.id,
    date: order.date,
    morningScheduleId: order.morningScheduleId,
    eveningScheduleId: order.eveningScheduleId,
    updatedAt: order.updatedAt,
    churchName: order.churchName,
    morning: order.morning,
    evening: order.evening,
    syncRevision: formatRevision(order.syncRevision),
  };
}

export function serializeSyncMember(member: {
  id: string;
  name: string;
  comments: string | null;
  role: string;
  tenantId: string | null;
  createdAt: Date;
  syncRevision: number;
  ministries: Array<{ ministry: { id: string; name: string }; isLeader: boolean }>;
  instruments: Array<{ instrument: { id: string; name: string; colorHex: string | null; iconKey: string | null } }>;
}) {
  const { syncRevision, instruments, ...rest } = member;
  return {
    ...rest,
    instruments: instruments.map((entry) => entry.instrument),
    syncRevision: formatRevision(syncRevision),
  };
}

export function serializeSyncNotification(notification: {
  id: string;
  type: string;
  title: string;
  body: string;
  resourceType: string;
  resourceId: string;
  payload: unknown;
  readAt: Date | null;
  createdAt: Date;
  expiresAt: Date;
  actor: { id: string; name: string } | null;
}) {
  return {
    ...notification,
    syncRevision: "1",
  };
}
