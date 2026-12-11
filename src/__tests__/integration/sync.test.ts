import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import path from "node:path";
import type express from "express";
import request from "supertest";
import { NotificationType, SyncConflictReason, SyncConflictStatus } from "@prisma/client";
import { GenericContainer, StartedTestContainer } from "testcontainers";
import type { prisma as PrismaClientInstance } from "../../config/prisma";

let app: express.Express;
let prisma: typeof PrismaClientInstance;
let processOutboxOnce: () => Promise<void>;
let container: StartedTestContainer;

function migrate(databaseUrl: string) {
  execFileSync(
    process.execPath,
    [path.resolve("node_modules", "prisma", "build", "index.js"), "migrate", "deploy"],
    {
      env: { PATH: process.env.PATH, NODE_ENV: "test", DATABASE_URL: databaseUrl },
      stdio: "inherit",
    },
  );
}

async function cleanDatabase() {
  await prisma.pushDelivery.deleteMany();
  await prisma.pushDevice.deleteMany();
  await prisma.notification.deleteMany();
  await prisma.domainEventOutbox.deleteMany();
  await prisma.syncConflict.deleteMany();
  await prisma.syncOperationReceipt.deleteMany();
  await prisma.syncChange.deleteMany();
  await prisma.syncTenantCursor.deleteMany();
  await prisma.worshipOrder.deleteMany();
  await prisma.userPermission.deleteMany();
  await prisma.userInstrument.deleteMany();
  await prisma.scheduleAssignment.deleteMany();
  await prisma.scheduleSong.deleteMany();
  await prisma.schedule.deleteMany();
  await prisma.ministryMember.deleteMany();
  await prisma.ministrySong.deleteMany();
  await prisma.songTagAssignment.deleteMany();
  await prisma.song.deleteMany();
  await prisma.songTag.deleteMany();
  await prisma.artist.deleteMany();
  await prisma.instrument.deleteMany();
  await prisma.ministry.deleteMany();
  await prisma.memberInvite.deleteMany();
  await prisma.user.deleteMany();
  await prisma.tenant.deleteMany();
}

async function registerTenant(seed: string) {
  const res = await request(app)
    .post("/api/auth/register")
    .send({
      churchName: `Igreja Sync ${seed}`,
      name: `Admin ${seed}`,
      email: `admin-sync-${seed}@example.com`,
      password: "secret123",
    })
    .expect(201);
  return res.body.data as { token: string; user: { id: string; tenantId: string; email: string } };
}

async function createAndLoginMember(
  adminToken: string,
  seed: string,
  role: "MEMBER" | "MINISTRY_LEADER",
  ministryId?: string,
) {
  const created = await request(app)
    .post("/api/members")
    .set("Authorization", `Bearer ${adminToken}`)
    .send({
      name: `Membro ${seed}`,
      email: `member-sync-${seed}@example.com`,
      password: "member123",
      role,
      ...(ministryId ? { ministryId, isLeader: role === "MINISTRY_LEADER" } : {}),
    })
    .expect(201);
  const login = await request(app)
    .post("/api/auth/login")
    .send({ email: `member-sync-${seed}@example.com`, password: "member123" })
    .expect(200);
  return {
    id: created.body.data.id as string,
    token: login.body.data.token as string,
  };
}

async function createArtist(token: string, name: string) {
  const res = await request(app)
    .post("/api/artists")
    .set("Authorization", `Bearer ${token}`)
    .send({ name })
    .expect(201);
  return res.body.data as { id: string; name: string };
}

async function createMinistry(token: string, name: string) {
  const res = await request(app)
    .post("/api/ministries")
    .set("Authorization", `Bearer ${token}`)
    .send({ name })
    .expect(201);
  return res.body.data as { id: string; name: string };
}

async function createSong(token: string, artistId: string, title: string, tags: string[] = []) {
  const res = await request(app)
    .post("/api/songs")
    .set("Authorization", `Bearer ${token}`)
    .send({
      title,
      artistId,
      originalKey: "G",
      content: `[G]Linha 1 de ${title}\n[D]Linha 2`,
      tags,
    })
    .expect(201);
  return res.body.data as { id: string; title: string };
}

beforeAll(async () => {
  let databaseUrl = process.env.SYNC_TEST_DATABASE_URL;
  if (databaseUrl) {
    const target = new URL(databaseUrl);
    if (!["127.0.0.1", "localhost"].includes(target.hostname) || target.pathname !== "/lauda_sync_test") {
      throw new Error("SYNC_TEST_DATABASE_URL deve apontar para um banco local chamado lauda_sync_test");
    }
  } else {
    container = await new GenericContainer("postgres:16-alpine")
      .withEnvironment({
        POSTGRES_DB: "lauda_sync_test",
        POSTGRES_USER: "test",
        POSTGRES_PASSWORD: "test",
      })
      .withExposedPorts(5432)
      .start();
    databaseUrl = `postgresql://test:test@${container.getHost()}:${container.getMappedPort(5432)}/lauda_sync_test`;
  }

  Object.assign(process.env, {
    DATABASE_URL: databaseUrl,
    JWT_SECRET: "test_access_secret",
    REFRESH_JWT_SECRET: "test_refresh_secret",
    JWT_EXPIRES_IN: "15m",
    REFRESH_JWT_EXPIRES_IN: "7d",
    NODE_ENV: "test",
  });
  migrate(databaseUrl);
  app = (await import("../../app")).default;
  prisma = (await import("../../config/prisma")).prisma;
  processOutboxOnce = (await import("../../events/domainEvents")).processOutboxOnce;
}, 90_000);

beforeEach(async () => {
  await cleanDatabase();
});

afterAll(async () => {
  if (prisma) {
    await cleanDatabase();
    await prisma.$disconnect();
  }
  if (container) {
    await container.stop();
  }
});

describe("Offline Sync API integration", () => {
  it("pagina bootstrap respeitando escopo, isolamento multi-tenant e entrega deltas incrementais no cursor", async () => {
    const tenantA = await registerTenant("A1");
    const tenantB = await registerTenant("B1");

    const ministry1 = await createMinistry(tenantA.token, "Louvor Principal");
    const ministry2 = await createMinistry(tenantA.token, "Infantil");
    const member = await createAndLoginMember(tenantA.token, "M1", "MEMBER", ministry1.id);
    const vocalInstrument = await prisma.instrument.upsert({
      where: { tenantId_name: { tenantId: tenantA.user.tenantId, name: "Vocal" } },
      update: { isActive: true, deletedAt: null },
      create: { tenantId: tenantA.user.tenantId, name: "Vocal", colorHex: "#1F6F55" },
    });
    await prisma.userInstrument.create({
      data: { tenantId: tenantA.user.tenantId, userId: member.id, instrumentId: vocalInstrument.id },
    });

    const artistA = await createArtist(tenantA.token, "Fernandinho");
    const song1 = await createSong(tenantA.token, artistA.id, "Faz Chover", ["Adoração"]);
    const song2 = await createSong(tenantA.token, artistA.id, "Galileu", ["Louvor"]);

    const artistB = await createArtist(tenantB.token, "Artista Tenant B");
    const secretSongB = await createSong(tenantB.token, artistB.id, "Segredo B");

    const scheduleM1 = await request(app)
      .post("/api/schedules")
      .set("Authorization", `Bearer ${tenantA.token}`)
      .send({
        title: "Culto Domingo M1",
        date: "2026-12-06T10:00:00.000Z",
        ministryId: ministry1.id,
        songIds: [song1.id],
        assignments: [{ userId: member.id, role: "Vocal" }],
      })
      .expect(201);

    await request(app)
      .post("/api/schedules")
      .set("Authorization", `Bearer ${tenantA.token}`)
      .send({
        title: "Culto Infantil M2",
        date: "2026-12-07T10:00:00.000Z",
        ministryId: ministry2.id,
        songIds: [song2.id],
        assignments: [],
      })
      .expect(201);

    // Paginated bootstrap as member (limit 2 across collections)
    const collectedIds = new Set<string>();
    let pageToken: string | undefined;
    let finalCursor: string | null = null;
    for (let i = 0; i < 10; i += 1) {
      const pageRes = await request(app)
        .post("/api/sync/bootstrap")
        .set("Authorization", `Bearer ${member.token}`)
        .send({
          collections: ["artist", "song", "ministry", "schedule"],
          ...(pageToken ? { pageToken } : {}),
          limit: 2,
        })
        .expect(200);

      for (const item of pageRes.body.data.items) {
        collectedIds.add(`${item.collection}:${item.id}`);
      }
      if (!pageRes.body.data.hasMore) {
        finalCursor = pageRes.body.data.cursor;
        break;
      }
      pageToken = pageRes.body.data.nextPageToken;
    }

    expect(finalCursor).toBeTruthy();
    expect(collectedIds.has(`song:${song1.id}`)).toBe(true);
    expect(collectedIds.has(`song:${song2.id}`)).toBe(true);
    expect(collectedIds.has(`song:${secretSongB.id}`)).toBe(false);
    expect(collectedIds.has(`schedule:${scheduleM1.body.data.id}`)).toBe(true);
    // Member only belongs to ministry1, must NOT receive ministry2 schedules
    expect(Array.from(collectedIds).filter((k) => k.startsWith("schedule:")).length).toBe(1);

    // Online write generates incremental delta at cursor
    await request(app)
      .patch(`/api/songs/${song1.id}`)
      .set("Authorization", `Bearer ${tenantA.token}`)
      .send({ title: "Faz Chover (Revisada)" })
      .expect(200);

    const changesRes = await request(app)
      .get("/api/sync/changes")
      .query({ cursor: finalCursor })
      .set("Authorization", `Bearer ${member.token}`)
      .expect(200);

    expect(changesRes.body.data.resetRequired).toBe(false);
    const updatedEnvelope = changesRes.body.data.items.find(
      (i: any) => i.collection === "song" && i.id === song1.id,
    );
    expect(updatedEnvelope).toBeTruthy();
    expect(updatedEnvelope.data.title).toBe("Faz Chover (Revisada)");
    expect(updatedEnvelope.revision).toBe("2");

    // Cross-tenant cursor must force resetRequired
    const tenantBChanges = await request(app)
      .get("/api/sync/changes")
      .query({ cursor: finalCursor })
      .set("Authorization", `Bearer ${tenantB.token}`)
      .expect(200);
    expect(tenantBChanges.body.data.resetRequired).toBe(true);
    expect(tenantBChanges.body.data.reason).toBe("invalid_cursor");

    // Scope change (admin assigns member to ministry2) forces resetRequired
    await request(app)
      .post(`/api/ministries/${ministry2.id}/members`)
      .set("Authorization", `Bearer ${tenantA.token}`)
      .send({ userId: member.id, isLeader: false })
      .expect(201);

    const afterScopeChange = await request(app)
      .get("/api/sync/changes")
      .query({ cursor: changesRes.body.data.nextCursor })
      .set("Authorization", `Bearer ${member.token}`)
      .expect(200);
    expect(afterScopeChange.body.data.resetRequired).toBe(true);
    expect(afterScopeChange.body.data.reason).toBe("scope_changed");
  });

  it("aplica lote com cadeia de dependências e garante idempotência por operationId", async () => {
    const admin = await registerTenant("chain");
    const ministry = await createMinistry(admin.token, "Louvor Chain");

    const op1Id = crypto.randomUUID();
    const op2Id = crypto.randomUUID();
    const op3Id = crypto.randomUUID();
    const artistId = crypto.randomUUID();
    const songId = crypto.randomUUID();
    const scheduleId = crypto.randomUUID();

    const batchPayload = {
      operations: [
        {
          operationId: op1Id,
          dependsOn: [],
          baseRevisions: {},
          command: {
            type: "artist.create",
            id: artistId,
            payload: { name: "Diante do Trono Offline" },
          },
        },
        {
          operationId: op2Id,
          dependsOn: [op1Id],
          baseRevisions: {},
          command: {
            type: "song.create",
            id: songId,
            payload: {
              title: "Águas Purificadoras",
              artistId,
              originalKey: "E",
              content: "[E]Existe um rio [B]Senhor",
              tags: ["Adoração"],
            },
          },
        },
        {
          operationId: op3Id,
          dependsOn: [op2Id],
          baseRevisions: {},
          command: {
            type: "schedule.create",
            id: scheduleId,
            payload: {
              title: "Culto Offline Criado",
              date: "2026-12-13T10:00:00.000Z",
              ministryId: ministry.id,
              songIds: [songId],
              assignments: [],
            },
          },
        },
      ],
    };

    const firstRes = await request(app)
      .post("/api/sync/operations")
      .set("Authorization", `Bearer ${admin.token}`)
      .send(batchPayload)
      .expect(200);

    expect(firstRes.body.data.results).toEqual([
      { status: "applied", operationId: op1Id, revisions: { [`artist:${artistId}`]: "1" } },
      { status: "applied", operationId: op2Id, revisions: { [`song:${songId}`]: "1" } },
      { status: "applied", operationId: op3Id, revisions: { [`schedule:${scheduleId}`]: "1" } },
    ]);

    // Exact replay returns applied without creating duplicates
    const replayRes = await request(app)
      .post("/api/sync/operations")
      .set("Authorization", `Bearer ${admin.token}`)
      .send({ operations: [batchPayload.operations[0]] })
      .expect(200);
    expect(replayRes.body.data.results[0].status).toBe("applied");

    // Reusing operationId with mutated payload rejects cleanly as invalid
    const tamperRes = await request(app)
      .post("/api/sync/operations")
      .set("Authorization", `Bearer ${admin.token}`)
      .send({
        operations: [
          {
            ...batchPayload.operations[0],
            command: { type: "artist.create", id: artistId, payload: { name: "Outro Nome" } },
          },
        ],
      })
      .expect(200);
    expect(tamperRes.body.data.results[0]).toEqual({
      status: "invalid",
      operationId: op1Id,
      code: "OPERATION_ID_MISMATCH",
    });
  });

  it("cria conflitos (revisão, exclusão e colisão), projeta/revalida notificações e resolve via merge/keep/recreate/409", async () => {
    const admin = await registerTenant("conflict");
    const ministry = await createMinistry(admin.token, "Louvor Conflict");
    const editor = await createAndLoginMember(admin.token, "Ed1", "MINISTRY_LEADER", ministry.id);
    const artist = await createArtist(admin.token, "Morada");
    const song = await createSong(admin.token, artist.id, "Para Que Entre o Rei");

    // 1. Online update bumps song syncRevision to "2"
    await request(app)
      .patch(`/api/songs/${song.id}`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({
        title: "Para Que Entre o Rei (Servidor)",
        content: "[G]Versão atualizada no servidor",
      })
      .expect(200);

    // 2. Editor pushes offline edit against stale baseRevision "1"
    const conflictOpId = crypto.randomUUID();
    const conflictRes = await request(app)
      .post("/api/sync/operations")
      .set("Authorization", `Bearer ${editor.token}`)
      .send({
        operations: [
          {
            operationId: conflictOpId,
            dependsOn: [],
            baseRevisions: { [`song:${song.id}`]: "1" },
            baseSnapshot: {
              id: song.id,
              title: "Para Que Entre o Rei",
              content: "[G]Linha 1 de Para Que Entre o Rei\n[D]Linha 2",
              originalKey: "G",
            },
            command: {
              type: "song.update",
              id: song.id,
              payload: {
                title: "Para Que Entre o Rei (Offline)",
                content: "[G]Versão editada offline",
              },
            },
          },
        ],
      })
      .expect(200);

    expect(conflictRes.body.data.results[0].status).toBe("conflict");
    const conflictId = conflictRes.body.data.results[0].conflictId as string;

    // Outbox emits SYNC_CONFLICT_REVIEW notification to eligible reviewers
    await processOutboxOnce();

    const adminNotifsBefore = await request(app)
      .get("/api/notifications")
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);
    expect(
      adminNotifsBefore.body.data.items.some(
        (n: any) => n.type === NotificationType.SYNC_CONFLICT_REVIEW && n.resourceId === conflictId,
      ),
    ).toBe(true);

    // Revoke editor's permissions via global user permission override and confirm notification revocation
    const editPerm = await prisma.permission.findUniqueOrThrow({ where: { key: "song:edit" } });
    const createPerm = await prisma.permission.findUniqueOrThrow({ where: { key: "song:create" } });
    await prisma.userPermission.createMany({
      data: [
        {
          tenantId: admin.user.tenantId,
          userId: editor.id,
          permissionId: editPerm.id,
          grantedById: admin.user.id,
          effect: "DENY",
        },
        {
          tenantId: admin.user.tenantId,
          userId: editor.id,
          permissionId: createPerm.id,
          grantedById: admin.user.id,
          effect: "DENY",
        },
      ],
    });
    // Revoking view too ensures complete loss of access to conflict review
    const viewPerm = await prisma.permission.findUniqueOrThrow({ where: { key: "song:view" } });
    await prisma.userPermission.create({
      data: {
        tenantId: admin.user.tenantId,
        userId: editor.id,
        permissionId: viewPerm.id,
        grantedById: admin.user.id,
        effect: "DENY",
      },
    });

    const editorNotifsAfterRevoke = await request(app)
      .get("/api/notifications")
      .set("Authorization", `Bearer ${editor.token}`)
      .expect(200);
    expect(
      editorNotifsAfterRevoke.body.data.items.some(
        (n: any) => n.type === NotificationType.SYNC_CONFLICT_REVIEW && n.resourceId === conflictId,
      ),
    ).toBe(false);

    await request(app)
      .get(`/api/sync/conflicts/${conflictId}`)
      .set("Authorization", `Bearer ${editor.token}`)
      .expect(403);

    // Admin inspects and merges the conflict
    const detailRes = await request(app)
      .get(`/api/sync/conflicts/${conflictId}`)
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);
    expect(detailRes.body.data.reason).toBe(SyncConflictReason.REVISION_MISMATCH);
    expect(detailRes.body.data.canResolve).toBe(true);

    const resolutionId = crypto.randomUUID();
    const resolveRes = await request(app)
      .post(`/api/sync/conflicts/${conflictId}/resolve`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({
        resolutionId,
        expectedConflictRevision: detailRes.body.data.conflictRevision,
        expectedServerRevisions: detailRes.body.data.currentServerRevisions,
        decision: "apply_merge",
        mergedPayload: {
          title: "Para Que Entre o Rei (Mesclada)",
          artistId: artist.id,
          originalKey: "G",
          content: "[G]Versão atualizada no servidor\n[D]Trecho mesclado",
        },
        note: "Combinado servidor + offline",
      })
      .expect(200);
    expect(resolveRes.body.data.status).toBe(SyncConflictStatus.RESOLVED_MERGE);

    // Retrying with old expectedConflictRevision returns 409 CONFLICT_STALE
    await request(app)
      .post(`/api/sync/conflicts/${conflictId}/resolve`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({
        resolutionId: crypto.randomUUID(),
        expectedConflictRevision: detailRes.body.data.conflictRevision,
        expectedServerRevisions: detailRes.body.data.currentServerRevisions,
        decision: "keep_current",
      })
      .expect(409);

    // 3. Unique collision on artist.create must create UNIQUE_COLLISION conflict without 25P02
    const collisionOpId = crypto.randomUUID();
    const collisionRes = await request(app)
      .post("/api/sync/operations")
      .set("Authorization", `Bearer ${admin.token}`)
      .send({
        operations: [
          {
            operationId: collisionOpId,
            dependsOn: [],
            baseRevisions: {},
            command: {
              type: "artist.create",
              id: crypto.randomUUID(),
              payload: { name: "Morada" },
            },
          },
        ],
      })
      .expect(200);
    expect(collisionRes.body.data.results[0].status).toBe("conflict");
    const collisionDetail = await request(app)
      .get(`/api/sync/conflicts/${collisionRes.body.data.results[0].conflictId}`)
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);
    expect(collisionDetail.body.data.reason).toBe(SyncConflictReason.UNIQUE_COLLISION);

    // Resolve keep_current on collision
    await request(app)
      .post(`/api/sync/conflicts/${collisionDetail.body.data.id}/resolve`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({
        resolutionId: crypto.randomUUID(),
        expectedConflictRevision: collisionDetail.body.data.conflictRevision,
        expectedServerRevisions: collisionDetail.body.data.currentServerRevisions,
        decision: "keep_current",
      })
      .expect(200);

    // 4. TARGET_DELETED conflict and recreateDeleted resolution
    const songToDelete = await createSong(admin.token, artist.id, "Lugar Secreto");
    await request(app)
      .delete(`/api/songs/${songToDelete.id}`)
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);

    const deletedOpRes = await request(app)
      .post("/api/sync/operations")
      .set("Authorization", `Bearer ${admin.token}`)
      .send({
        operations: [
          {
            operationId: crypto.randomUUID(),
            dependsOn: [],
            baseRevisions: { [`song:${songToDelete.id}`]: "1" },
            command: {
              type: "song.update",
              id: songToDelete.id,
              payload: { title: "Lugar Secreto (Recriada)", content: "[C]Letra preservada" },
            },
          },
        ],
      })
      .expect(200);
    expect(deletedOpRes.body.data.results[0].status).toBe("conflict");

    const deletedDetail = await request(app)
      .get(`/api/sync/conflicts/${deletedOpRes.body.data.results[0].conflictId}`)
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);
    expect(deletedDetail.body.data.reason).toBe(SyncConflictReason.TARGET_DELETED);
    expect(deletedDetail.body.data.canRecreate).toBe(true);

    const recreateRes = await request(app)
      .post(`/api/sync/conflicts/${deletedDetail.body.data.id}/resolve`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({
        resolutionId: crypto.randomUUID(),
        expectedConflictRevision: deletedDetail.body.data.conflictRevision,
        expectedServerRevisions: deletedDetail.body.data.currentServerRevisions,
        decision: "apply_proposal",
        recreateDeleted: true,
      })
      .expect(200);
    expect(recreateRes.body.data.status).toBe(SyncConflictStatus.RESOLVED_APPLY_PROPOSAL);

    const restoredSong = await request(app)
      .get(`/api/songs/${songToDelete.id}`)
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);
    expect(restoredSong.body.data.title).toBe("Lugar Secreto (Recriada)");

    // 5. TARGET_DELETED conflict on schedule and recreateDeleted resolution (P2002 fix)
    const createdSchedule = await request(app)
      .post("/api/schedules")
      .set("Authorization", `Bearer ${admin.token}`)
      .send({
        title: "Culto Domingo Offline",
        date: "2026-12-20T10:00:00.000Z",
        ministryId: ministry.id,
        songIds: [song.id],
        assignments: [],
      })
      .expect(201);
    const scheduleId = createdSchedule.body.data.id as string;

    await request(app)
      .delete(`/api/schedules/${scheduleId}`)
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);

    const deletedScheduleOp = await request(app)
      .post("/api/sync/operations")
      .set("Authorization", `Bearer ${admin.token}`)
      .send({
        operations: [
          {
            operationId: crypto.randomUUID(),
            dependsOn: [],
            baseRevisions: { [`schedule:${scheduleId}`]: "1" },
            command: {
              type: "schedule.update",
              id: scheduleId,
              payload: {
                title: "Culto Domingo Recriado",
                date: "2026-12-20T10:00:00.000Z",
                ministryId: ministry.id,
                songIds: [song.id],
                assignments: [],
              },
            },
          },
        ],
      })
      .expect(200);
    expect(deletedScheduleOp.body.data.results[0].status).toBe("conflict");

    const scheduleConflictDetail = await request(app)
      .get(`/api/sync/conflicts/${deletedScheduleOp.body.data.results[0].conflictId}`)
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);
    expect(scheduleConflictDetail.body.data.reason).toBe(SyncConflictReason.TARGET_DELETED);
    expect(scheduleConflictDetail.body.data.canRecreate).toBe(true);

    const recreateScheduleRes = await request(app)
      .post(`/api/sync/conflicts/${scheduleConflictDetail.body.data.id}/resolve`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({
        resolutionId: crypto.randomUUID(),
        expectedConflictRevision: scheduleConflictDetail.body.data.conflictRevision,
        expectedServerRevisions: scheduleConflictDetail.body.data.currentServerRevisions,
        decision: "apply_proposal",
        recreateDeleted: true,
      })
      .expect(200);
    expect(recreateScheduleRes.body.data.status).toBe(SyncConflictStatus.RESOLVED_APPLY_PROPOSAL);

    const restoredSchedule = await prisma.schedule.findFirstOrThrow({
      where: { id: scheduleId, tenantId: admin.user.tenantId },
      include: { songs: { where: { isActive: true, deletedAt: null } } },
    });
    expect(restoredSchedule.isActive).toBe(true);
    expect(restoredSchedule.deletedAt).toBeNull();
    expect(restoredSchedule.title).toBe("Culto Domingo Recriado");
    expect(restoredSchedule.songs.map((s) => s.songId)).toEqual([song.id]);
    expect(restoredSchedule.syncRevision).toBeGreaterThan(2);
  });
});
