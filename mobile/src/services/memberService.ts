import { AxiosError } from "axios";
import { api } from "./api";
import { Member, OnboardingStatus, Role, UserOnboardingState } from "../types";
import { getOfflineDatabase } from "../features/offline/database";
import { listOfflineMembers } from "../features/offline/localQueries";
import { withOfflineRead } from "../features/offline/offlineFallback";

export type CreateMemberPayload = {
  name: string;
  email: string;
  phone?: string;
  password: string;
  role: Extract<Role, "MEMBER" | "MINISTRY_LEADER">;
  comments?: string | null;
  ministryId?: string;
  isLeader?: boolean;
  ministryIds?: string[];
  ministries?: Array<{ ministryId: string; isLeader?: boolean }>;
};

export type UpdateMemberPayload = {
  name?: string;
  email?: string;
  phone?: string | null;
  comments?: string | null;
};

export type LinkMemberMinistryPayload = {
  ministryId: string;
  isLeader?: boolean;
};

export type UpdateMemberPermissionsPayload = {
  role: Extract<Role, "MEMBER" | "MINISTRY_LEADER" | "TENANT_ADMIN">;
  ministries: Array<{
    ministryId: string;
    isLeader: boolean;
  }>;
};

export type UpdateMyProfilePayload = {
  name?: string;
  phone?: string | null;
  avatarUrl?: string | null;
};

export type UpdateMyOnboardingPayload = {
  version?: string;
  status: OnboardingStatus;
};

export type MemberListParams = {
  search?: string;
  ministryId?: string;
  instrumentId?: string;
  role?: Role | string;
  withoutMinistry?: boolean;
  withoutInstrument?: boolean;
};

type ApiResponse<T> = {
  success: boolean;
  data: T;
};

export type MemberInvite = {
  id: string;
  code: string;
  active: boolean;
  ministryId?: string | null;
  ministry?: { id: string; name: string } | null;
  expiresAt?: string | null;
  createdAt: string;
  inviteLink: string;
};

function handleApiError(error: unknown): never {
  if (error instanceof AxiosError) {
    const data = error.response?.data as { error?: string; message?: string } | undefined;
    throw new Error(data?.error ?? data?.message ?? "Erro ao processar membro.");
  }

  if (error instanceof Error) {
    throw error;
  }

  throw new Error("Erro de rede ao processar membro.");
}

export const memberService = {
  async createMember(payload: CreateMemberPayload): Promise<Member> {
    try {
      const response = await api.post<ApiResponse<Member>>("/members", payload);
      return response.data.data;
    } catch (error) {
      handleApiError(error);
    }
  },

  async listMembers(params?: MemberListParams): Promise<Member[]> {
    try {
      return await withOfflineRead({
        collection: "member",
        runOnline: async () => {
          const response = params
            ? await api.get<ApiResponse<Member[]>>("/members", { params })
            : await api.get<ApiResponse<Member[]>>("/members");
          return response.data.data;
        },
        runOffline: async (ctx) => {
          const all = await listOfflineMembers(getOfflineDatabase(), ctx.accountKey, params?.search ?? "");
          return all.filter((member) => {
            if (params?.withoutMinistry && (member.ministries?.length ?? 0) > 0) return false;
            if (params?.ministryId && !(member.ministries ?? []).some((m) => m.ministry.id === params.ministryId)) {
              return false;
            }
            if (params?.withoutInstrument && (member.instruments?.length ?? 0) > 0) return false;
            if (params?.instrumentId && !(member.instruments ?? []).some((i) => i.id === params.instrumentId)) {
              return false;
            }
            if (params?.role && member.role !== params.role) return false;
            return true;
          });
        },
      });
    } catch (error) {
      handleApiError(error);
    }
  },

  async getMember(id: string): Promise<Member> {
    try {
      return await withOfflineRead({
        collection: "member",
        runOnline: async () => {
          const response = await api.get<ApiResponse<Member>>(`/members/${id}`);
          return response.data.data;
        },
        runOffline: async (ctx) => {
          const all = await listOfflineMembers(getOfflineDatabase(), ctx.accountKey);
          const found = all.find((m) => m.id === id);
          if (!found) throw new Error("Membro não encontrado no cache offline.");
          return found;
        },
      });
    } catch (error) {
      handleApiError(error);
    }
  },

  async updateMember(id: string, payload: UpdateMemberPayload): Promise<Member> {
    try {
      const response = await api.patch<ApiResponse<Member>>(`/members/${id}`, payload);
      return response.data.data;
    } catch (error) {
      handleApiError(error);
    }
  },

  async getCurrentMember(): Promise<Member> {
    try {
      return await withOfflineRead({
        collection: "member",
        allowEmptyCache: true,
        runOnline: async () => {
          const response = await api.get<ApiResponse<Member>>("/members/me");
          return response.data.data;
        },
        runOffline: async (ctx) => {
          const all = await listOfflineMembers(getOfflineDatabase(), ctx.accountKey);
          const found = all.find((m) => m.id === ctx.userId);
          if (found) return found;
          const { useAuthStore } = require("../store/authStore") as typeof import("../store/authStore");
          const current = useAuthStore.getState().user;
          if (!current) throw new Error("Dados do usuário indisponíveis offline.");
          return {
            id: current.id,
            name: current.name,
            email: current.email,
            phone: current.phone ?? null,
            avatarUrl: current.avatarUrl ?? null,
            role: current.role,
            tenantId: current.tenantId,
            instruments: current.instruments ?? [],
            ministries: [],
          };
        },
      });
    } catch (error) {
      handleApiError(error);
    }
  },

  async updateMyProfile(payload: UpdateMyProfilePayload): Promise<Member> {
    try {
      const response = await api.patch<ApiResponse<Member>>("/members/me/profile", payload);
      return response.data.data;
    } catch (error) {
      handleApiError(error);
    }
  },

  async getMyOnboarding(version = "v1"): Promise<UserOnboardingState> {
    try {
      const response = await api.get<ApiResponse<UserOnboardingState>>("/members/me/onboarding", {
        params: { version },
      });
      return response.data.data;
    } catch (error) {
      handleApiError(error);
    }
  },

  async updateMyOnboarding(payload: UpdateMyOnboardingPayload): Promise<UserOnboardingState> {
    try {
      const response = await api.patch<ApiResponse<UserOnboardingState>>("/members/me/onboarding", payload);
      return response.data.data;
    } catch (error) {
      handleApiError(error);
    }
  },

  async addMinistry(memberId: string, payload: LinkMemberMinistryPayload): Promise<void> {
    try {
      await api.post(`/members/${memberId}/ministries`, payload);
    } catch (error) {
      handleApiError(error);
    }
  },

  async updatePermissions(memberId: string, payload: UpdateMemberPermissionsPayload): Promise<Member> {
    try {
      const response = await api.patch<ApiResponse<Member>>(`/members/${memberId}/permissions`, payload);
      return response.data.data;
    } catch (error) {
      handleApiError(error);
    }
  },

  async getMemberInvite(ministryId?: string): Promise<MemberInvite> {
    try {
      const response = await api.get<ApiResponse<MemberInvite>>("/auth/member-invite", {
        params: ministryId ? { ministryId } : undefined,
      });
      return response.data.data;
    } catch (error) {
      handleApiError(error);
    }
  },

  async regenerateMemberInvite(ministryId?: string): Promise<MemberInvite> {
    try {
      const response = await api.post<ApiResponse<MemberInvite>>("/auth/member-invite/regenerate", {
        ministryId,
      });
      return response.data.data;
    } catch (error) {
      handleApiError(error);
    }
  },
};
