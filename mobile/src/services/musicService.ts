import { normalizeChordText, normalizeSongContent } from "../../../src/utils/chordText";
import { AxiosError } from "axios";
import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { Platform } from "react-native";
import { api } from "./api";
import { SongTransferExistingMode, SongTransferField } from "../../../src/constants/songTransferFields";
import { getOfflineDatabase } from "../features/offline/database";
import {
  getOfflineSong,
  queryOfflineArtists,
  queryOfflineSongs,
  queryOfflineSongTagCounts,
} from "../features/offline/localQueries";
import { withOfflineRead, withOfflineWrite } from "../features/offline/offlineFallback";
import {
  enqueueOfflineArtistCreate,
  enqueueOfflineArtistUpdate,
  enqueueOfflineSongCreate,
  enqueueOfflineSongDelete,
  enqueueOfflineSongTagChange,
  enqueueOfflineSongTagsBatch,
  enqueueOfflineSongUpdate,
} from "../features/offline/offlineMutations";
import { Artist, MusicalKey, Pagination, Song } from "../types";

type ApiResponse<T> = { success: boolean; data: T };
export type Paginated<T> = { items: T[]; pagination: Pagination };
export type PaginatedSongs = Paginated<Song> & { tagCounts?: SongTagCounts };

export type ArtistPayload = { name: string; imageUrl?: string | null };
export type SongPayload = {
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
};

export type SongListParams = {
  artistId?: string;
  originalKey?: MusicalKey;
  ministryId?: string;
  tags?: string[];
  untagged?: boolean;
  includeTagCounts?: boolean;
};

export type SongTagOption = { id: string; name: string };
export type SongTagCounts = { items: Array<SongTagOption & { count: number }>; untaggedCount: number };
export type SongThemeOperation = "add" | "remove";
export type SongThemeChange = { id: string; tags: string[] };
export type SongThemeBatchResult = { items: SongThemeChange[]; updated: number };

export type PortableSong = {
  title: string;
  artist: string;
  originalKey?: MusicalKey;
  content?: string;
  bpm?: number | null;
  cifraUrl?: string | null;
  letraUrl?: string | null;
  audioUrl?: string | null;
  videoUrl?: string | null;
  comments?: string | null;
  tags?: string[];
};

export type SongTransferOptions = {
  fields?: SongTransferField[];
  existing?: SongTransferExistingMode;
};

export type SongTransferDocument = {
  format: "lauda.music-catalog";
  version: 1;
  songs: PortableSong[];
};

export type SongTransferPreviewStatus = "CREATE" | "UPDATE" | "LINK" | "RESTORE" | "ALREADY_LINKED" | "SKIPPED" | "CONFLICT" | "INVALID";
export type SongTransferPreview = {
  documentHash: string;
  total: number;
  unique: number;
  counts: Record<SongTransferPreviewStatus, number>;
  items: Array<{ index: number; title: string; artist: string; status: SongTransferPreviewStatus; reason?: string; differences?: string[] }>;
};

export type SongTransferResult = {
  created: number;
  updated?: number;
  linked: number;
  restored: number;
  skipped?: number;
  alreadyLinked: number;
  conflicts: number;
  invalid: number;
  total: number;
  documentHash: string;
};

type ApiErrorPayload = {
  error?: string;
  message?: string;
  code?: string | number;
  details?: { songIds?: string[] } | string[];
};

export class SongsUnavailableClientError extends Error {
  readonly songIds: string[];

  constructor(songIds: string[], message = "Uma ou mais músicas selecionadas não estão mais disponíveis") {
    super(message);
    this.songIds = songIds;
    Object.setPrototypeOf(this, SongsUnavailableClientError.prototype);
  }
}

export type CifraClubSearchResult = {
  title: string;
  artist: string;
  url: string;
  originalKey?: string | null;
};

export type CifraClubSearchParams = {
  artist?: string;
  title?: string;
};

export type CifraClubImportResult = {
  title: string;
  artist: string;
  originalKey: MusicalKey;
  cifraUrl: string;
  content: string;
  source: "download" | "page-fallback";
};

function decodeBytes(bytes: Uint8Array): string {
  const encoded = Array.from(bytes, (byte) => `%${byte.toString(16).padStart(2, "0")}`).join("");
  try { return decodeURIComponent(encoded); }
  catch { return Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""); }
}

function parseErrorPayload(value: unknown): ApiErrorPayload | undefined {
  let candidate = value;
  if (candidate instanceof ArrayBuffer) candidate = decodeBytes(new Uint8Array(candidate));
  else if (ArrayBuffer.isView(candidate)) {
    candidate = decodeBytes(new Uint8Array(candidate.buffer, candidate.byteOffset, candidate.byteLength));
  }

  if (typeof candidate === "string") {
    const raw = candidate;
    try { candidate = JSON.parse(raw); }
    catch { return { error: raw }; }
  }
  return typeof candidate === "object" && candidate !== null ? candidate as ApiErrorPayload : undefined;
}

function apiError(error: unknown, fallback: string): never {
  if (error instanceof AxiosError || (typeof error === "object" && error !== null && "response" in error)) {
    const axiosError = error as AxiosError<unknown>;
    if (axiosError.code === "ERR_CANCELED") throw error;
    if (axiosError.code === "ECONNABORTED") {
      throw new Error("A conexão demorou demais para responder. Tente novamente em alguns segundos.");
    }
    if (!axiosError.response) {
      throw new Error("Não foi possível conectar ao backend. Verifique se o servidor está ligado.");
    }
    const data = parseErrorPayload(axiosError.response.data);
    if (axiosError.response.status === 409 && data?.code === "SONGS_UNAVAILABLE") {
      throw new SongsUnavailableClientError(!Array.isArray(data.details) ? data.details?.songIds ?? [] : [], data.error ?? fallback);
    }
    if (data?.code === "VALIDATION_ERROR" && Array.isArray(data.details)) {
      const details = data.details.slice(0, 5).map((detail) => detail.replace(/document\.songs\.(\d+)\./g, (_, index) => `Música ${Number(index) + 1} · `));
      throw new Error(`${data.error ?? fallback}: ${details.join("; ")}`);
    }
    throw new Error(data?.error ?? data?.message ?? fallback);
  }
  if (error instanceof Error) throw error;
  throw new Error(fallback);
}

export const musicService = {
  async listArtists(search = "", page = 1, limit = 20): Promise<Paginated<Artist>> {
    try {
      return await withOfflineRead({
        collection: "artist",
        runOnline: async () => {
          const response = await api.get<ApiResponse<Paginated<Artist>>>("/artists", { params: { search, page, limit } });
          return response.data.data;
        },
        runOffline: async (ctx) => queryOfflineArtists(getOfflineDatabase(), ctx.accountKey, search, page, limit),
      });
    } catch (error) { apiError(error, "Não foi possível carregar os artistas."); }
  },

  async createArtist(payload: ArtistPayload): Promise<Artist> {
    try {
      return await withOfflineWrite({
        runOnline: async () => {
          const response = await api.post<ApiResponse<Artist>>("/artists", payload);
          return response.data.data;
        },
        runOffline: async (ctx) => (await enqueueOfflineArtistCreate(ctx.accountKey, payload)).artist,
      });
    } catch (error) { apiError(error, "Não foi possível criar o artista."); }
  },

  async updateArtist(id: string, payload: Partial<ArtistPayload>): Promise<Artist> {
    try {
      return await withOfflineWrite({
        runOnline: async () => {
          const response = await api.patch<ApiResponse<Artist>>(`/artists/${id}`, payload);
          return response.data.data;
        },
        runOffline: async (ctx) => (await enqueueOfflineArtistUpdate(ctx.accountKey, id, payload)).artist,
      });
    } catch (error) { apiError(error, "Não foi possível atualizar o artista."); }
  },

  async listSongs(search = "", page = 1, limit = 20, filters?: SongListParams, signal?: AbortSignal): Promise<PaginatedSongs> {
    try {
      return await withOfflineRead({
        collection: "song",
        runOnline: async () => {
          const { tags, ...rest } = filters ?? {};
          const response = await api.get<ApiResponse<PaginatedSongs>>("/songs", {
            params: {
              ...rest,
              ...(tags?.length ? { tags: tags.join(",") } : {}),
              search,
              page,
              limit,
            },
            signal,
          });
          const data = response.data.data;
          const tagCounts = data.tagCounts
            ? {
                items: (data.tagCounts.items ?? []).map(({ count = 0, ...tag }) => ({ ...tag, count })),
                untaggedCount: data.tagCounts.untaggedCount ?? 0,
              }
            : undefined;
          return {
            ...data,
            items: data.items.map(normalizeSongContent),
            ...(tagCounts ? { tagCounts } : {}),
          };
        },
        runOffline: async (ctx) => {
          const offlineResult = await queryOfflineSongs(getOfflineDatabase(), ctx.accountKey, {
            search,
            page,
            limit,
            ...filters,
          });
          return {
            ...offlineResult,
            items: offlineResult.items.map(normalizeSongContent),
          };
        },
      });
    } catch (error) { apiError(error, "Não foi possível carregar as músicas."); }
  },

  async listSongTags(): Promise<SongTagOption[]> {
    return (await musicService.listSongTagCounts()).items;
  },

  async listSongTagCounts(
    search = "",
    { artistId, originalKey, ministryId }: SongListParams = {},
    signal?: AbortSignal,
  ): Promise<SongTagCounts> {
    try {
      return await withOfflineRead({
        collection: "song",
        runOnline: async () => {
          const response = await api.get<ApiResponse<SongTagCounts>>("/songs/tags", {
            params: { search, artistId, originalKey, ministryId },
            signal,
          });
          const { items = [], untaggedCount = 0 } = response.data.data ?? {};
          return { items: items.map(({ count = 0, ...tag }) => ({ ...tag, count })), untaggedCount };
        },
        runOffline: async (ctx) =>
          queryOfflineSongTagCounts(getOfflineDatabase(), ctx.accountKey, search, {
            artistId,
            originalKey,
            ministryId,
          }),
      });
    } catch (error) { apiError(error, "Não foi possível carregar os temas."); }
  },

  async changeSongTheme(songId: string, operation: SongThemeOperation, name: string): Promise<SongThemeChange> {
    try {
      return await withOfflineWrite({
        runOnline: async () => {
          const response = await api.patch<ApiResponse<SongThemeChange>>(`/songs/${songId}/tags`, { operation, name });
          return response.data.data;
        },
        runOffline: async (ctx) => {
          const result = await enqueueOfflineSongTagChange(ctx.accountKey, songId, operation, name);
          return { id: songId, tags: result.tags };
        },
      });
    } catch (error) { apiError(error, "Não foi possível salvar o tema."); }
  },

  async changeSongThemes(
    songIds: string[],
    operation: SongThemeOperation,
    tagIds: string[],
    newTags: string[] = [],
  ): Promise<SongThemeBatchResult> {
    try {
      return await withOfflineWrite({
        runOnline: async () => {
          const response = await api.patch<ApiResponse<SongThemeBatchResult>>("/songs/tags/batch", {
            songIds, operation, tagIds, ...(newTags.length ? { newTags } : {}),
          });
          return response.data.data;
        },
        runOffline: async (ctx) => {
          const result = await enqueueOfflineSongTagsBatch(ctx.accountKey, songIds, operation, tagIds, newTags);
          return { items: result.items, updated: result.updated };
        },
      });
    } catch (error) { apiError(error, "Não foi possível aplicar os temas."); }
  },

  async getSong(id: string): Promise<Song> {
    try {
      return await withOfflineRead({
        collection: "song",
        runOnline: async () => {
          const response = await api.get<ApiResponse<Song>>(`/songs/${id}`);
          return normalizeSongContent(response.data.data);
        },
        runOffline: async (ctx) => {
          const song = await getOfflineSong(getOfflineDatabase(), ctx.accountKey, id);
          if (!song) {
            throw new Error("Música não disponível no cache offline.");
          }
          return normalizeSongContent(song);
        },
      });
    } catch (error) { apiError(error, "Não foi possível carregar a música."); }
  },

  async createSong(payload: SongPayload): Promise<Song> {
    try {
      return await withOfflineWrite({
        runOnline: async () => {
          const response = await api.post<ApiResponse<Song>>("/songs", payload);
          return normalizeSongContent(response.data.data);
        },
        runOffline: async (ctx) => {
          const result = await enqueueOfflineSongCreate(ctx.accountKey, payload);
          return normalizeSongContent(result.song);
        },
      });
    } catch (error) { apiError(error, "Não foi possível criar a música."); }
  },

  async updateSong(id: string, payload: Partial<SongPayload>): Promise<Song> {
    try {
      return await withOfflineWrite({
        runOnline: async () => {
          const response = await api.patch<ApiResponse<Song>>(`/songs/${id}`, payload);
          return normalizeSongContent(response.data.data);
        },
        runOffline: async (ctx) => {
          const result = await enqueueOfflineSongUpdate(ctx.accountKey, id, payload);
          return normalizeSongContent(result.song);
        },
      });
    } catch (error) { apiError(error, "Não foi possível atualizar a música."); }
  },

  async deleteSong(id: string): Promise<void> {
    try {
      await withOfflineWrite({
        runOnline: async () => {
          await api.delete(`/songs/${id}`);
        },
        runOffline: async (ctx) => {
          await enqueueOfflineSongDelete(ctx.accountKey, id);
        },
      });
    } catch (error) { apiError(error, "Não foi possível excluir a música."); }
  },

  async searchCifraClub({ artist, title }: CifraClubSearchParams): Promise<CifraClubSearchResult[]> {
    try {
      const response = await api.get<ApiResponse<{ items: CifraClubSearchResult[] }>>("/songs/cifra-club/search", {
        params: {
          ...(artist?.trim() ? { artist: artist.trim() } : {}),
          ...(title?.trim() ? { title: title.trim() } : {}),
        },
        timeout: 90000,
      });
      return response.data.data.items;
    } catch (error) { apiError(error, "Não foi possível buscar no Cifra Club. Verifique a conexão com o backend e tente novamente."); }
  },

  async importCifraClub(url: string): Promise<CifraClubImportResult> {
    try {
      const response = await api.post<ApiResponse<CifraClubImportResult>>("/songs/cifra-club/import", { url }, { timeout: 45000 });
      return { ...response.data.data, content: normalizeChordText(response.data.data.content) };
    } catch (error) { apiError(error, "Não foi possível importar a cifra do Cifra Club. Verifique a conexão com o backend e tente novamente."); }
  },

  async exportSongs(songIds: string[], filename: string, transpositions?: Record<string, number>): Promise<void> {
    try {
      const response = await api.post<ArrayBuffer>("/songs/export", { songIds, ...(transpositions ? { transpositions } : {}) }, { responseType: "arraybuffer" });
      const bytes = new Uint8Array(response.data);
      if (Platform.OS === "web") {
        const blob = new Blob([bytes], { type: "application/pdf" });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = filename;
        document.body.appendChild(anchor);
        try { anchor.click(); }
        finally {
          anchor.remove();
          setTimeout(() => URL.revokeObjectURL(url), 60_000);
        }
        return;
      }

      const file = new File(Paths.cache, filename);
      file.create({ overwrite: true });
      file.write(bytes);
      if (!await Sharing.isAvailableAsync()) throw new Error("Compartilhamento não disponível neste dispositivo.");
      await Sharing.shareAsync(file.uri, { mimeType: "application/pdf", UTI: "com.adobe.pdf", dialogTitle: "Exportar cifras" });
    } catch (error) { apiError(error, "Não foi possível exportar as cifras."); }
  },

  async exportSongData(ministryId: string, ministryName: string, options?: SongTransferOptions): Promise<void> {
    try {
      const response = await api.post<SongTransferDocument>("/songs/data-export", {
        ministryId,
        ...(options?.fields ? { fields: options.fields } : {}),
      }, { timeout: 120_000 });
      const content = JSON.stringify(response.data, null, 2);
      const safeMinistry = ministryName.normalize("NFKD").replace(/[^a-zA-Z0-9 -]/g, "").trim().replace(/\s+/g, "-").toLowerCase() || "ministerio";
      const filename = `lauda-musicas-${safeMinistry}-${new Date().toISOString().slice(0, 10)}.json`;
      if (Platform.OS === "web") {
        const blob = new Blob([content], { type: "application/json;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = filename;
        document.body.appendChild(anchor);
        try { anchor.click(); }
        finally {
          anchor.remove();
          // Some browsers begin reading the blob only after the click handler returns.
          setTimeout(() => URL.revokeObjectURL(url), 60_000);
        }
        return;
      }
      const file = new File(Paths.cache, filename);
      file.create({ overwrite: true });
      file.write(content);
      if (!await Sharing.isAvailableAsync()) throw new Error("Compartilhamento não disponível neste dispositivo.");
      await Sharing.shareAsync(file.uri, { mimeType: "application/json", dialogTitle: "Exportar músicas do Lauda" });
    } catch (error) { apiError(error, "Não foi possível exportar os dados das músicas."); }
  },

  async previewSongData(ministryId: string, document: SongTransferDocument, options?: SongTransferOptions): Promise<SongTransferPreview> {
    try {
      const response = await api.post<ApiResponse<SongTransferPreview>>("/songs/data-import/preview", { ministryId, document, ...options }, { timeout: 120_000 });
      return response.data.data;
    } catch (error) { apiError(error, "Não foi possível revisar o arquivo de músicas."); }
  },

  async commitSongData(ministryId: string, document: SongTransferDocument, documentHash: string, options?: SongTransferOptions): Promise<SongTransferResult> {
    try {
      const response = await api.post<ApiResponse<SongTransferResult>>("/songs/data-import/commit", { ministryId, document, documentHash, ...options }, { timeout: 150_000 });
      return response.data.data;
    } catch (error) { apiError(error, "Não foi possível importar as músicas."); }
  },
};
