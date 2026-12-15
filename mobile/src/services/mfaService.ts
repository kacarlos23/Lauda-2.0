import { api } from "./api";
import { authErrorMessage } from "./authError";

export type MfaSetupPayload = {
  secret: string;
  otpAuthUrl: string;
};

export type MfaConfirmPayload = {
  enabled: boolean;
  verifiedAt: string;
  stepUpExpiresAt: string;
};

export type StepUpPayload = {
  verifiedAt: string;
  expiresAt: string;
};

export function normalizeTotpCode(value: string): string {
  return value.replace(/\D/g, "").slice(0, 6);
}

export function formatMfaSecret(secret: string): string {
  return secret.replace(/\s+/g, "").replace(/(.{4})/g, "$1 ").trim();
}

export function isMfaRequiredError(error: unknown): boolean {
  return authErrorMessage(error, "").toLowerCase().includes("mfa obrigatório");
}

export function isStepUpRequiredError(error: unknown): boolean {
  return authErrorMessage(error, "").toLowerCase().includes("step-up mfa");
}

export const mfaService = {
  async setupMfa(currentPassword: string): Promise<MfaSetupPayload> {
    const response = await api.post<{ success: boolean; data: MfaSetupPayload }>("/auth/mfa/setup", {
      currentPassword,
    });
    return response.data.data;
  },

  async confirmMfa(code: string): Promise<MfaConfirmPayload> {
    const response = await api.post<{ success: boolean; data: MfaConfirmPayload }>("/auth/mfa/confirm", {
      code: normalizeTotpCode(code),
    });
    return response.data.data;
  },

  async stepUp(currentPassword: string, code: string): Promise<StepUpPayload> {
    const response = await api.post<{ success: boolean; data: StepUpPayload }>("/auth/step-up", {
      currentPassword,
      code: normalizeTotpCode(code),
    });
    return response.data.data;
  },
};
