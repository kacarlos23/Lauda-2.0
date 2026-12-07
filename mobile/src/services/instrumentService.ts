import { AxiosError } from "axios";
import { api } from "./api";
import { Instrument } from "../types";
import { getOfflineDatabase } from "../features/offline/database";
import { foldThemeSearch, listOfflineInstruments } from "../features/offline/localQueries";
import { withOfflineRead } from "../features/offline/offlineFallback";

type ApiResponse<T> = {
  success: boolean;
  data: T;
};

export type UpdateMemberInstrumentsResponse = {
  id: string;
  instruments: Instrument[];
};

export type CreateInstrumentPayload = {
  iconKey?: string | null;
  name: string;
  colorHex?: string | null;
};

export type UpdateInstrumentPayload = {
  iconKey?: string | null;
  name?: string;
  colorHex?: string | null;
};

export type InstrumentListParams = {
  search?: string;
};

function handleApiError(error: unknown): never {
  if (error instanceof AxiosError || (typeof error === "object" && error !== null && "response" in error)) {
    const response = (error as { response?: { data?: { error?: string; message?: string } } }).response;
    const data = response?.data;
    throw new Error(data?.error ?? data?.message ?? "Não foi possível processar instrumentos.");
  }

  if (error instanceof Error) {
    throw error;
  }

  throw new Error("Erro de rede ao processar instrumentos.");
}

export const instrumentService = {
  async getInstruments(params?: InstrumentListParams): Promise<Instrument[]> {
    try {
      return await withOfflineRead({
        collection: "instrument",
        runOnline: async () => {
          const response = params
            ? await api.get<ApiResponse<Instrument[]>>("/instruments", { params })
            : await api.get<ApiResponse<Instrument[]>>("/instruments");
          return response.data.data;
        },
        runOffline: async (ctx) => {
          const all = await listOfflineInstruments(getOfflineDatabase(), ctx.accountKey);
          const q = foldThemeSearch(params?.search);
          return q ? all.filter((i) => foldThemeSearch(i.name).includes(q)) : all;
        },
      });
    } catch (error) {
      handleApiError(error);
    }
  },

  async createInstrument(payload: CreateInstrumentPayload): Promise<Instrument> {
    try {
      const response = await api.post<ApiResponse<Instrument>>("/instruments", payload);
      return response.data.data;
    } catch (error) {
      handleApiError(error);
    }
  },

  async updateInstrument(id: string, payload: UpdateInstrumentPayload): Promise<Instrument> {
    try {
      const response = await api.patch<ApiResponse<Instrument>>(`/instruments/${id}`, payload);
      return response.data.data;
    } catch (error) {
      handleApiError(error);
    }
  },

  async deleteInstrument(id: string): Promise<Instrument> {
    try {
      const response = await api.delete<ApiResponse<Instrument>>(`/instruments/${id}`);
      return response.data.data;
    } catch (error) {
      handleApiError(error);
    }
  },

  async updateMemberInstruments(memberId: string, instrumentIds: string[]): Promise<UpdateMemberInstrumentsResponse> {
    try {
      const response = await api.patch<ApiResponse<UpdateMemberInstrumentsResponse>>(`/members/${memberId}/instruments`, {
        instrumentIds,
      });
      return response.data.data;
    } catch (error) {
      handleApiError(error);
    }
  },

  async updateMyInstruments(instrumentIds: string[]): Promise<UpdateMemberInstrumentsResponse> {
    try {
      const response = await api.patch<ApiResponse<UpdateMemberInstrumentsResponse>>("/members/me/instruments", {
        instrumentIds,
      });
      return response.data.data;
    } catch (error) {
      handleApiError(error);
    }
  },
};
