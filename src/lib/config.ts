// إعدادات الخادم والعميل للمرحلة الأولى، وتُقرأ الأسرار من البيئة فقط

export const PHASE1_PURPOSE = "linko_phase1_test_payment";
export const JOB_PURPOSE = "linko_job_payment";
export const RENTAL_PURPOSE = "linko_rental_payment";
// غرض شحن الرصيد المدفوع مسبقًا الموحد في المرحلة P1
export const TOPUP_PURPOSE = "linko_balance_topup";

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
  // سعر مهمة الحوسبة الواحدة بـ Pi من البيئة مع افتراضي اختباري
  jobPrice: number;
  // الحد الأدنى لتجميع مستحقات العامل قبل دفع A2U
  payoutMin: number;
  // بذرة محفظة التطبيق السرية لدفع A2U، من البيئة فقط ولا تُكشف أبدًا
  appWalletSeed: string | null;
  // حدود شحن الرصيد الموحد التي يفرضها الخادم على مبلغ يختاره المستخدم
  topupMin: number;
  topupMax: number;
  // سر نداء cron للتسوية الدورية، خادمي فقط
  cronSecret: string | null;
  // حد توقف SLA بالثواني قبل الاسترداد الأوتوماتيكي الإضافي
  slaDowntimeThresholdSeconds: number;
  // ساعات فترة اختبار المزود الجديد قبل إمكان التخرج
  probationMinHours: number;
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
    jobPrice: env.PI_JOB_PRICE ? (parsePhase1Amount(env.PI_JOB_PRICE) ?? 0.1) : 0.1,
    payoutMin: env.PI_PAYOUT_MIN ? (parsePhase1Amount(env.PI_PAYOUT_MIN) ?? 0.01) : 0.01,
    appWalletSeed: env.PI_APP_WALLET_SEED?.trim() || null,
    topupMin: env.PI_TOPUP_MIN ? (parsePhase1Amount(env.PI_TOPUP_MIN) ?? 0.01) : 0.01,
    topupMax: env.PI_TOPUP_MAX ? (parsePhase1Amount(env.PI_TOPUP_MAX) ?? 100) : 100,
    cronSecret: env.CRON_SECRET?.trim() || null,
    slaDowntimeThresholdSeconds: Math.max(
      60,
      Number(env.LINKO_SLA_DOWNTIME_THRESHOLD_SECONDS ?? 900) || 900,
    ),
    probationMinHours: Math.max(
      1,
      Number(env.LINKO_PROBATION_MIN_HOURS ?? 24) || 24,
    ),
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
