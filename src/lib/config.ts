// إعدادات الخادم والعميل للمرحلة الأولى، وتُقرأ الأسرار من البيئة فقط

export const PHASE1_PURPOSE = "linko_phase1_test_payment";

// تحويل قيمة منطقية من متغيرات البيئة مع قيمة افتراضية آمنة
export function parseBooleanEnv(
  value: string | undefined,
  fallback: boolean,
): boolean {
  if (value === undefined || value.trim() === "") return fallback;
  const normalized = value.trim().toLowerCase();
  if (["true", "1", "yes"].includes(normalized)) return true;
  if (["false", "0", "no"].includes(normalized)) return false;
  return fallback;
}

// تحليل مبلغ دفع المرحلة الأولى والتحقق من حدوده المعقولة
export function parsePhase1Amount(value: string | undefined): number | null {
  if (value === undefined || value.trim() === "") return 0.01;
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100) return null;
  // مبلغ Pi لا يتجاوز سبع خانات عشرية عمليًا في هذه المرحلة
  if (Math.abs(amount * 10_000_000 - Math.round(amount * 10_000_000)) > 1e-6) {
    return null;
  }
  return amount;
}

export interface ServerConfig {
  databaseUrl: string | null;
  piApiKey: string | null;
  piValidationKey: string | null;
  phase1Amount: number | null;
  sandbox: boolean;
}

// قراءة إعدادات الخادم دون كشف أي سر للعميل
export function getServerConfig(
  env: NodeJS.ProcessEnv = process.env,
): ServerConfig {
  return {
    databaseUrl: env.DATABASE_URL?.trim() || null,
    piApiKey: env.PI_API_KEY?.trim() || null,
    piValidationKey: env.PI_VALIDATION_KEY?.trim() || null,
    phase1Amount: parsePhase1Amount(env.PI_PHASE1_AMOUNT),
    sandbox: parseBooleanEnv(env.NEXT_PUBLIC_PI_SANDBOX, true),
  };
}

// أسماء الإعدادات الناقصة اللازمة لعمل المصادقة والدفع فعليًا
export function missingRequiredConfig(config: ServerConfig): string[] {
  const missing: string[] = [];
  if (!config.databaseUrl) missing.push("DATABASE_URL");
  if (!config.piApiKey) missing.push("PI_API_KEY");
  if (config.phase1Amount === null) missing.push("PI_PHASE1_AMOUNT");
  return missing;
}
