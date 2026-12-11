import { expect, test, type Page } from "@playwright/test";

const ADMIN_PERMS = [
  "song:view",
  "song:create",
  "song:edit",
  "song:delete",
  "song:attach_to_schedule",
  "schedule:view",
  "schedule:create",
  "schedule:edit",
  "schedule:delete",
  "schedule:respond",
  "schedule:assign_members",
  "ministry:view",
  "instrument:view",
  "member:view",
];

const ARTIST_ID = "11111111-1111-4111-8111-111111111111";
const UNSEEN_SONG_ID = "22222222-2222-4222-8222-222222222222";
const USER_B_SONG_ID = "44444444-4444-4444-8444-444444444444";
const CONFLICT_ID = "55555555-5555-4555-8555-555555555555";
const MINISTRY_ID = "66666666-6666-4666-8666-666666666666";

type MockBackendOptions = {
  forceConflictOnOperations?: boolean;
};

function setupMockBackend(page: Page, options: MockBackendOptions = {}) {
  const tenantA = { id: "tenant-1", name: "Igreja Central" };
  const tenantB = { id: "tenant-2", name: "Igreja Bairro" };

  let activeAccount: "A" | "B" = "A";
  const appliedOperations: Array<Record<string, unknown>> = [];
  const resolvedPayloads: Array<Record<string, unknown>> = [];

  const artistA = {
    id: ARTIST_ID,
    name: "Diante do Trono",
    normalizedName: "diante do trono",
    imageUrl: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    syncRevision: "1",
  };

  let songA = {
    id: UNSEEN_SONG_ID,
    title: "Aleluia Offline Especial",
    normalizedTitle: "aleluia offline especial",
    composer: null,
    originalKey: "G",
    content: "[G]Santo Espírito\n[D]Enche este lugar",
    comments: null,
    bpm: 78,
    cifraUrl: null,
    letraUrl: null,
    audioUrl: null,
    videoUrl: null,
    artistId: ARTIST_ID,
    artist: { id: ARTIST_ID, name: artistA.name, imageUrl: null },
    tags: ["Adoração"],
    ministryIds: [MINISTRY_ID],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    syncRevision: "1",
  };

  const songB = {
    id: USER_B_SONG_ID,
    title: "Canção Exclusiva Conta B",
    normalizedTitle: "cancao exclusiva conta b",
    composer: null,
    originalKey: "C",
    content: "[C]Somente conta B",
    comments: null,
    bpm: 80,
    cifraUrl: null,
    letraUrl: null,
    audioUrl: null,
    videoUrl: null,
    artistId: ARTIST_ID,
    artist: { id: ARTIST_ID, name: "Artista B", imageUrl: null },
    tags: ["Louvor"],
    ministryIds: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    syncRevision: "1",
  };

  let conflictRecord = {
    id: CONFLICT_ID,
    resourceType: "song",
    resourceId: UNSEEN_SONG_ID,
    ministryId: MINISTRY_ID,
    commandType: "song.update",
    reason: "REVISION_MISMATCH",
    status: "OPEN",
    conflictRevision: 1,
    changedFields: ["title", "content"],
    canResolve: true,
    canRecreate: false,
    author: { id: "user-a", name: "Ana Offline" },
    resolvedBy: null as { id: string; name: string } | null,
    resolutionDecision: null as string | null,
    resolutionNote: null as string | null,
    resolvedAt: null as string | null,
    createdAt: "2026-11-30T10:00:00.000Z",
    updatedAt: "2026-11-30T10:00:00.000Z",
    baseRevisions: { [`song:${UNSEEN_SONG_ID}`]: "1" },
    capturedServerRevisions: { [`song:${UNSEEN_SONG_ID}`]: "2" },
    currentServerRevisions: { [`song:${UNSEEN_SONG_ID}`]: "2" },
    targetExists: true,
    baseSnapshot: {
      id: UNSEEN_SONG_ID,
      title: "Aleluia Offline Especial",
      content: "[G]Santo Espírito\n[D]Enche este lugar",
      originalKey: "G",
    },
    serverSnapshot: {
      id: UNSEEN_SONG_ID,
      title: "Aleluia Servidor Atualizado",
      content: "[G]Santo Espírito\n[Em]Vem transformar",
      originalKey: "G",
      artistId: ARTIST_ID,
    },
    proposedSnapshot: {
      title: "Aleluia Editada Offline",
      content: "[G]Santo Espírito\n[D]Enche este lugar\n[C]Aleluia",
      originalKey: "G",
    },
  };

  let conflictsCreated = false;

  const userPayload = () =>
    activeAccount === "A"
      ? {
          id: "user-a",
          name: "Ana Offline",
          email: "ana@example.com",
          role: "TENANT_ADMIN",
          tenantId: tenantA.id,
          permissions: ADMIN_PERMS,
          instruments: [],
          onboarding: { version: "v1", status: "completed", shouldAutoStart: false },
        }
      : {
          id: "user-b",
          name: "Carlos Conta B",
          email: "carlos@example.com",
          role: "TENANT_ADMIN",
          tenantId: tenantB.id,
          permissions: ADMIN_PERMS,
          instruments: [],
          onboarding: { version: "v1", status: "completed", shouldAutoStart: false },
        };

  const tenantPayload = () => (activeAccount === "A" ? tenantA : tenantB);

  const installRoutes = async () => {
    await page.route("**/api/**", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      const pathname = url.pathname;

      if (pathname === "/api/auth/login" && req.method() === "POST") {
        const body = req.postDataJSON() as { email?: string };
        activeAccount = body?.email === "carlos@example.com" ? "B" : "A";
        await route.fulfill({
          json: {
            success: true,
            data: {
              token: `token-${activeAccount}`,
              refreshToken: `refresh-${activeAccount}`,
              user: userPayload(),
              tenant: tenantPayload(),
            },
          },
        });
        return;
      }

      if (pathname === "/api/auth/logout" && req.method() === "POST") {
        await route.fulfill({ json: { success: true, data: {} } });
        return;
      }

      if (pathname === "/api/auth/me") {
        await route.fulfill({
          json: {
            success: true,
            data: { user: userPayload(), tenant: tenantPayload(), permissions: ADMIN_PERMS },
          },
        });
        return;
      }

      if (pathname === "/api/members/me") {
        await route.fulfill({ json: { success: true, data: userPayload() } });
        return;
      }

      if (pathname === "/api/members/me/onboarding") {
        await route.fulfill({
          json: { success: true, data: { version: "v1", status: "completed", shouldAutoStart: false } },
        });
        return;
      }

      if (pathname === "/api/instruments") {
        await route.fulfill({ json: { success: true, data: [] } });
        return;
      }

      if (pathname === "/api/members") {
        await route.fulfill({ json: { success: true, data: [] } });
        return;
      }

      if (pathname === "/api/ministries") {
        await route.fulfill({
          json: {
            success: true,
            data: activeAccount === "A"
              ? [{ id: MINISTRY_ID, name: "Louvor Central", tenantId: tenantA.id, createdAt: "2026-01-01T00:00:00.000Z" }]
              : [],
          },
        });
        return;
      }

      if (pathname === "/api/schedules/me" || pathname === "/api/schedules") {
        await route.fulfill({ json: { success: true, data: [] } });
        return;
      }

      if (pathname === "/api/notifications") {
        await route.fulfill({ json: { success: true, data: { items: [], unreadCount: 0, nextCursor: null } } });
        return;
      }

      if (pathname === "/api/artists") {
        await route.fulfill({
          json: {
            success: true,
            data: {
              items: activeAccount === "A" ? [artistA] : [],
              pagination: { page: 1, limit: 20, total: activeAccount === "A" ? 1 : 0, totalPages: 1 },
            },
          },
        });
        return;
      }

      if (pathname === "/api/songs/tags") {
        await route.fulfill({
          json: {
            success: true,
            data: activeAccount === "A"
              ? { items: [{ id: "tag-1", name: "Adoração", count: 1 }], untaggedCount: 0 }
              : { items: [{ id: "tag-b", name: "Louvor", count: 1 }], untaggedCount: 0 },
          },
        });
        return;
      }

      if (pathname === "/api/songs" && req.method() === "GET") {
        const list = activeAccount === "A" ? [songA] : [songB];
        await route.fulfill({
          json: {
            success: true,
            data: {
              items: list,
              pagination: { page: 1, limit: 20, total: list.length, totalPages: 1 },
              tagCounts: { items: [{ id: "tag-1", name: "Adoração", count: 1 }], untaggedCount: 0 },
            },
          },
        });
        return;
      }

      if (pathname === "/api/sync/bootstrap" && req.method() === "POST") {
        const items = activeAccount === "A"
          ? [
              { collection: "artist", id: artistA.id, operation: "UPSERT", revision: "1", data: artistA },
              {
                collection: "songTag",
                id: "tag-1",
                operation: "UPSERT",
                revision: "1",
                data: { id: "tag-1", name: "Adoração", normalizedName: "adoracao", syncRevision: "1" },
              },
              { collection: "song", id: songA.id, operation: "UPSERT", revision: songA.syncRevision, data: songA },
              {
                collection: "ministry",
                id: MINISTRY_ID,
                operation: "UPSERT",
                revision: "1",
                data: { id: MINISTRY_ID, name: "Louvor Central", tenantId: tenantA.id, createdAt: "2026-01-01T00:00:00.000Z", syncRevision: "1" },
              },
            ]
          : [
              { collection: "song", id: songB.id, operation: "UPSERT", revision: "1", data: songB },
            ];

        await route.fulfill({
          json: {
            success: true,
            data: {
              resetRequired: false,
              approvedScope: {
                collections: ["artist", "songTag", "song", "instrument", "ministry", "member", "schedule", "worshipOrder", "notification"],
                ministryIds: null,
                dateFrom: null,
                dateTo: null,
              },
              items,
              hasMore: false,
              nextPageToken: null,
              cursor: `cursor-${activeAccount}`,
              offlineExpiresAt: "2026-12-30T00:00:00.000Z",
            },
          },
        });
        return;
      }

      if (pathname === "/api/sync/changes") {
        await route.fulfill({
          json: {
            success: true,
            data: {
              resetRequired: false,
              items: [],
              hasMore: false,
              nextCursor: `cursor-${activeAccount}`,
              offlineExpiresAt: "2026-12-30T00:00:00.000Z",
            },
          },
        });
        return;
      }

      if (pathname === "/api/sync/operations" && req.method() === "POST") {
        const body = req.postDataJSON() as { operations: Array<Record<string, unknown>> };
        const results = body.operations.map((op) => {
          appliedOperations.push(op);
          if (options.forceConflictOnOperations) {
            conflictsCreated = true;
            return {
              status: "conflict",
              operationId: op.operationId,
              conflictId: CONFLICT_ID,
            };
          }
          const cmd = op.command as { type: string; payload?: { title?: string } };
          if (cmd.type === "song.update" && cmd.payload?.title) {
            songA = { ...songA, title: cmd.payload.title, syncRevision: "2" };
          }
          return {
            status: "applied",
            operationId: op.operationId,
            revisions: { [`song:${UNSEEN_SONG_ID}`]: "2" },
          };
        });
        await route.fulfill({ json: { success: true, data: { results } } });
        return;
      }

      if (pathname === "/api/sync/conflicts" && req.method() === "GET") {
        const items = conflictsCreated && activeAccount === "A" ? [conflictRecord] : [];
        await route.fulfill({ json: { success: true, data: { items } } });
        return;
      }

      if (pathname === `/api/sync/conflicts/${CONFLICT_ID}` && req.method() === "GET") {
        await route.fulfill({ json: { success: true, data: conflictRecord } });
        return;
      }

      if (pathname === `/api/sync/conflicts/${CONFLICT_ID}/resolve` && req.method() === "POST") {
        const body = req.postDataJSON() as {
          decision: string;
          mergedPayload?: { title?: string; content?: string };
          note?: string;
        };
        resolvedPayloads.push(body as unknown as Record<string, unknown>);
        conflictRecord = {
          ...conflictRecord,
          status:
            body.decision === "keep_current"
              ? "RESOLVED_KEEP_CURRENT"
              : body.decision === "apply_proposal"
                ? "RESOLVED_APPLY_PROPOSAL"
                : "RESOLVED_MERGE",
          conflictRevision: conflictRecord.conflictRevision + 1,
          resolvedBy: { id: "user-a", name: "Ana Offline" },
          resolutionDecision: body.decision.toUpperCase(),
          resolutionNote: body.note ?? null,
          resolvedAt: "2026-11-30T11:00:00.000Z",
        };
        await route.fulfill({ json: { success: true, data: conflictRecord } });
        return;
      }

      await route.fulfill({ json: { success: true, data: {} } });
    });
  };

  return { installRoutes, appliedOperations, resolvedPayloads };
}

async function seedAuthenticatedSession(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem("auth_token", "token-A");
    localStorage.setItem("refresh_token", "refresh-A");
    localStorage.setItem(
      "auth_user",
      JSON.stringify({
        id: "user-a",
        name: "Ana Offline",
        email: "ana@example.com",
        role: "TENANT_ADMIN",
        tenantId: "tenant-1",
      }),
    );
    localStorage.setItem("auth_tenant", JSON.stringify({ id: "tenant-1", name: "Igreja Central" }));
  });
}

test.describe("Modo offline e sincronização E2E", () => {
  test("prepara offline, sobrevive recarga offline, busca e edita música não aberta antes e sincroniza ao reconectar", async ({ page, context }) => {
    const mock = setupMockBackend(page);
    await mock.installRoutes();
    await seedAuthenticatedSession(page);

    await page.goto("/");
    await expect(page.getByTestId("home-offline-panel")).toBeVisible();

    // Prepara modo offline no painel da Home
    await page.getByTestId("home-offline-prepare").click();
    await expect(page.getByTestId("home-offline-badge")).toContainText("Pronto offline");

    // Garante Service Worker ativo antes de cortar rede e recarregar offline
    await page.evaluate(async () => {
      if ("serviceWorker" in navigator) {
        await navigator.serviceWorker.ready;
      }
    });
    await page.reload();
    await expect(page.getByTestId("home-offline-badge")).toContainText("Pronto offline");

    // Corta rede e recarrega a aplicação em modo offline
    await context.setOffline(true);
    await page.reload();

    // Usuário continua autenticado em modo offline (não é expulso para /login)
    await expect(page.getByTestId("offline-status-banner")).toContainText("Sem conexão");
    await expect(page.getByText(/Olá, Ana/i)).toBeVisible();

    // Busca música nunca visitada antes usando #tema
    await page.getByRole("link", { name: "Músicas" }).or(page.getByText("Músicas")).first().click();
    await page.getByPlaceholder("Música, artista ou #tema").fill("#adoracao");
    await expect(page.getByText("Aleluia Offline Especial", { exact: true })).toBeVisible();

    // Abre cifra armazenada localmente
    await page.getByTestId(`song-row-control-${UNSEEN_SONG_ID}`).click();
    await expect(page.getByText("Santo Espírito")).toBeVisible();

    // Edita música offline e valida atualização otimista + pendência
    await page.getByLabel("Editar música").click();
    await page.getByTestId("song-edit-metadata-button").last().click();
    await page.getByTestId("song-title-input").last().fill("Aleluia Editada Offline");
    await page.getByTestId("song-next-button").last().click();
    await page.getByTestId("song-save-button").last().click();

    await expect(page.getByText("Aleluia Editada Offline", { exact: true }).last()).toBeVisible();
    await expect(page.getByTestId("offline-status-banner")).toContainText("1 alteração(ões) aguardando conexão");

    // Reconecta e verifica envio automático da operação
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect.poll(() => mock.appliedOperations.length, { timeout: 10_000 }).toBeGreaterThan(0);
    await expect(page.getByTestId("offline-status-banner")).toHaveCount(0);
  });

  test("exibe revisão de conflito com diff de cifra e conclui mesclagem após conflito na sincronização", async ({ page, context }) => {
    const mock = setupMockBackend(page, { forceConflictOnOperations: true });
    await mock.installRoutes();
    await seedAuthenticatedSession(page);

    await page.goto("/");
    await page.getByTestId("home-offline-prepare").click();
    await expect(page.getByTestId("home-offline-badge")).toContainText("Pronto offline");
    await page.reload();

    // Cria alteração offline
    await context.setOffline(true);
    await page.getByRole("link", { name: "Músicas" }).or(page.getByText("Músicas")).first().click();
    await page.getByTestId(`song-row-control-${UNSEEN_SONG_ID}`).click();
    await page.getByLabel("Editar música").click();
    await page.getByTestId("song-edit-metadata-button").last().click();
    await page.getByTestId("song-title-input").last().fill("Aleluia Editada Offline");
    await page.getByTestId("song-next-button").last().click();
    await page.getByTestId("song-save-button").last().click();

    await expect(page.getByText("Aleluia Editada Offline", { exact: true }).last()).toBeVisible();
    await expect(page.getByTestId("offline-status-banner")).toContainText("1 alteração(ões) aguardando conexão");

    // Reconecta -> backend retorna conflict
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));

    await expect(page.getByTestId("offline-banner-conflicts-btn")).toBeVisible({ timeout: 10_000 });
    await page.getByTestId("offline-banner-conflicts-btn").click();

    await expect(page.getByTestId("conflicts-screen")).toBeVisible();
    await page.getByTestId(`conflict-item-${CONFLICT_ID}`).click();

    await expect(page.getByTestId("conflict-detail-screen")).toBeVisible();
    await expect(page.getByTestId("conflict-chord-diff")).toBeVisible();

    await page.getByTestId("conflict-open-merge").click();
    await page.getByTestId("conflict-merge-input-title").fill("Aleluia Mesclada E2E");
    await page.getByTestId("conflict-submit-merge").click();

    await expect.poll(() => mock.resolvedPayloads.length).toBe(1);
    await expect(page.getByTestId("conflict-status-badge")).toContainText("Mesclado");
  });

  test("avisa ao sair com pendências e mantém isolamento estrito ao trocar de conta", async ({ page, context }) => {
    const mock = setupMockBackend(page);
    await mock.installRoutes();
    await seedAuthenticatedSession(page);

    await page.goto("/");
    await page.getByTestId("home-offline-prepare").click();
    await expect(page.getByTestId("home-offline-badge")).toContainText("Pronto offline");
    await page.reload();

    // Gera pendência offline na conta A
    await context.setOffline(true);
    await page.getByRole("link", { name: "Músicas" }).or(page.getByText("Músicas")).first().click();
    await page.getByTestId(`song-row-control-${UNSEEN_SONG_ID}`).click();
    await page.getByLabel("Editar música").click();
    await page.getByTestId("song-edit-metadata-button").last().click();
    await page.getByTestId("song-title-input").last().fill("Alteração Não Enviada A");
    await page.getByTestId("song-next-button").last().click();
    await page.getByTestId("song-save-button").last().click();

    await expect(page.getByText("Alteração Não Enviada A", { exact: true }).last()).toBeVisible();
    await expect(page.getByTestId("offline-status-banner")).toContainText("1 alteração(ões) aguardando conexão");

    // Vai ao Perfil e tenta sair com pendência -> confirma alerta de descarte
    await page.goto("/profile");
    let dialogMessage = "";
    page.once("dialog", async (dialog) => {
      dialogMessage = dialog.message();
      await dialog.accept();
    });
    await page.getByTestId("logout-submit").click();
    await expect.poll(() => dialogMessage).toContain("ainda não sincronizada");
    await expect(page).toHaveURL(/\/login$/);

    // Loga na conta B e verifica isolamento total
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await page.getByPlaceholder(/e-mail/i).or(page.locator('input[type="email"]')).first().fill("carlos@example.com");
    await page.getByPlaceholder(/senha/i).or(page.locator('input[type="password"]')).first().fill("secret123");
    await page.getByRole("button", { name: /entrar/i }).first().click();

    await expect(page.getByText(/Olá, Carlos/i)).toBeVisible();
    await expect(page.getByTestId("offline-status-banner")).toHaveCount(0);

    await page.getByRole("link", { name: "Músicas" }).or(page.getByText("Músicas")).first().click();
    await expect(page.getByText("Alteração Não Enviada A")).toHaveCount(0);
    await expect(page.getByText("Canção Exclusiva Conta B")).toBeVisible();
  });
});
