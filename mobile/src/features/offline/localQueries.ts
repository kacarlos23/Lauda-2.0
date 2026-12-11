import { richTextToPlainText } from "../../../../src/contracts/richText";
import type {
  AppNotification,
  Artist,
  Instrument,
  Member,
  Ministry,
  Pagination,
  Schedule,
  ScheduleAssignment,
  Song,
  WorshipReading,
} from "../../types";
import type { OfflineDatabase } from "./contracts";

export type OfflineWorshipOrder = {
  date: string;
  churchName?: string | null;
  morning: Schedule | null;
  evening: Schedule | null;
  syncRevision?: string | number;
};

export type OfflineSongTagCountResult = {
  items: Array<{ id: string; name: string; count: number }>;
  untaggedCount: number;
};

export type OfflineSongQueryOptions = {
  search?: string;
  page?: number;
  limit?: number;
  artistId?: string;
  originalKey?: string;
  ministryId?: string;
  tags?: string[];
  untagged?: boolean;
  includeTagCounts?: boolean;
};

export type OfflineScheduleQueryOptions = {
  search?: string;
  ministryId?: string;
  status?: string;
  dateFrom?: string;
  dateTo?: string;
};

export function normalizeSearchText(value?: string | null): string {
  return (value ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("pt-BR");
}

export function foldThemeSearch(value?: string | null): string {
  return normalizeSearchText(value).normalize("NFD").replace(/\p{M}/gu, "");
}

export function parseSongSearchQuery(value = "") {
  const normalized = normalizeSearchText(value);
  const themeOnly = normalized.startsWith("#");
  const term = themeOnly ? normalized.slice(1).trim() : normalized;
  return {
    term,
    foldedTerm: foldThemeSearch(term),
    themeOnly,
    themeTerm: foldThemeSearch(term),
  };
}

function paginate<T>(items: T[], page = 1, limit = 20): { items: T[]; pagination: Pagination } {
  const safeLimit = Math.max(1, limit);
  const safePage = Math.max(1, page);
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / safeLimit));
  const boundedPage = Math.min(safePage, totalPages);
  const start = (boundedPage - 1) * safeLimit;
  return {
    items: items.slice(start, start + safeLimit),
    pagination: { page: boundedPage, limit: safeLimit, total, totalPages },
  };
}

function enrichSong(data: Record<string, unknown>, artistsById: Map<string, Artist>): Song & { ministryIds?: string[] } {
  const song = data as unknown as Song & { ministryIds?: string[] };
  const artistRecord = song.artistId ? artistsById.get(song.artistId) : undefined;
  return {
    ...song,
    artist: artistRecord
      ? { id: artistRecord.id, name: artistRecord.name, imageUrl: artistRecord.imageUrl ?? null }
      : song.artist ?? { id: song.artistId, name: "Artista", imageUrl: null },
    tags: Array.isArray(song.tags) ? song.tags : [],
  };
}

function songMatchesBaseFilters(
  song: Song & { ministryIds?: string[] },
  options: OfflineSongQueryOptions,
): boolean {
  if (options.artistId && song.artistId !== options.artistId) return false;
  if (options.originalKey && song.originalKey !== options.originalKey) return false;
  if (options.ministryId) {
    const ministryIds = Array.isArray(song.ministryIds) ? song.ministryIds : [];
    if (!ministryIds.includes(options.ministryId)) return false;
  }

  const parsed = parseSongSearchQuery(options.search ?? "");
  if (parsed.themeOnly) {
    if (!parsed.themeTerm) return true;
    return (song.tags ?? []).some((tag) => foldThemeSearch(tag).includes(parsed.themeTerm));
  }

  if (parsed.term) {
    const haystack = foldThemeSearch(
      [
        song.title,
        song.artist?.name ?? "",
        song.composer ?? "",
        song.originalKey ?? "",
        richTextToPlainText(song.comments),
        ...(song.tags ?? []),
      ].join(" "),
    );
    if (!haystack.includes(parsed.foldedTerm)) return false;
  }

  return true;
}

function songMatchesTagFilter(song: Song, options: OfflineSongQueryOptions): boolean {
  const songTags = song.tags ?? [];
  if (options.untagged) {
    return songTags.length === 0;
  }
  if (options.tags?.length) {
    const foldedSongTags = new Set(songTags.map((t) => foldThemeSearch(t)));
    return options.tags.every((wanted) => foldedSongTags.has(foldThemeSearch(wanted)));
  }
  return true;
}

async function computeTagCountsForSongs(
  db: OfflineDatabase,
  accountKey: string,
  baseMatchingSongs: Array<Song>,
): Promise<OfflineSongTagCountResult> {
  const tagRecords = await db.listRecords(accountKey, "songTag");
  const tagIdByFolded = new Map<string, { id: string; name: string }>();
  for (const row of tagRecords) {
    const data = row.data as { id?: string; name?: string };
    if (data.name) {
      tagIdByFolded.set(foldThemeSearch(data.name), { id: data.id ?? row.id, name: data.name });
    }
  }

  const countMap = new Map<string, { id: string; name: string; count: number }>();
  let untaggedCount = 0;

  for (const song of baseMatchingSongs) {
    const tags = song.tags ?? [];
    if (tags.length === 0) {
      untaggedCount += 1;
      continue;
    }
    for (const tagName of tags) {
      const folded = foldThemeSearch(tagName);
      const known = tagIdByFolded.get(folded);
      const existing = countMap.get(folded);
      if (existing) {
        existing.count += 1;
      } else {
        countMap.set(folded, {
          id: known?.id ?? `tag:${folded}`,
          name: known?.name ?? tagName,
          count: 1,
        });
      }
    }
  }

  const items = Array.from(countMap.values()).sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  return { items, untaggedCount };
}

export async function queryOfflineSongs(
  db: OfflineDatabase,
  accountKey: string,
  options: OfflineSongQueryOptions = {},
): Promise<{
  items: Song[];
  pagination: Pagination;
  tagCounts?: OfflineSongTagCountResult;
}> {
  const [songRows, artistRows] = await Promise.all([
    db.listRecords(accountKey, "song"),
    db.listRecords(accountKey, "artist"),
  ]);

  const artistsById = new Map<string, Artist>();
  for (const row of artistRows) {
    artistsById.set(row.id, row.data as unknown as Artist);
  }

  const allSongs = songRows.map((row) => enrichSong(row.data, artistsById));
  const baseMatching = allSongs.filter((song) => songMatchesBaseFilters(song, options));
  const fullyMatching = baseMatching
    .filter((song) => songMatchesTagFilter(song, options))
    .sort((a, b) => a.title.localeCompare(b.title, "pt-BR", { sensitivity: "base" }));

  const paged = paginate(fullyMatching, options.page ?? 1, options.limit ?? 20);
  const tagCounts = options.includeTagCounts
    ? await computeTagCountsForSongs(db, accountKey, baseMatching)
    : undefined;

  return {
    items: paged.items,
    pagination: paged.pagination,
    ...(tagCounts ? { tagCounts } : {}),
  };
}

export async function getOfflineSong(
  db: OfflineDatabase,
  accountKey: string,
  songId: string,
): Promise<Song | null> {
  const [songRow, artistRows] = await Promise.all([
    db.getRecord(accountKey, "song", songId),
    db.listRecords(accountKey, "artist"),
  ]);
  if (!songRow) return null;
  const artistsById = new Map<string, Artist>();
  for (const row of artistRows) {
    artistsById.set(row.id, row.data as unknown as Artist);
  }
  return enrichSong(songRow.data, artistsById);
}

export async function queryOfflineArtists(
  db: OfflineDatabase,
  accountKey: string,
  search = "",
  page = 1,
  limit = 20,
): Promise<{ items: Artist[]; pagination: Pagination }> {
  const rows = await db.listRecords(accountKey, "artist");
  const foldedSearch = foldThemeSearch(search);
  const filtered = rows
    .map((row) => row.data as unknown as Artist)
    .filter((artist) => !foldedSearch || foldThemeSearch(artist.name).includes(foldedSearch))
    .sort((a, b) => a.name.localeCompare(b.name, "pt-BR", { sensitivity: "base" }));
  return paginate(filtered, page, limit);
}

export async function queryOfflineSongTagCounts(
  db: OfflineDatabase,
  accountKey: string,
  search = "",
  options: OfflineSongQueryOptions = {},
): Promise<OfflineSongTagCountResult> {
  const [songRows, artistRows] = await Promise.all([
    db.listRecords(accountKey, "song"),
    db.listRecords(accountKey, "artist"),
  ]);
  const artistsById = new Map<string, Artist>();
  for (const row of artistRows) {
    artistsById.set(row.id, row.data as unknown as Artist);
  }
  const allSongs = songRows.map((row) => enrichSong(row.data, artistsById));
  const matching = allSongs.filter((song) => songMatchesBaseFilters(song, { ...options, search }));
  return computeTagCountsForSongs(db, accountKey, matching);
}

function dateInBounds(dateValue: string, dateFrom?: string, dateTo?: string): boolean {
  const timestamp = new Date(dateValue).getTime();
  if (!Number.isFinite(timestamp)) return true;

  if (dateFrom) {
    const startMs = dateFrom.includes("T")
      ? new Date(dateFrom).getTime()
      : new Date(`${dateFrom}T00:00:00.000Z`).getTime();
    if (Number.isFinite(startMs) && timestamp < startMs) return false;
  }

  if (dateTo) {
    const endMs = dateTo.includes("T")
      ? new Date(dateTo).getTime()
      : new Date(`${dateTo}T23:59:59.999Z`).getTime();
    if (Number.isFinite(endMs) && timestamp > endMs) return false;
  }

  return true;
}

function scheduleMatchesSearch(schedule: Schedule, query?: string): boolean {
  const foldedQuery = foldThemeSearch(query);
  if (!foldedQuery) return true;
  const memberNames = (schedule.assignments ?? []).map((a) => `${a.user?.name ?? ""} ${a.role}`).join(" ");
  const songTitles = (schedule.songs ?? []).map((s) => `${s.song?.title ?? ""} ${s.song?.artist?.name ?? ""}`).join(" ");
  const haystack = foldThemeSearch(
    `${schedule.title} ${schedule.ministry?.name ?? ""} ${richTextToPlainText(schedule.comments)} ${memberNames} ${songTitles}`,
  );
  return haystack.includes(foldedQuery);
}

function hydrateSchedule(
  scheduleData: Record<string, unknown>,
  ministriesById: Map<string, Ministry>,
  songsById: Map<string, Song>,
  artistsById: Map<string, Artist>,
): Schedule {
  const raw = scheduleData as unknown as Schedule;
  const ministry = raw.ministryId ? ministriesById.get(raw.ministryId) : undefined;
  const hydratedSongs = (raw.songs ?? []).map((entry) => {
    const latestSong = songsById.get(entry.songId);
    if (!latestSong) return entry;
    const latestArtist = latestSong.artistId ? artistsById.get(latestSong.artistId) : undefined;
    return {
      ...entry,
      song: {
        id: latestSong.id,
        title: latestSong.title,
        originalKey: latestSong.originalKey,
        bpm: latestSong.bpm ?? null,
        artistId: latestSong.artistId,
        videoUrl: latestSong.videoUrl ?? null,
        artist: latestArtist
          ? { id: latestArtist.id, name: latestArtist.name, imageUrl: latestArtist.imageUrl ?? null }
          : latestSong.artist,
      },
    };
  });

  return {
    ...raw,
    readings: Array.isArray(raw.readings) ? (raw.readings as WorshipReading[]) : [],
    ministry: ministry ? { id: ministry.id, name: ministry.name } : raw.ministry ?? null,
    songs: hydratedSongs,
    assignments: raw.assignments ?? [],
  };
}

export async function queryOfflineSchedules(
  db: OfflineDatabase,
  accountKey: string,
  options: OfflineScheduleQueryOptions = {},
): Promise<Schedule[]> {
  const [scheduleRows, ministryRows, songRows, artistRows] = await Promise.all([
    db.listRecords(accountKey, "schedule"),
    db.listRecords(accountKey, "ministry"),
    db.listRecords(accountKey, "song"),
    db.listRecords(accountKey, "artist"),
  ]);

  const ministriesById = new Map<string, Ministry>(ministryRows.map((r) => [r.id, r.data as unknown as Ministry]));
  const songsById = new Map<string, Song>(songRows.map((r) => [r.id, r.data as unknown as Song]));
  const artistsById = new Map<string, Artist>(artistRows.map((r) => [r.id, r.data as unknown as Artist]));

  return scheduleRows
    .map((row) => hydrateSchedule(row.data, ministriesById, songsById, artistsById))
    .filter((schedule) => {
      if (options.ministryId && schedule.ministryId !== options.ministryId) return false;
      if (!dateInBounds(schedule.date, options.dateFrom, options.dateTo)) return false;
      if (!scheduleMatchesSearch(schedule, options.search)) return false;
      return true;
    })
    .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
}

export async function getOfflineSchedule(
  db: OfflineDatabase,
  accountKey: string,
  scheduleId: string,
): Promise<Schedule | null> {
  const [row, ministryRows, songRows, artistRows] = await Promise.all([
    db.getRecord(accountKey, "schedule", scheduleId),
    db.listRecords(accountKey, "ministry"),
    db.listRecords(accountKey, "song"),
    db.listRecords(accountKey, "artist"),
  ]);
  if (!row) return null;
  const ministriesById = new Map<string, Ministry>(ministryRows.map((r) => [r.id, r.data as unknown as Ministry]));
  const songsById = new Map<string, Song>(songRows.map((r) => [r.id, r.data as unknown as Song]));
  const artistsById = new Map<string, Artist>(artistRows.map((r) => [r.id, r.data as unknown as Artist]));
  return hydrateSchedule(row.data, ministriesById, songsById, artistsById);
}

export async function queryOfflineMySchedules(
  db: OfflineDatabase,
  accountKey: string,
  userId: string,
  options: OfflineScheduleQueryOptions = {},
): Promise<ScheduleAssignment[]> {
  const schedules = await queryOfflineSchedules(db, accountKey, {
    search: options.search,
    ministryId: options.ministryId,
    dateFrom: options.dateFrom,
    dateTo: options.dateTo,
  });

  const assignments: ScheduleAssignment[] = [];
  for (const schedule of schedules) {
    for (const entry of schedule.assignments ?? []) {
      if (entry.userId !== userId) continue;
      if (options.status && entry.status !== options.status) continue;
      assignments.push({
        ...entry,
        schedule,
      });
    }
  }
  return assignments;
}

export async function getOfflineWorshipOrder(
  db: OfflineDatabase,
  accountKey: string,
  date: string,
): Promise<OfflineWorshipOrder | null> {
  const row = await db.getRecord(accountKey, "worshipOrder", date);
  if (!row) return null;
  const raw = row.data as unknown as OfflineWorshipOrder;
  return {
    date: raw.date ?? date,
    churchName: raw.churchName ?? null,
    morning: raw.morning ?? null,
    evening: raw.evening ?? null,
    syncRevision: raw.syncRevision ?? row.revision,
  };
}

export async function listOfflineMinistries(db: OfflineDatabase, accountKey: string): Promise<Ministry[]> {
  const rows = await db.listRecords(accountKey, "ministry");
  return rows
    .map((row) => row.data as unknown as Ministry)
    .sort((a, b) => a.name.localeCompare(b.name, "pt-BR", { sensitivity: "base" }));
}

export async function getOfflineMinistry(
  db: OfflineDatabase,
  accountKey: string,
  ministryId: string,
): Promise<Ministry | null> {
  const row = await db.getRecord(accountKey, "ministry", ministryId);
  return row ? (row.data as unknown as Ministry) : null;
}

export async function listOfflineInstruments(db: OfflineDatabase, accountKey: string): Promise<Instrument[]> {
  const rows = await db.listRecords(accountKey, "instrument");
  return rows
    .map((row) => row.data as unknown as Instrument)
    .sort((a, b) => a.name.localeCompare(b.name, "pt-BR", { sensitivity: "base" }));
}

export async function listOfflineMembers(
  db: OfflineDatabase,
  accountKey: string,
  search = "",
): Promise<Member[]> {
  const rows = await db.listRecords(accountKey, "member");
  const foldedSearch = foldThemeSearch(search);
  return rows
    .map((row) => row.data as unknown as Member)
    .filter((member) => {
      if (!foldedSearch) return true;
      const haystack = foldThemeSearch(
        `${member.name} ${member.role} ${(member.instruments ?? []).map((i) => i.name).join(" ")}`,
      );
      return haystack.includes(foldedSearch);
    })
    .sort((a, b) => a.name.localeCompare(b.name, "pt-BR", { sensitivity: "base" }));
}

export async function listOfflineNotifications(
  db: OfflineDatabase,
  accountKey: string,
): Promise<{ items: AppNotification[]; unreadCount: number }> {
  const rows = await db.listRecords(accountKey, "notification");
  const now = Date.now();
  const items = rows
    .map((row) => row.data as unknown as AppNotification & { expiresAt?: string })
    .filter((item) => !item.expiresAt || new Date(item.expiresAt).getTime() > now)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  const unreadCount = items.filter((item) => !item.readAt).length;
  return { items, unreadCount };
}
