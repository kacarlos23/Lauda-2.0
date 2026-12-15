import { router } from "expo-router";
import { create } from "zustand";
import { isNetworkError, readNavigatorOnline } from "../features/offline/connectivity";
import { GROUP_HREFS } from "../navigation/routes";
import { api } from "../services/api";
import { authErrorMessage, LOGIN_REQUEST_TIMEOUT_MS } from "../services/authError";
import { memberService } from "../services/memberService";
import { deleteSessionItem, getSessionItem, setSessionItem } from "../services/sessionStorage";
import { Role, Tenant, User } from "../types";
import { sanitizeUserForSessionStorage } from "../utils/sessionUser";
import { invalidateRelatedData, resetAllDomainStores } from "./invalidation";

export type PendingMfaEnrollment = {
  enrollmentToken: string;
  secret: string;
  otpAuthUrl: string;
  email: string;
};

type SessionAuthPayload = {
  accessToken?: string;
  token?: string;
  refreshToken: string;
  user: User;
  tenant?: Tenant;
};

type SessionAuthResponse = {
  success: boolean;
  data: SessionAuthPayload;
};

type LoginAuthResponse = {
  success: boolean;
  data: SessionAuthPayload | ({ mfaEnrollmentRequired: true } & PendingMfaEnrollment);
};

function isMfaEnrollmentPayload(
  data: LoginAuthResponse["data"],
): data is { mfaEnrollmentRequired: true } & PendingMfaEnrollment {
  return "mfaEnrollmentRequired" in data && data.mfaEnrollmentRequired === true;
}

type CurrentUserResponse = {
  success: boolean;
  data: {
    user: User;
    tenant?: Tenant | null;
    permissions?: User["permissions"];
  };
};

type JwtUserPayload = {
  userId?: string;
  id?: string;
  email?: string;
  role?: Role;
  tenantId?: string;
};

interface AuthState {
  user: User | null;
  tenant: Tenant | null;
  accessToken: string | null;
  token: string | null;
  pendingMfaEnrollment: PendingMfaEnrollment | null;
  offlineMode: boolean;
  loading: boolean;
  isLoading: boolean;
  error: string | null;

  login: (email: string, password: string, options?: { mfaCode?: string }) => Promise<void>;
  completeMfaEnrollment: (code: string) => Promise<void>;
  cancelMfaEnrollment: () => void;
  register: (churchName: string, name: string, email: string, password: string) => Promise<void>;
  memberRegister: (input: {
    inviteCode: string;
    name: string;
    email: string;
    phone?: string;
    password: string;
  }) => Promise<void>;
  applyCurrentUser: (partialUser: Partial<User>) => Promise<void>;
  refreshCurrentUser: () => Promise<void>;
  updateCurrentUser: (partialUser: Partial<User>) => Promise<void>;
  logout: (revokeServer?: boolean, options?: { preserveOfflineData?: boolean }) => Promise<void>;
  logoutAll: () => Promise<void>;
  loadSession: () => Promise<void>;
}

function extractAuthError(error: unknown): string {
  return authErrorMessage(error);
}

function decodeJwtPayload(token: string): JwtUserPayload | null {
  const [, payload] = token.split(".");
  if (!payload) return null;

  try {
    const normalized = payload.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), "=");
    return JSON.parse(globalThis.atob(padded)) as JwtUserPayload;
  } catch {
    return null;
  }
}

function userFromToken(token: string): User | null {
  const payload = decodeJwtPayload(token);
  const id = payload?.userId ?? payload?.id;

  if (!id || !payload?.email || !payload.role || !payload.tenantId) {
    return null;
  }

  return {
    id,
    name: payload.email.split("@")[0],
    email: payload.email,
    role: payload.role,
    tenantId: payload.tenantId,
  };
}

async function persistSession(data: SessionAuthPayload): Promise<string> {
  const accessToken = data.accessToken ?? data.token;
  if (!accessToken) {
    throw new Error("Access token ausente na resposta de autenticação");
  }

  await setSessionItem("auth_token", accessToken);
  await setSessionItem("refresh_token", data.refreshToken);
  await setSessionItem("auth_user", JSON.stringify(sanitizeUserForSessionStorage(data.user)));
  if (data.tenant) {
    await setSessionItem("auth_tenant", JSON.stringify(data.tenant));
  }

  return accessToken;
}

async function clearSession(): Promise<void> {
  await deleteSessionItem("auth_token");
  await deleteSessionItem("refresh_token");
  await deleteSessionItem("auth_user");
  await deleteSessionItem("auth_tenant");
}

async function readOfflineAccountStatus(user: User | null): Promise<{
  prepared: boolean;
  sessionLocked: boolean;
  windowExpired: boolean;
}> {
  if (!user?.tenantId) {
    return { prepared: false, sessionLocked: false, windowExpired: false };
  }
  try {
    const { buildOfflineScopeKey } = require("../features/offline/offlineStore") as typeof import("../features/offline/offlineStore");
    const { getOfflineDatabase } = require("../features/offline/database") as typeof import("../features/offline/database");
    const { toAccountKey } = require("../features/offline/contracts") as typeof import("../features/offline/contracts");
    const scope = buildOfflineScopeKey(user.tenantId, user.id);
    if (!scope) {
      return { prepared: false, sessionLocked: false, windowExpired: false };
    }
    const meta = await getOfflineDatabase().getMeta(toAccountKey(scope));
    if (!meta) {
      return { prepared: false, sessionLocked: false, windowExpired: false };
    }
    const expiresMs = meta.offlineExpiresAt ? new Date(meta.offlineExpiresAt).getTime() : NaN;
    return {
      prepared: Boolean(meta.lastSyncAt),
      sessionLocked: Boolean(meta.sessionLocked),
      windowExpired: Number.isFinite(expiresMs) && expiresMs <= Date.now(),
    };
  } catch {
    return { prepared: false, sessionLocked: false, windowExpired: false };
  }
}

async function unlockOfflineSession(user: User): Promise<void> {
  if (!user.tenantId) return;
  try {
    const { buildOfflineScopeKey, useOfflineStore } = require("../features/offline/offlineStore") as typeof import("../features/offline/offlineStore");
    const scope = buildOfflineScopeKey(user.tenantId, user.id);
    if (!scope) return;
    await useOfflineStore.getState().initializeForAccount(scope);
    if (useOfflineStore.getState().sessionLocked) {
      await useOfflineStore.getState().markSessionLocked(false);
    }
  } catch {
    // Non-fatal in minimal test setups.
  }
}

async function clearOfflineAccountAndDrafts(user: User | null): Promise<void> {
  try {
    const { clearAllFormDrafts } = require("../services/formDraftStorage") as typeof import("../services/formDraftStorage");
    await clearAllFormDrafts();
  } catch {
    // Form draft cleanup is best-effort.
  }
  if (!user?.tenantId) return;
  try {
    const { buildOfflineScopeKey, useOfflineStore } = require("../features/offline/offlineStore") as typeof import("../features/offline/offlineStore");
    const scope = buildOfflineScopeKey(user.tenantId, user.id);
    if (scope) {
      await useOfflineStore.getState().clearAccountData(scope);
    }
  } catch {
    // Offline cleanup is best-effort.
  }
}

export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  tenant: null,
  accessToken: null,
  token: null,
  pendingMfaEnrollment: null,
  offlineMode: false,
  loading: false,
  isLoading: true,
  error: null,

  loadSession: async () => {
    set({ loading: true, isLoading: true, error: null });

    try {
      const storedToken = await getSessionItem("auth_token");
      const storedUser = await getSessionItem("auth_user");
      const storedTenant = await getSessionItem("auth_tenant");

      if (!storedToken) {
        resetAllDomainStores();
        set({ user: null, tenant: null, accessToken: null, token: null, offlineMode: false, loading: false, isLoading: false });
        return;
      }

      const tokenUser = userFromToken(storedToken);
      const storedUserData = storedUser ? (JSON.parse(storedUser) as User) : null;
      const user = storedUserData && tokenUser ? { ...storedUserData, ...tokenUser } : storedUserData ?? tokenUser;
      const tenant = storedTenant ? (JSON.parse(storedTenant) as Tenant) : null;

      const offlineStatus = await readOfflineAccountStatus(user);
      if (offlineStatus.sessionLocked) {
        await clearSession();
        resetAllDomainStores();
        set({
          user: null,
          tenant: null,
          accessToken: null,
          token: null,
          offlineMode: false,
          loading: false,
          isLoading: false,
          error: "Sessão expirada. Entre novamente para sincronizar alterações pendentes.",
        });
        return;
      }

      set({
        user,
        tenant,
        accessToken: storedToken,
        token: storedToken,
        offlineMode: !readNavigatorOnline(),
        loading: false,
        isLoading: false,
      });
      await useAuthStore.getState().refreshCurrentUser();
    } catch {
      await clearSession();
      resetAllDomainStores();
      set({
        user: null,
        tenant: null,
        accessToken: null,
        token: null,
        pendingMfaEnrollment: null,
        offlineMode: false,
        loading: false,
        isLoading: false,
        error: "Sessão inválida. Faça login novamente.",
      });
    }
  },

  login: async (email, password, options) => {
    set({ loading: true, error: null, pendingMfaEnrollment: null });

    try {
      const mfaCode = options?.mfaCode?.trim();
      const payload = mfaCode ? { email, password, mfaCode } : { email, password };
      const response = await api.post<LoginAuthResponse>(
        "/auth/login",
        payload,
        { timeout: LOGIN_REQUEST_TIMEOUT_MS },
      );
      const data = response.data.data;
      if (isMfaEnrollmentPayload(data)) {
        set({
          pendingMfaEnrollment: {
            enrollmentToken: data.enrollmentToken,
            secret: data.secret,
            otpAuthUrl: data.otpAuthUrl,
            email: data.email,
          },
          loading: false,
          isLoading: false,
          error: null,
        });
        return;
      }
      resetAllDomainStores();
      const accessToken = await persistSession(data);
      set({
        user: data.user,
        tenant: data.tenant ?? null,
        accessToken,
        token: accessToken,
        pendingMfaEnrollment: null,
        offlineMode: false,
        loading: false,
        isLoading: false,
        error: null,
      });
      await unlockOfflineSession(data.user);
    } catch (error) {
      const message = extractAuthError(error);
      set({ loading: false, isLoading: false, error: message });
      throw error;
    }
  },

  completeMfaEnrollment: async (code) => {
    const pending = useAuthStore.getState().pendingMfaEnrollment;
    if (!pending) {
      const missingError = new Error("Sessão de configuração MFA expirada. Faça login novamente.");
      set({ loading: false, isLoading: false, error: missingError.message });
      throw missingError;
    }

    set({ loading: true, error: null });
    try {
      const response = await api.post<SessionAuthResponse>(
        "/auth/mfa/complete-enrollment",
        { enrollmentToken: pending.enrollmentToken, code: code.trim() },
        { timeout: LOGIN_REQUEST_TIMEOUT_MS },
      );
      resetAllDomainStores();
      const accessToken = await persistSession(response.data.data);
      set({
        user: response.data.data.user,
        tenant: response.data.data.tenant ?? null,
        accessToken,
        token: accessToken,
        pendingMfaEnrollment: null,
        offlineMode: false,
        loading: false,
        isLoading: false,
        error: null,
      });
      await unlockOfflineSession(response.data.data.user);
    } catch (error) {
      const message = extractAuthError(error);
      set({ loading: false, isLoading: false, error: message });
      throw error;
    }
  },

  cancelMfaEnrollment: () => {
    set({ pendingMfaEnrollment: null, error: null, loading: false, isLoading: false });
  },

  register: async (churchName, name, email, password) => {
    set({ loading: true, error: null });

    try {
      const response = await api.post<SessionAuthResponse>("/auth/register", {
        churchName,
        name,
        email,
        password,
      });
      resetAllDomainStores();
      const accessToken = await persistSession(response.data.data);
      set({
        user: response.data.data.user,
        tenant: response.data.data.tenant ?? null,
        accessToken,
        token: accessToken,
        offlineMode: false,
        loading: false,
        isLoading: false,
        error: null,
      });
      await unlockOfflineSession(response.data.data.user);
    } catch (error) {
      const message = extractAuthError(error);
      set({ loading: false, isLoading: false, error: message });
      throw error;
    }
  },

  memberRegister: async (input) => {
    set({ loading: true, error: null });

    try {
      const response = await api.post<SessionAuthResponse>("/auth/member-register", input);
      resetAllDomainStores();
      const accessToken = await persistSession(response.data.data);
      set({
        user: response.data.data.user,
        tenant: response.data.data.tenant ?? null,
        accessToken,
        token: accessToken,
        offlineMode: false,
        loading: false,
        isLoading: false,
        error: null,
      });
      await unlockOfflineSession(response.data.data.user);
    } catch (error) {
      const message = extractAuthError(error);
      set({ loading: false, isLoading: false, error: message });
      throw error;
    }
  },

  applyCurrentUser: async (partialUser) => {
    const currentUser = useAuthStore.getState().user;
    if (!currentUser) return;

    const nextUser = { ...currentUser, ...partialUser };
    if (nextUser.id !== currentUser.id || nextUser.tenantId !== currentUser.tenantId) {
      resetAllDomainStores();
    }
    await setSessionItem("auth_user", JSON.stringify(sanitizeUserForSessionStorage(nextUser)));
    set({ user: nextUser, error: null });
    await invalidateRelatedData({ reason: "user", userId: nextUser.id });
  },

  refreshCurrentUser: async () => {
    const currentUser = useAuthStore.getState().user;
    if (!currentUser) return;

    try {
      const response = await api.get<CurrentUserResponse>("/auth/me");
      const nextUser = {
        ...currentUser,
        ...response.data.data.user,
        ...(response.data.data.permissions ? { permissions: response.data.data.permissions } : {}),
      };
      if (nextUser.id !== currentUser.id || nextUser.tenantId !== currentUser.tenantId) {
        resetAllDomainStores();
      }
      await setSessionItem("auth_user", JSON.stringify(sanitizeUserForSessionStorage(nextUser)));
      if (response.data.data.tenant) {
        await setSessionItem("auth_tenant", JSON.stringify(response.data.data.tenant));
      }
      set({
        user: nextUser,
        ...(response.data.data.tenant !== undefined ? { tenant: response.data.data.tenant } : {}),
        offlineMode: false,
        error: null,
      });
    } catch (error) {
      if (isNetworkError(error) || !readNavigatorOnline()) {
        const offlineStatus = await readOfflineAccountStatus(currentUser);
        if (offlineStatus.prepared && offlineStatus.windowExpired) {
          await clearSession();
          resetAllDomainStores();
          set({
            user: null,
            tenant: null,
            accessToken: null,
            token: null,
            offlineMode: false,
            error: "Janela de acesso offline expirada. Conecte-se à internet e entre novamente.",
          });
          return;
        }
        set({ offlineMode: true, error: null });
        return;
      }
      set({ error: extractAuthError(error) });
    }
  },

  updateCurrentUser: async (partialUser) => {
    const currentUser = useAuthStore.getState().user;
    if (!currentUser) return;

    const previousUser = currentUser;
    const optimisticUser = { ...currentUser, ...partialUser };
    const shouldPersistProfile =
      Object.prototype.hasOwnProperty.call(partialUser, "name") ||
      Object.prototype.hasOwnProperty.call(partialUser, "phone") ||
      Object.prototype.hasOwnProperty.call(partialUser, "avatarUrl");

    await setSessionItem("auth_user", JSON.stringify(sanitizeUserForSessionStorage(optimisticUser)));
    set({ user: optimisticUser, error: null });

    if (!shouldPersistProfile) {
      await invalidateRelatedData({ reason: "user", userId: optimisticUser.id });
      return;
    }

    try {
      const updated = await memberService.updateMyProfile({
        name: partialUser.name,
        phone: partialUser.phone,
        avatarUrl: partialUser.avatarUrl,
      });
      const nextUser = { ...optimisticUser, ...updated };
      await setSessionItem("auth_user", JSON.stringify(sanitizeUserForSessionStorage(nextUser)));
      set({ user: nextUser, error: null });
      await invalidateRelatedData({ reason: "user", userId: nextUser.id });
    } catch (error) {
      await setSessionItem("auth_user", JSON.stringify(sanitizeUserForSessionStorage(previousUser)));
      set({ user: previousUser, error: extractAuthError(error) });
      throw error;
    }
  },

  logout: async (revokeServer = true, options) => {
    const previousUser = useAuthStore.getState().user;
    try {
      try {
        const { disablePushNotifications } = await import("../services/pushNotificationService");
        await disablePushNotifications();
      } catch {
        // A stale push registration must not block logout.
      }
      if (revokeServer) await api.post("/auth/logout");
    } catch {
      // A revoked/expired server session must never prevent local cleanup.
    } finally {
      if (!options?.preserveOfflineData) {
        await clearOfflineAccountAndDrafts(previousUser);
      }
      await clearSession();
      resetAllDomainStores();
      set({
        user: null,
        tenant: null,
        accessToken: null,
        token: null,
        pendingMfaEnrollment: null,
        offlineMode: false,
        loading: false,
        isLoading: false,
        error: null,
      });
      router.replace(GROUP_HREFS.auth);
    }
  },

  logoutAll: async () => {
    const previousUser = useAuthStore.getState().user;
    try {
      try {
        const { disablePushNotifications } = await import("../services/pushNotificationService");
        await disablePushNotifications();
      } catch {
        // A stale push registration must not block logout-all.
      }
      await api.post("/auth/logout-all");
    } catch {
      // Offline or revoked server session must not prevent local cleanup.
    } finally {
      await clearOfflineAccountAndDrafts(previousUser);
      await clearSession();
      resetAllDomainStores();
      set({
        user: null,
        tenant: null,
        accessToken: null,
        token: null,
        pendingMfaEnrollment: null,
        offlineMode: false,
        loading: false,
        isLoading: false,
        error: null,
      });
      router.replace(GROUP_HREFS.auth);
    }
  },
}));
