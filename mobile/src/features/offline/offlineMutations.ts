import type {
  Artist,
  AssignmentStatus,
  Member,
  Ministry,
  MusicalKey,
  Schedule,
  ScheduleAssignment,
  ScheduleSongDetails,
  Song,
  WorshipPeriod,
  WorshipReading,
} from "../../types";
import type {
  OfflineDatabase,
  PendingOperationRecord,
  StoredOfflineRecord,
  SyncCollection,
  SyncCommand,
} from "./contracts";
import type { OfflineWorshipOrder } from "./localQueries";
import { getOfflineDatabase } from "./database";
import { generateOfflineUuid } from "./uuid";

type WorshipOrderSlotPayload = {
  scheduleId: string;
  readings?: WorshipReading[];
  songs: Array<{
    songId: string;
    moment: string;
    momentDescription?: string | null;
    videoUrlOverride?: string | null;
  }>;
} | null;

export type OfflineCommandMeta = {
  resourceType: SyncCollection;
  resourceId: string;
  touchedKeys: string[];
  referencedKeys: string[];
  label: string;
};

function commandMeta(command: SyncCommand): OfflineCommandMeta {
  switch (command.type) {
    case "artist.create":
      return {
        resourceType: "artist",
        resourceId: command.id,
        touchedKeys: [`artist::${command.id}`],
        referencedKeys: [`artist::${command.id}`],
        label: `Criar artista "${command.payload.name}"`,
      };
    case "artist.update":
      return {
        resourceType: "artist",
        resourceId: command.id,
        touchedKeys: [`artist::${command.id}`],
        referencedKeys: [`artist::${command.id}`],
        label: "Atualizar artista",
      };
    case "song.create":
      return {
        resourceType: "song",
        resourceId: command.id,
        touchedKeys: [`song::${command.id}`],
        referencedKeys: [`song::${command.id}`, `artist::${command.payload.artistId}`],
        label: `Criar música "${command.payload.title}"`,
      };
    case "song.update":
      return {
        resourceType: "song",
        resourceId: command.id,
        touchedKeys: [`song::${command.id}`],
        referencedKeys: [
          `song::${command.id}`,
          ...(command.payload.artistId ? [`artist::${command.payload.artistId}`] : []),
        ],
        label: "Atualizar música",
      };
    case "song.delete":
      return {
        resourceType: "song",
        resourceId: command.id,
        touchedKeys: [`song::${command.id}`],
        referencedKeys: [`song::${command.id}`],
        label: "Excluir música",
      };
    case "song.tag.change":
      return {
        resourceType: "song",
        resourceId: command.id,
        touchedKeys: [`song::${command.id}`],
        referencedKeys: [`song::${command.id}`],
        label: `Atualizar tema "${command.payload.name}"`,
      };
    case "song.tags.batch": {
      const songKeys = command.payload.songIds.map((id) => `song::${id}`);
      return {
        resourceType: "song",
        resourceId: command.payload.songIds[0],
        touchedKeys: songKeys,
        referencedKeys: songKeys,
        label: `Atualizar temas em ${command.payload.songIds.length} música(s)`,
      };
    }
    case "schedule.create": {
      const refs = [
        `schedule::${command.id}`,
        `ministry::${command.payload.ministryId}`,
        ...command.payload.songIds.map((id) => `song::${id}`),
      ];
      return {
        resourceType: "schedule",
        resourceId: command.id,
        touchedKeys: [`schedule::${command.id}`],
        referencedKeys: refs,
        label: `Criar escala "${command.payload.title}"`,
      };
    }
    case "schedule.update": {
      const refs = [
        `schedule::${command.id}`,
        ...(command.payload.ministryId ? [`ministry::${command.payload.ministryId}`] : []),
        ...(command.payload.songIds ?? []).map((id) => `song::${id}`),
      ];
      return {
        resourceType: "schedule",
        resourceId: command.id,
        touchedKeys: [`schedule::${command.id}`],
        referencedKeys: refs,
        label: "Atualizar escala",
      };
    }
    case "schedule.delete":
      return {
        resourceType: "schedule",
        resourceId: command.id,
        touchedKeys: [`schedule::${command.id}`],
        referencedKeys: [`schedule::${command.id}`],
        label: "Excluir escala",
      };
    case "schedule.assignment.respond":
      return {
        resourceType: "schedule",
        resourceId: command.scheduleId,
        touchedKeys: [`schedule::${command.scheduleId}`, `assignment::${command.assignmentId}`],
        referencedKeys: [`schedule::${command.scheduleId}`, `assignment::${command.assignmentId}`],
        label: "Responder participação na escala",
      };
    case "schedule.substitution.resolve":
      return {
        resourceType: "schedule",
        resourceId: command.scheduleId,
        touchedKeys: [`schedule::${command.scheduleId}`, `assignment::${command.assignmentId}`],
        referencedKeys: [`schedule::${command.scheduleId}`, `assignment::${command.assignmentId}`],
        label: "Resolver substituição na escala",
      };
    case "worshipOrder.save": {
      const touched = [`worshipOrder::${command.date}`];
      const refs = [`worshipOrder::${command.date}`];
      for (const slot of [command.payload.morning, command.payload.evening]) {
        if (!slot) continue;
        touched.push(`schedule::${slot.scheduleId}`);
        refs.push(`schedule::${slot.scheduleId}`);
        for (const item of slot.songs) {
          refs.push(`song::${item.songId}`);
        }
      }
      return {
        resourceType: "worshipOrder",
        resourceId: command.date,
        touchedKeys: Array.from(new Set(touched)),
        referencedKeys: Array.from(new Set(refs)),
        label: `Salvar Ordem de Culto (${command.date})`,
      };
    }
  }
}

function resolveDependencies(existingOps: PendingOperationRecord[], referencedKeys: string[]): string[] {
  const refSet = new Set(referencedKeys);
  const deps: string[] = [];
  for (const op of existingOps) {
    if (op.status === "invalid") continue;
    const touchesRef =
      refSet.has(`${op.resourceType}::${op.resourceId}`) ||
      (op.touchedKeys ?? []).some((key) => refSet.has(key));
    if (touchesRef) {
      deps.push(op.operationId);
    }
  }
  return Array.from(new Set(deps)).slice(-25);
}

function buildPendingOperation(
  accountKey: string,
  command: SyncCommand,
  existingOps: PendingOperationRecord[],
  baseRevisions: Record<string, string>,
  baseSnapshot?: Record<string, unknown>,
): PendingOperationRecord {
  const meta = commandMeta(command);
  const dependsOn = resolveDependencies(existingOps, meta.referencedKeys);
  return {
    accountKey,
    operationId: generateOfflineUuid(),
    dependsOn,
    baseRevisions,
    ...(baseSnapshot ? { baseSnapshot } : {}),
    command,
    resourceType: meta.resourceType,
    resourceId: meta.resourceId,
    touchedKeys: meta.touchedKeys,
    label: meta.label,
    createdAt: new Date().toISOString(),
    attempts: 0,
    nextRetryAt: null,
    status: "pending",
    lastError: null,
    conflictId: null,
  };
}

function cleanText(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ");
}

function makeRecord(
  accountKey: string,
  collection: SyncCollection,
  id: string,
  revision: string,
  data: Record<string, unknown>,
): StoredOfflineRecord {
  return {
    accountKey,
    collection,
    id,
    revision,
    data,
    updatedAt: new Date().toISOString(),
    pendingLocal: true,
  };
}

export async function enqueueOfflineArtistCreate(
  accountKey: string,
  payload: { name: string; imageUrl?: string | null },
  db: OfflineDatabase = getOfflineDatabase(),
): Promise<{ artist: Artist; operation: PendingOperationRecord }> {
  const id = generateOfflineUuid();
  const now = new Date().toISOString();
  const cleanName = cleanText(payload.name);
  const artist: Artist & { syncRevision?: string } = {
    id,
    name: cleanName,
    normalizedName: cleanName.toLocaleLowerCase("pt-BR"),
    imageUrl: payload.imageUrl ?? null,
    createdAt: now,
    updatedAt: now,
    syncRevision: "1",
  };
  const command: SyncCommand = { type: "artist.create", id, payload: { name: cleanName, imageUrl: payload.imageUrl ?? null } };

  let operation!: PendingOperationRecord;
  await db.runInTransaction(async (tx) => {
    const existingOps = await tx.listPendingOperations(accountKey);
    operation = buildPendingOperation(accountKey, command, existingOps, {});
    await tx.upsertLocalRecord(makeRecord(accountKey, "artist", id, "1", artist as unknown as Record<string, unknown>));
    await tx.upsertPendingOperation(operation);
  });

  return { artist, operation };
}

export async function enqueueOfflineArtistUpdate(
  accountKey: string,
  id: string,
  payload: { name?: string; imageUrl?: string | null },
  db: OfflineDatabase = getOfflineDatabase(),
): Promise<{ artist: Artist; operation: PendingOperationRecord }> {
  let updated!: Artist;
  let operation!: PendingOperationRecord;

  await db.runInTransaction(async (tx) => {
    const [existingOps, existingRecord] = await Promise.all([
      tx.listPendingOperations(accountKey),
      tx.getRecord(accountKey, "artist", id),
    ]);
    const current = (existingRecord?.data as unknown as Artist | undefined) ?? {
      id,
      name: cleanText(payload.name ?? ""),
      imageUrl: payload.imageUrl ?? null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const revision = existingRecord?.revision ?? String((current as { syncRevision?: string }).syncRevision ?? "1");
    const nextName = payload.name !== undefined ? cleanText(payload.name) : current.name;
    updated = {
      ...current,
      name: nextName,
      normalizedName: nextName.toLocaleLowerCase("pt-BR"),
      imageUrl: payload.imageUrl !== undefined ? payload.imageUrl : current.imageUrl ?? null,
      updatedAt: new Date().toISOString(),
    };
    const command: SyncCommand = { type: "artist.update", id, payload };
    operation = buildPendingOperation(
      accountKey,
      command,
      existingOps,
      { [`artist:${id}`]: revision },
      existingRecord?.data,
    );
    await tx.upsertLocalRecord(makeRecord(accountKey, "artist", id, revision, updated as unknown as Record<string, unknown>));
    await tx.upsertPendingOperation(operation);
  });

  return { artist: updated, operation };
}

export async function enqueueOfflineSongCreate(
  accountKey: string,
  payload: {
    title: string;
    artistId: string;
    composer?: string | null;
    originalKey: MusicalKey;
    content: string;
    comments?: string | null;
    bpm?: number | null;
    cifraUrl?: string | null;
    letraUrl?: string | null;
    audioUrl?: string | null;
    videoUrl?: string | null;
    tags?: string[];
  },
  db: OfflineDatabase = getOfflineDatabase(),
): Promise<{ song: Song; operation: PendingOperationRecord }> {
  const id = generateOfflineUuid();
  const now = new Date().toISOString();
  let song!: Song;
  let operation!: PendingOperationRecord;

  await db.runInTransaction(async (tx) => {
    const [existingOps, artistRecord] = await Promise.all([
      tx.listPendingOperations(accountKey),
      tx.getRecord(accountKey, "artist", payload.artistId),
    ]);
    const artist = (artistRecord?.data as unknown as Artist | undefined) ?? {
      id: payload.artistId,
      name: "Artista",
      imageUrl: null,
    };
    song = {
      id,
      title: cleanText(payload.title),
      normalizedTitle: cleanText(payload.title).toLocaleLowerCase("pt-BR"),
      composer: payload.composer ?? null,
      originalKey: payload.originalKey,
      content: payload.content,
      comments: payload.comments ?? null,
      bpm: payload.bpm ?? null,
      cifraUrl: payload.cifraUrl ?? null,
      letraUrl: payload.letraUrl ?? null,
      audioUrl: payload.audioUrl ?? null,
      videoUrl: payload.videoUrl ?? null,
      artistId: payload.artistId,
      artist: { id: artist.id, name: artist.name, imageUrl: artist.imageUrl ?? null },
      tags: payload.tags ?? [],
      createdAt: now,
      updatedAt: now,
      syncRevision: "1",
    };
    const command: SyncCommand = { type: "song.create", id, payload };
    operation = buildPendingOperation(accountKey, command, existingOps, {});
    await tx.upsertLocalRecord(makeRecord(accountKey, "song", id, "1", song as unknown as Record<string, unknown>));
    await tx.upsertPendingOperation(operation);
  });

  return { song, operation };
}

export async function enqueueOfflineSongUpdate(
  accountKey: string,
  id: string,
  payload: {
    title?: string;
    artistId?: string;
    composer?: string | null;
    originalKey?: MusicalKey;
    content?: string;
    comments?: string | null;
    bpm?: number | null;
    cifraUrl?: string | null;
    letraUrl?: string | null;
    audioUrl?: string | null;
    videoUrl?: string | null;
    tags?: string[];
  },
  fallbackSong?: Song | null,
  db: OfflineDatabase = getOfflineDatabase(),
): Promise<{ song: Song; operation: PendingOperationRecord }> {
  let updated!: Song;
  let operation!: PendingOperationRecord;

  await db.runInTransaction(async (tx) => {
    const [existingOps, existingRecord] = await Promise.all([
      tx.listPendingOperations(accountKey),
      tx.getRecord(accountKey, "song", id),
    ]);
    const current = (existingRecord?.data as unknown as (Song & { ministryIds?: string[] }) | undefined) ?? fallbackSong;
    if (!current) {
      throw new Error("Música não encontrada no cache offline para edição.");
    }
    const targetArtistId = payload.artistId ?? current.artistId;
    const artistRecord = await tx.getRecord(accountKey, "artist", targetArtistId);
    const artistData = artistRecord?.data as unknown as Artist | undefined;
    const revision = existingRecord?.revision ?? String(current.syncRevision ?? "1");

    updated = {
      ...current,
      ...payload,
      title: payload.title !== undefined ? cleanText(payload.title) : current.title,
      artistId: targetArtistId,
      artist: artistData
        ? { id: artistData.id, name: artistData.name, imageUrl: artistData.imageUrl ?? null }
        : current.artist,
      updatedAt: new Date().toISOString(),
    };

    const command: SyncCommand = { type: "song.update", id, payload };
    operation = buildPendingOperation(
      accountKey,
      command,
      existingOps,
      { [`song:${id}`]: revision },
      existingRecord?.data ?? (current as unknown as Record<string, unknown>),
    );
    await tx.upsertLocalRecord(makeRecord(accountKey, "song", id, revision, updated as unknown as Record<string, unknown>));
    await tx.upsertPendingOperation(operation);
  });

  return { song: updated, operation };
}

export async function enqueueOfflineSongDelete(
  accountKey: string,
  id: string,
  fallbackSong?: Song | null,
  db: OfflineDatabase = getOfflineDatabase(),
): Promise<PendingOperationRecord> {
  let operation!: PendingOperationRecord;

  await db.runInTransaction(async (tx) => {
    const [existingOps, existingRecord] = await Promise.all([
      tx.listPendingOperations(accountKey),
      tx.getRecord(accountKey, "song", id),
    ]);
    const current = (existingRecord?.data as unknown as Song | undefined) ?? fallbackSong ?? undefined;
    const revision = existingRecord?.revision ?? String(current?.syncRevision ?? "1");
    const command: SyncCommand = { type: "song.delete", id };
    operation = buildPendingOperation(
      accountKey,
      command,
      existingOps,
      { [`song:${id}`]: revision },
      existingRecord?.data ?? (current as unknown as Record<string, unknown> | undefined),
    );
    await tx.deleteLocalRecord(accountKey, "song", id);
    await tx.upsertPendingOperation(operation);
  });

  return operation;
}

export async function enqueueOfflineSongTagChange(
  accountKey: string,
  songId: string,
  opType: "add" | "remove",
  name: string,
  db: OfflineDatabase = getOfflineDatabase(),
): Promise<{ tags: string[]; operation: PendingOperationRecord }> {
  let nextTags: string[] = [];
  let operation!: PendingOperationRecord;

  await db.runInTransaction(async (tx) => {
    const [existingOps, existingRecord] = await Promise.all([
      tx.listPendingOperations(accountKey),
      tx.getRecord(accountKey, "song", songId),
    ]);
    const current = existingRecord?.data as unknown as Song | undefined;
    if (!current) {
      throw new Error("Música não encontrada no cache offline.");
    }
    const cleanName = cleanText(name);
    const existingTags = Array.isArray(current.tags) ? current.tags : [];
    const normalizedTarget = cleanName.toLocaleLowerCase("pt-BR");

    if (opType === "add") {
      const exists = existingTags.some((t) => t.toLocaleLowerCase("pt-BR") === normalizedTarget);
      nextTags = exists ? existingTags : [...existingTags, cleanName].sort((a, b) => a.localeCompare(b, "pt-BR"));
    } else {
      nextTags = existingTags.filter((t) => t.toLocaleLowerCase("pt-BR") !== normalizedTarget);
    }

    const revision = existingRecord?.revision ?? String(current.syncRevision ?? "1");
    const updatedSong = { ...current, tags: nextTags, updatedAt: new Date().toISOString() };
    const command: SyncCommand = { type: "song.tag.change", id: songId, payload: { operation: opType, name: cleanName } };
    operation = buildPendingOperation(
      accountKey,
      command,
      existingOps,
      { [`song:${songId}`]: revision },
      existingRecord?.data,
    );
    await tx.upsertLocalRecord(makeRecord(accountKey, "song", songId, revision, updatedSong as unknown as Record<string, unknown>));
    await tx.upsertPendingOperation(operation);
  });

  return { tags: nextTags, operation };
}

export async function enqueueOfflineSongTagsBatch(
  accountKey: string,
  songIds: string[],
  opType: "add" | "remove",
  tagIds: string[],
  newTags: string[] = [],
  db: OfflineDatabase = getOfflineDatabase(),
): Promise<{ items: Array<{ id: string; tags: string[] }>; updated: number; operation: PendingOperationRecord }> {
  const results: Array<{ id: string; tags: string[] }> = [];
  let operation!: PendingOperationRecord;

  await db.runInTransaction(async (tx) => {
    const [existingOps, tagRecords] = await Promise.all([
      tx.listPendingOperations(accountKey),
      tx.listRecords(accountKey, "songTag"),
    ]);
    const tagById = new Map(tagRecords.map((row) => [row.id, String((row.data as { name?: string }).name ?? "")]));
    const resolvedNames = [
      ...tagIds.map((id) => tagById.get(id)).filter((name): name is string => Boolean(name)),
      ...newTags.map(cleanText).filter(Boolean),
    ];

    const baseRevisions: Record<string, string> = {};
    for (const songId of songIds) {
      const record = await tx.getRecord(accountKey, "song", songId);
      if (!record) continue;
      const song = record.data as unknown as Song;
      baseRevisions[`song:${songId}`] = record.revision;

      const currentTags = Array.isArray(song.tags) ? [...song.tags] : [];
      const foldedSelected = new Set(resolvedNames.map((n) => n.toLocaleLowerCase("pt-BR")));
      let nextTags: string[];

      if (opType === "add") {
        const currentFolded = new Set(currentTags.map((n) => n.toLocaleLowerCase("pt-BR")));
        for (const name of resolvedNames) {
          if (!currentFolded.has(name.toLocaleLowerCase("pt-BR"))) {
            currentTags.push(name);
            currentFolded.add(name.toLocaleLowerCase("pt-BR"));
          }
        }
        nextTags = currentTags.sort((a, b) => a.localeCompare(b, "pt-BR"));
      } else {
        nextTags = currentTags.filter((n) => !foldedSelected.has(n.toLocaleLowerCase("pt-BR")));
      }

      const updatedSong = { ...song, tags: nextTags, updatedAt: new Date().toISOString() };
      await tx.upsertLocalRecord(makeRecord(accountKey, "song", songId, record.revision, updatedSong as unknown as Record<string, unknown>));
      results.push({ id: songId, tags: nextTags });
    }

    const command: SyncCommand = {
      type: "song.tags.batch",
      payload: {
        operation: opType,
        songIds,
        tagIds,
        ...(newTags.length ? { newTags } : {}),
      },
    };
    operation = buildPendingOperation(accountKey, command, existingOps, baseRevisions);
    await tx.upsertPendingOperation(operation);
  });

  return { items: results, updated: results.length, operation };
}

async function hydrateScheduleForLocalOverlay(
  db: OfflineDatabase,
  accountKey: string,
  scheduleId: string,
  tenantId: string,
  payload: {
    title: string;
    date: string;
    comments?: string | null;
    ministryId: string;
    songIds: string[];
    songDetails?: ScheduleSongDetails[];
    assignments: Array<{ userId: string; role: string }>;
  },
  existingSchedule?: Schedule | null,
): Promise<Schedule> {
  const [ministryRow, memberRows, songRows] = await Promise.all([
    db.getRecord(accountKey, "ministry", payload.ministryId),
    db.listRecords(accountKey, "member"),
    db.listRecords(accountKey, "song"),
  ]);

  const ministry = ministryRow?.data as unknown as Ministry | undefined;
  const membersById = new Map(memberRows.map((r) => [r.id, r.data as unknown as Member]));
  const songsById = new Map(songRows.map((r) => [r.id, r.data as unknown as Song]));
  const detailBySongId = new Map((payload.songDetails ?? []).map((item) => [item.songId, item]));
  const existingAssignmentByKey = new Map(
    (existingSchedule?.assignments ?? []).map((a) => [`${a.userId}::${a.role}`, a]),
  );

  const songs = payload.songIds
    .map((songId, index) => {
      const song = songsById.get(songId);
      if (!song) return null;
      const details = detailBySongId.get(songId);
      return {
        id: `${scheduleId}:${songId}:${index}`,
        scheduleId,
        songId,
        order: index + 1,
        moment: details?.moment ?? "Louvor",
        momentDescription: details?.momentDescription ?? null,
        videoUrlOverride: details?.videoUrlOverride ?? null,
        song: {
          id: song.id,
          title: song.title,
          originalKey: song.originalKey,
          bpm: song.bpm ?? null,
          artistId: song.artistId,
          artist: song.artist,
          videoUrl: song.videoUrl ?? null,
        },
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));

  const assignments = payload.assignments.map((entry, index) => {
    const member = membersById.get(entry.userId);
    const existing = existingAssignmentByKey.get(`${entry.userId}::${entry.role}`);
    return {
      id: existing?.id ?? generateOfflineUuid(),
      scheduleId,
      userId: entry.userId,
      role: entry.role,
      status: existing?.status ?? ("PENDING" as AssignmentStatus),
      declineReason: existing?.declineReason ?? null,
      substituteRequestedAt: existing?.substituteRequestedAt ?? null,
      substituteResolvedAt: existing?.substituteResolvedAt ?? null,
      substituteResolvedById: existing?.substituteResolvedById ?? null,
      substituteResolutionNote: existing?.substituteResolutionNote ?? null,
      syncRevision: existing?.syncRevision ?? "1",
      user: member ? { id: member.id, name: member.name } : existing?.user,
      schedule: existingSchedule as Schedule,
    } as ScheduleAssignment;
  });

  // Avoid circular reference in stored JSON
  const cleanedAssignments = assignments.map(({ schedule: _s, ...rest }) => rest) as unknown as ScheduleAssignment[];

  return {
    id: scheduleId,
    title: cleanText(payload.title),
    date: payload.date,
    comments: payload.comments ?? null,
    ministryId: payload.ministryId,
    tenantId,
    readings: existingSchedule?.readings ?? [],
    morningOrders: existingSchedule?.morningOrders ?? [],
    eveningOrders: existingSchedule?.eveningOrders ?? [],
    ministry: ministry ? { id: ministry.id, name: ministry.name } : existingSchedule?.ministry ?? null,
    songs,
    assignments: cleanedAssignments,
    syncRevision: existingSchedule?.syncRevision ?? "1",
  };
}

export async function enqueueOfflineScheduleCreate(
  accountKey: string,
  tenantId: string,
  payload: {
    title: string;
    date: string;
    comments?: string | null;
    ministryId: string;
    songIds: string[];
    songDetails?: ScheduleSongDetails[];
    worshipPeriod?: WorshipPeriod;
    assignments: Array<{ userId: string; role: string }>;
  },
  db: OfflineDatabase = getOfflineDatabase(),
): Promise<{ schedule: Schedule; operation: PendingOperationRecord }> {
  const id = generateOfflineUuid();
  let schedule!: Schedule;
  let operation!: PendingOperationRecord;

  await db.runInTransaction(async (tx) => {
    const existingOps = await tx.listPendingOperations(accountKey);
    schedule = await hydrateScheduleForLocalOverlay(tx, accountKey, id, tenantId, payload, null);
    const command: SyncCommand = { type: "schedule.create", id, payload };
    operation = buildPendingOperation(accountKey, command, existingOps, {});
    await tx.upsertLocalRecord(makeRecord(accountKey, "schedule", id, "1", schedule as unknown as Record<string, unknown>));
    await tx.upsertPendingOperation(operation);
  });

  return { schedule, operation };
}

export async function enqueueOfflineScheduleUpdate(
  accountKey: string,
  tenantId: string,
  id: string,
  payload: {
    title: string;
    date: string;
    comments?: string | null;
    ministryId: string;
    songIds: string[];
    songDetails?: ScheduleSongDetails[];
    worshipPeriod?: WorshipPeriod;
    assignments: Array<{ userId: string; role: string }>;
  },
  fallbackSchedule?: Schedule | null,
  db: OfflineDatabase = getOfflineDatabase(),
): Promise<{ schedule: Schedule; operation: PendingOperationRecord }> {
  let schedule!: Schedule;
  let operation!: PendingOperationRecord;

  await db.runInTransaction(async (tx) => {
    const [existingOps, existingRecord] = await Promise.all([
      tx.listPendingOperations(accountKey),
      tx.getRecord(accountKey, "schedule", id),
    ]);
    const current = (existingRecord?.data as unknown as Schedule | undefined) ?? fallbackSchedule ?? null;
    const revision = existingRecord?.revision ?? String(current?.syncRevision ?? "1");
    schedule = await hydrateScheduleForLocalOverlay(tx, accountKey, id, tenantId, payload, current);
    const command: SyncCommand = { type: "schedule.update", id, payload };
    operation = buildPendingOperation(
      accountKey,
      command,
      existingOps,
      { [`schedule:${id}`]: revision },
      existingRecord?.data ?? (current as unknown as Record<string, unknown> | undefined),
    );
    await tx.upsertLocalRecord(makeRecord(accountKey, "schedule", id, revision, schedule as unknown as Record<string, unknown>));
    await tx.upsertPendingOperation(operation);
  });

  return { schedule, operation };
}

export async function enqueueOfflineScheduleDelete(
  accountKey: string,
  id: string,
  fallbackSchedule?: Schedule | null,
  db: OfflineDatabase = getOfflineDatabase(),
): Promise<PendingOperationRecord> {
  let operation!: PendingOperationRecord;

  await db.runInTransaction(async (tx) => {
    const [existingOps, existingRecord] = await Promise.all([
      tx.listPendingOperations(accountKey),
      tx.getRecord(accountKey, "schedule", id),
    ]);
    const current = (existingRecord?.data as unknown as Schedule | undefined) ?? fallbackSchedule ?? undefined;
    const revision = existingRecord?.revision ?? String(current?.syncRevision ?? "1");
    const command: SyncCommand = { type: "schedule.delete", id };
    operation = buildPendingOperation(
      accountKey,
      command,
      existingOps,
      { [`schedule:${id}`]: revision },
      existingRecord?.data ?? (current as unknown as Record<string, unknown> | undefined),
    );
    await tx.deleteLocalRecord(accountKey, "schedule", id);
    await tx.upsertPendingOperation(operation);
  });

  return operation;
}

export async function enqueueOfflineAssignmentResponse(
  accountKey: string,
  scheduleId: string,
  assignmentId: string,
  status: AssignmentStatus,
  options?: { declineReason?: string; requestSubstitute?: boolean },
  db: OfflineDatabase = getOfflineDatabase(),
): Promise<{ assignment: ScheduleAssignment; operation: PendingOperationRecord }> {
  let updatedAssignment!: ScheduleAssignment;
  let operation!: PendingOperationRecord;

  await db.runInTransaction(async (tx) => {
    const [existingOps, existingRecord] = await Promise.all([
      tx.listPendingOperations(accountKey),
      tx.getRecord(accountKey, "schedule", scheduleId),
    ]);
    const schedule = existingRecord?.data as unknown as Schedule | undefined;
    if (!schedule) {
      throw new Error("Escala não encontrada no cache offline.");
    }
    const existingAssignment = (schedule.assignments ?? []).find((a) => a.id === assignmentId);
    if (!existingAssignment) {
      throw new Error("Participação não encontrada no cache offline.");
    }

    const assignmentRevision = String(existingAssignment.syncRevision ?? "1");
    const nextAssignment: ScheduleAssignment = {
      ...existingAssignment,
      status,
      declineReason: status === "DECLINED" ? options?.declineReason ?? existingAssignment.declineReason ?? null : null,
      substituteRequestedAt:
        status === "DECLINED" && options?.requestSubstitute ? new Date().toISOString() : null,
    };

    const nextSchedule: Schedule = {
      ...schedule,
      assignments: (schedule.assignments ?? []).map((a) => (a.id === assignmentId ? nextAssignment : a)),
    };

    const command: SyncCommand = {
      type: "schedule.assignment.respond",
      scheduleId,
      assignmentId,
      payload: { status, ...options },
    };

    operation = buildPendingOperation(
      accountKey,
      command,
      existingOps,
      {
        [`schedule:${scheduleId}`]: existingRecord?.revision ?? String(schedule.syncRevision ?? "1"),
        [`assignment:${assignmentId}`]: assignmentRevision,
      },
      existingAssignment as unknown as Record<string, unknown>,
    );

    await tx.upsertLocalRecord(
      makeRecord(
        accountKey,
        "schedule",
        scheduleId,
        existingRecord?.revision ?? String(schedule.syncRevision ?? "1"),
        nextSchedule as unknown as Record<string, unknown>,
      ),
    );
    await tx.upsertPendingOperation(operation);
    updatedAssignment = { ...nextAssignment, schedule: nextSchedule };
  });

  return { assignment: updatedAssignment, operation };
}

export async function enqueueOfflineSubstitutionResolve(
  accountKey: string,
  scheduleId: string,
  assignmentId: string,
  note?: string,
  db: OfflineDatabase = getOfflineDatabase(),
): Promise<{ assignment: ScheduleAssignment; operation: PendingOperationRecord }> {
  let updatedAssignment!: ScheduleAssignment;
  let operation!: PendingOperationRecord;

  await db.runInTransaction(async (tx) => {
    const [existingOps, existingRecord] = await Promise.all([
      tx.listPendingOperations(accountKey),
      tx.getRecord(accountKey, "schedule", scheduleId),
    ]);
    const schedule = existingRecord?.data as unknown as Schedule | undefined;
    if (!schedule) {
      throw new Error("Escala não encontrada no cache offline.");
    }
    const existingAssignment = (schedule.assignments ?? []).find((a) => a.id === assignmentId);
    if (!existingAssignment) {
      throw new Error("Participação não encontrada no cache offline.");
    }

    const assignmentRevision = String(existingAssignment.syncRevision ?? "1");
    const nextAssignment: ScheduleAssignment = {
      ...existingAssignment,
      substituteResolvedAt: new Date().toISOString(),
      substituteResolutionNote: note ?? existingAssignment.substituteResolutionNote ?? null,
    };

    const nextSchedule: Schedule = {
      ...schedule,
      assignments: (schedule.assignments ?? []).map((a) => (a.id === assignmentId ? nextAssignment : a)),
    };

    const command: SyncCommand = {
      type: "schedule.substitution.resolve",
      scheduleId,
      assignmentId,
      payload: note ? { note } : {},
    };

    operation = buildPendingOperation(
      accountKey,
      command,
      existingOps,
      {
        [`schedule:${scheduleId}`]: existingRecord?.revision ?? String(schedule.syncRevision ?? "1"),
        [`assignment:${assignmentId}`]: assignmentRevision,
      },
      existingAssignment as unknown as Record<string, unknown>,
    );

    await tx.upsertLocalRecord(
      makeRecord(
        accountKey,
        "schedule",
        scheduleId,
        existingRecord?.revision ?? String(schedule.syncRevision ?? "1"),
        nextSchedule as unknown as Record<string, unknown>,
      ),
    );
    await tx.upsertPendingOperation(operation);
    updatedAssignment = { ...nextAssignment, schedule: nextSchedule };
  });

  return { assignment: updatedAssignment, operation };
}

export async function enqueueOfflineWorshipOrderSave(
  accountKey: string,
  date: string,
  payload: Record<"morning" | "evening", WorshipOrderSlotPayload>,
  db: OfflineDatabase = getOfflineDatabase(),
): Promise<{ worshipOrder: OfflineWorshipOrder; operation: PendingOperationRecord }> {
  let worshipOrder!: OfflineWorshipOrder;
  let operation!: PendingOperationRecord;

  await db.runInTransaction(async (tx) => {
    const [existingOps, existingOrderRecord, songRows] = await Promise.all([
      tx.listPendingOperations(accountKey),
      tx.getRecord(accountKey, "worshipOrder", date),
      tx.listRecords(accountKey, "song"),
    ]);

    const existingOrder = existingOrderRecord?.data as unknown as OfflineWorshipOrder | undefined;
    const songsById = new Map(songRows.map((r) => [r.id, r.data as unknown as Song]));
    const baseRevisions: Record<string, string> = {};
    if (existingOrderRecord) {
      baseRevisions[`worshipOrder:${date}`] = existingOrderRecord.revision;
    }

    const resolvePeriodSchedule = async (slot: WorshipOrderSlotPayload, fallback: Schedule | null): Promise<Schedule | null> => {
      if (!slot) return null;
      const scheduleRecord = await tx.getRecord(accountKey, "schedule", slot.scheduleId);
      const baseSched = (scheduleRecord?.data as unknown as Schedule | undefined) ?? fallback;
      if (scheduleRecord) {
        baseRevisions[`schedule:${slot.scheduleId}`] = scheduleRecord.revision;
      } else if (baseSched?.syncRevision) {
        baseRevisions[`schedule:${slot.scheduleId}`] = String(baseSched.syncRevision);
      }
      if (!baseSched) return null;

      const updatedSongs = slot.songs
        .map((entry, index) => {
          const song = songsById.get(entry.songId);
          if (!song) return null;
          return {
            id: `${slot.scheduleId}:${entry.songId}:${index}`,
            scheduleId: slot.scheduleId,
            songId: entry.songId,
            order: index + 1,
            moment: entry.moment,
            momentDescription: entry.momentDescription ?? null,
            videoUrlOverride: entry.videoUrlOverride ?? null,
            song: {
              id: song.id,
              title: song.title,
              originalKey: song.originalKey,
              bpm: song.bpm ?? null,
              artistId: song.artistId,
              artist: song.artist,
              videoUrl: song.videoUrl ?? null,
            },
          };
        })
        .filter((item): item is NonNullable<typeof item> => Boolean(item));

      const nextSched: Schedule = {
        ...baseSched,
        readings: slot.readings ?? baseSched.readings ?? [],
        songs: updatedSongs,
      };
      if (scheduleRecord) {
        await tx.upsertLocalRecord(
          makeRecord(
            accountKey,
            "schedule",
            slot.scheduleId,
            scheduleRecord.revision,
            nextSched as unknown as Record<string, unknown>,
          ),
        );
      }
      return nextSched;
    };

    const morning = await resolvePeriodSchedule(payload.morning, existingOrder?.morning ?? null);
    const evening = await resolvePeriodSchedule(payload.evening, existingOrder?.evening ?? null);
    const revision = existingOrderRecord?.revision ?? String(existingOrder?.syncRevision ?? "1");

    worshipOrder = {
      date,
      churchName: existingOrder?.churchName ?? null,
      morning,
      evening,
      syncRevision: revision,
    };

    const command: SyncCommand = { type: "worshipOrder.save", date, payload };
    operation = buildPendingOperation(
      accountKey,
      command,
      existingOps,
      baseRevisions,
      existingOrderRecord?.data,
    );

    await tx.upsertLocalRecord(
      makeRecord(
        accountKey,
        "worshipOrder",
        date,
        revision,
        {
          id: date,
          date,
          morningScheduleId: payload.morning?.scheduleId ?? null,
          eveningScheduleId: payload.evening?.scheduleId ?? null,
          churchName: worshipOrder.churchName,
          morning,
          evening,
          syncRevision: revision,
        },
      ),
    );
    await tx.upsertPendingOperation(operation);
  });

  return { worshipOrder, operation };
}
