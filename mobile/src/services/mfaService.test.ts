jest.mock("./api", () => ({
  api: {
    post: jest.fn(),
  },
}));

import { AxiosError, AxiosHeaders, type InternalAxiosRequestConfig } from "axios";
import { api } from "./api";
import {
  formatMfaSecret,
  isMfaRequiredError,
  isStepUpRequiredError,
  mfaService,
  normalizeTotpCode,
} from "./mfaService";

describe("mfaService", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("normalizes TOTP code and formats Base32 secret in blocks of 4", () => {
    expect(normalizeTotpCode("12a3-4567")).toBe("123456");
    expect(formatMfaSecret("ABCDEFGHIJKLMNOP")).toBe("ABCD EFGH IJKL MNOP");
  });

  it("detects MFA required and step-up required errors", () => {
    const config: InternalAxiosRequestConfig = { headers: new AxiosHeaders(), url: "/auth/login" };
    const mfaAxiosError = new AxiosError("Unauthorized", "ERR_BAD_REQUEST", config, {}, {
      config,
      data: { error: "MFA obrigatório para administrador global" },
      headers: {},
      status: 401,
      statusText: "Unauthorized",
    });

    expect(isMfaRequiredError(mfaAxiosError)).toBe(true);
    expect(isMfaRequiredError(new Error("Credenciais inválidas"))).toBe(false);
    expect(isStepUpRequiredError(new Error("Step-up MFA recente é obrigatório para esta ação"))).toBe(true);
    expect(isStepUpRequiredError(new Error("Erro genérico"))).toBe(false);
  });

  it("calls setup, confirm, and step-up endpoints with expected payloads", async () => {
    jest.mocked(api.post)
      .mockResolvedValueOnce({ data: { data: { secret: "SECRET32", otpAuthUrl: "otpauth://totp/Lauda" } } })
      .mockResolvedValueOnce({ data: { data: { enabled: true, verifiedAt: "2026-12-15T10:00:00.000Z", stepUpExpiresAt: "2026-12-15T10:10:00.000Z" } } })
      .mockResolvedValueOnce({ data: { data: { verifiedAt: "2026-12-15T10:00:00.000Z", expiresAt: "2026-12-15T10:10:00.000Z" } } });

    const setup = await mfaService.setupMfa("senha123");
    expect(setup.secret).toBe("SECRET32");
    expect(api.post).toHaveBeenNthCalledWith(1, "/auth/mfa/setup", { currentPassword: "senha123" });

    const confirmed = await mfaService.confirmMfa("12-3456");
    expect(confirmed.enabled).toBe(true);
    expect(api.post).toHaveBeenNthCalledWith(2, "/auth/mfa/confirm", { code: "123456" });

    const stepUp = await mfaService.stepUp("senha123", "654321");
    expect(stepUp.expiresAt).toBe("2026-12-15T10:10:00.000Z");
    expect(api.post).toHaveBeenNthCalledWith(3, "/auth/step-up", {
      currentPassword: "senha123",
      code: "654321",
    });
  });
});
