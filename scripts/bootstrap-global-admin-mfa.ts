import { Role } from "@prisma/client";
import { basePrisma } from "../src/config/prisma";
import { writeAdminAuditEvent } from "../src/audit/adminAudit";
import {
  decryptMfaSecret,
  encryptMfaSecret,
  generateMfaSecret,
  mfaOtpAuthUrl,
  verifyTotpCode,
} from "../src/security/mfa";

const LOCAL_MFA_FALLBACK_KEY = "local-mfa-encryption-key-for-non-production-only";
const MIN_MFA_KEY_BYTES = 32;

function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

function optionalArg(name: string): string | null {
  const index = process.argv.indexOf(`--${name}`);
  if (index < 0) return null;
  const value = process.argv[index + 1]?.trim();
  if (!value || value.startsWith("--")) {
    throw new Error(`Valor ausente para --${name}`);
  }
  return value;
}

function formatGroupedSecret(secret: string): string {
  return secret.replace(/(.{4})/g, "$1 ").trim();
}

function assertStrongMfaKey(): void {
  const key = process.env.MFA_ENCRYPTION_KEY?.trim() || "";
  if (!key || key === LOCAL_MFA_FALLBACK_KEY || Buffer.byteLength(key, "utf8") < MIN_MFA_KEY_BYTES) {
    throw new Error(
      "MFA_ENCRYPTION_KEY deve estar configurada com valor forte (>= 32 bytes) no .env antes de iniciar o bootstrap.",
    );
  }
}

async function resolveTargetGlobalAdmin(emailArg: string | null) {
  if (emailArg) {
    const email = emailArg.toLowerCase();
    const user = await basePrisma.user.findUnique({
      where: { email },
      select: {
        id: true,
        email: true,
        role: true,
        isActive: true,
        deletedAt: true,
        mfaSecretEncrypted: true,
        mfaEnabledAt: true,
      },
    });
    if (!user || !user.isActive || user.deletedAt || user.role !== Role.GLOBAL_ADMIN) {
      throw new Error(`Nenhum GLOBAL_ADMIN ativo encontrado para o e-mail ${email}.`);
    }
    return user;
  }

  const admins = await basePrisma.user.findMany({
    where: { role: Role.GLOBAL_ADMIN, isActive: true, deletedAt: null },
    select: {
      id: true,
      email: true,
      role: true,
      isActive: true,
      deletedAt: true,
      mfaSecretEncrypted: true,
      mfaEnabledAt: true,
    },
  });

  if (admins.length === 0) {
    throw new Error("Nenhum GLOBAL_ADMIN ativo encontrado no banco.");
  }
  if (admins.length > 1) {
    throw new Error("Mais de um GLOBAL_ADMIN ativo encontrado; informe --email <email> explicitamente.");
  }
  return admins[0];
}

async function runGenerate(emailArg: string | null, force: boolean): Promise<void> {
  const user = await resolveTargetGlobalAdmin(emailArg);
  if (user.mfaEnabledAt && !force) {
    throw new Error(
      `MFA já está habilitado para ${user.email}. Passe --force apenas se desejar rotacionar o segredo.`,
    );
  }

  const secret = generateMfaSecret();
  const otpAuthUrl = mfaOtpAuthUrl(user.email, secret);
  const encrypted = encryptMfaSecret(secret);

  await basePrisma.user.update({
    where: { id: user.id },
    data: {
      mfaSecretEncrypted: encrypted,
      mfaEnabledAt: null,
    },
  });

  console.log(`Conta GLOBAL_ADMIN: ${user.email}`);
  console.log(`Chave Base32: ${secret}`);
  console.log(`Chave agrupada: ${formatGroupedSecret(secret)}`);
  console.log(`URI otpauth://: ${otpAuthUrl}`);
  console.log("");
  console.log("Após adicionar no aplicativo autenticador, confirme com:");
  console.log(`npx ts-node scripts/bootstrap-global-admin-mfa.ts --confirm --code <6-DIGITOS>`);
}

async function runConfirm(emailArg: string | null, codeArg: string | null): Promise<void> {
  if (!codeArg || !/^\d{6}$/.test(codeArg)) {
    throw new Error("Informe um código TOTP válido de 6 dígitos via --code <6-DIGITOS>.");
  }

  const user = await resolveTargetGlobalAdmin(emailArg);
  if (!user.mfaSecretEncrypted) {
    throw new Error("Nenhum segredo MFA pendente encontrado. Execute --generate primeiro.");
  }

  const secret = decryptMfaSecret(user.mfaSecretEncrypted);
  if (!verifyTotpCode(secret, codeArg)) {
    throw new Error("Código TOTP inválido. Verifique o horário do dispositivo e tente novamente.");
  }

  const confirmedAt = new Date();
  await basePrisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: user.id },
      data: { mfaEnabledAt: confirmedAt },
    });

    await writeAdminAuditEvent(tx, {
      actorId: user.id,
      actorRole: Role.GLOBAL_ADMIN,
      action: "global_admin_mfa_bootstrapped",
      resource: "users",
      resourceId: user.id,
      payload: { method: "cli_totp_bootstrap" },
    });
  });

  console.log(`MFA habilitado e auditado com sucesso para ${user.email} em ${confirmedAt.toISOString()}.`);
}

async function main(): Promise<void> {
  assertStrongMfaKey();

  const isGenerate = hasFlag("generate");
  const isConfirm = hasFlag("confirm");
  if (isGenerate === isConfirm) {
    throw new Error("Informe exatamente uma operação: --generate ou --confirm --code <6-DIGITOS>.");
  }

  const emailArg = optionalArg("email");
  if (isGenerate) {
    await runGenerate(emailArg, hasFlag("force"));
  } else {
    await runConfirm(emailArg, optionalArg("code"));
  }
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : "Falha no bootstrap de MFA.");
    process.exitCode = 1;
  })
  .finally(async () => {
    await basePrisma.$disconnect();
  });
