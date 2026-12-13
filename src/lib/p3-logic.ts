// منطق P3 النقي: خطط الخوادم وتسجيل العقد والتحقق من المصدر والفوترة

export interface ServerPlan {
  id: string;
  cpuCores: number;
  ramMb: number;
  diskGb: number;
  pricePerHourPi: number;
}

// خطط افتراضية تُزرع في جدول الإعداد server_plans وتُقرأ منه خادميًا
export const DEFAULT_PLANS: ServerPlan[] = [
  { id: "nano", cpuCores: 0.5, ramMb: 512, diskGb: 5, pricePerHourPi: 0.05 },
  { id: "small", cpuCores: 1, ramMb: 1024, diskGb: 10, pricePerHourPi: 0.1 },
  { id: "medium", cpuCores: 2, ramMb: 2048, diskGb: 20, pricePerHourPi: 0.2 },
  { id: "large", cpuCores: 4, ramMb: 4096, diskGb: 40, pricePerHourPi: 0.4 },
];

// أوزان التسجيل من الإعداد؛ مجموعها 1
export interface ScoringWeights {
  capacityFit: number;
  reputation: number;
  uptime30d: number;
  latency: number;
  priceInverse: number;
  benchmarkStability: number;
}

export const DEFAULT_WEIGHTS: ScoringWeights = {
  capacityFit: 0.25,
  reputation: 0.2,
  uptime30d: 0.2,
  latency: 0.15,
  priceInverse: 0.1,
  benchmarkStability: 0.1,
};

export function parseWeights(env: NodeJS.ProcessEnv = process.env): ScoringWeights {
  const raw = env.LINKO_SCORING_WEIGHTS;
  if (!raw) return DEFAULT_WEIGHTS;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const weights = { ...DEFAULT_WEIGHTS };
    for (const key of Object.keys(weights) as Array<keyof ScoringWeights>) {
      const value = parsed[key];
      if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
        weights[key] = value;
      }
    }
    const sum = Object.values(weights).reduce((a, b) => a + b, 0);
    if (sum <= 0) return DEFAULT_WEIGHTS;
    for (const key of Object.keys(weights) as Array<keyof ScoringWeights>) {
      weights[key] = weights[key] / sum;
    }
    return weights;
  } catch {
    return DEFAULT_WEIGHTS;
  }
}

export interface NodeCandidate {
  providerId: string;
  online: boolean;
  quarantined: boolean;
  runtimes: string[];
  probation: boolean;
  cpuCores: number | null;
  ramFreeMb: number | null;
  ramTotalMb: number | null;
  reputation: number;
  // نسبة نجاح فحوص آخر 30 يومًا من probes؛ null إن لا فحوص بعد
  uptime30d: number | null;
  latencyMs: number | null;
  // سعر العقدة بالساعة إن أعلنته؛ وإلا سعر الخطة
  pricePerHourPi: number | null;
  // درجات قياس حديثة لحساب الاستقرار
  benchmarkScores: number[];
  runningServers: number;
}

export interface ScoreBreakdown {
  capacityFit: number;
  reputation: number;
  uptime30d: number;
  latency: number;
  priceInverse: number;
  benchmarkStability: number;
  total: number;
}

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

// فلاتر صلبة قبل أي تسجيل؛ يعيد سبب الرفض أو null إن اجتاز
export function hardFilterReason(
  node: NodeCandidate,
  plan: ServerPlan,
  runtime = "containers",
): string | null {
  if (!node.online) return "offline";
  if (node.quarantined) return "quarantined";
  if (!node.runtimes.includes(runtime)) return "runtime_unsupported";
  // فترة الاختبار: أصغر خطة فقط وخادم واحد كحد أقصى
  if (node.probation && (plan.id !== DEFAULT_PLANS[0].id || node.runningServers >= 1)) {
    return "probation_limit";
  }
  if (node.cpuCores === null || node.cpuCores < plan.cpuCores) return "insufficient_cpu";
  const freeRam = node.ramFreeMb ?? node.ramTotalMb;
  if (freeRam === null || freeRam < plan.ramMb) return "insufficient_ram";
  return null;
}

// استقرار القياس: 1 عند ثبات الدرجات وينخفض مع تشتتها؛ قياس واحد = 0.5 بصدق
export function benchmarkStability(scores: number[]): number {
  if (scores.length === 0) return 0;
  if (scores.length === 1) return 0.5;
  const mean = scores.reduce((a, b) => a + b, 0) / scores.length;
  if (mean <= 0) return 0;
  const variance =
    scores.reduce((sum, s) => sum + (s - mean) ** 2, 0) / scores.length;
  const cv = Math.sqrt(variance) / mean;
  return clamp01(1 / (1 + cv));
}

// درجة عقدة بانهيار كامل يُحفظ في سجل التوظيف
export function scoreNode(
  node: NodeCandidate,
  plan: ServerPlan,
  weights: ScoringWeights = DEFAULT_WEIGHTS,
  referencePricePi: number = plan.pricePerHourPi,
): ScoreBreakdown {
  const freeRam = node.ramFreeMb ?? node.ramTotalMb ?? 0;
  const capacityFit = clamp01(
    0.5 * Math.min(1, (node.cpuCores ?? 0) / (plan.cpuCores * 2)) +
      0.5 * Math.min(1, freeRam / (plan.ramMb * 2)),
  );
  const reputation = clamp01(node.reputation / 100);
  const uptime30d = node.uptime30d === null ? 0.5 : clamp01(node.uptime30d);
  const latency =
    node.latencyMs === null ? 0.5 : clamp01(1 - node.latencyMs / 500);
  const price = node.pricePerHourPi ?? plan.pricePerHourPi;
  const priceInverse = price > 0 ? clamp01(referencePricePi / price) : 0;
  const stability = benchmarkStability(node.benchmarkScores);
  const total =
    weights.capacityFit * capacityFit +
    weights.reputation * reputation +
    weights.uptime30d * uptime30d +
    weights.latency * latency +
    weights.priceInverse * priceInverse +
    weights.benchmarkStability * stability;
  const round = (v: number) => Math.round(v * 10000) / 10000;
  return {
    capacityFit: round(capacityFit),
    reputation: round(reputation),
    uptime30d: round(uptime30d),
    latency: round(latency),
    priceInverse: round(priceInverse),
    benchmarkStability: round(stability),
    total: round(total),
  };
}

// اختيار أفضل عقدة بعد الفلاتر الصلبة؛ يعيد كل التقييمات للسجل
export function chooseNode(
  candidates: NodeCandidate[],
  plan: ServerPlan,
  weights: ScoringWeights = DEFAULT_WEIGHTS,
): {
  chosen: NodeCandidate | null;
  evaluations: Array<{
    providerId: string;
    rejected: string | null;
    breakdown: ScoreBreakdown | null;
  }>;
} {
  const prices = candidates
    .map((c) => c.pricePerHourPi ?? plan.pricePerHourPi)
    .filter((p) => p > 0);
  const reference = prices.length ? Math.min(...prices) : plan.pricePerHourPi;
  const evaluations = candidates.map((node) => {
    const rejected = hardFilterReason(node, plan);
    return {
      providerId: node.providerId,
      rejected,
      breakdown: rejected ? null : scoreNode(node, plan, weights, reference),
    };
  });
  let chosen: NodeCandidate | null = null;
  let best = -1;
  candidates.forEach((node, index) => {
    const breakdown = evaluations[index].breakdown;
    if (breakdown && breakdown.total > best) {
      best = breakdown.total;
      chosen = node;
    }
  });
  return { chosen, evaluations };
}

export type ServerSourceType = "image" | "dockerfile" | "git";

// تحقق مصدر الخادم: صورة أو مستودع Git برابط https أو نص Dockerfile محدود
export function validateServerSource(
  sourceType: unknown,
  sourceRef: unknown,
): { sourceType: ServerSourceType; sourceRef: string } | null {
  if (typeof sourceRef !== "string" || !sourceRef.trim()) return null;
  const ref = sourceRef.trim();
  if (sourceType === "image") {
    // مرجع صورة Docker آمن دون مسافات أو رموز صدفة
    if (!/^[a-z0-9][a-z0-9._\-/:@]{0,200}$/i.test(ref) || ref.includes("..")) return null;
    return { sourceType, sourceRef: ref };
  }
  if (sourceType === "git") {
    if (!/^https:\/\/[A-Za-z0-9._\-/]+(\.git)?$/.test(ref) || ref.length > 300) return null;
    return { sourceType, sourceRef: ref };
  }
  if (sourceType === "dockerfile") {
    if (ref.length > 8000 || !/^\s*(FROM|#)/im.test(ref)) return null;
    // لا نسخ من مضيف الوكيل ولا صلاحيات في Dockerfile العميل
    if (/^\s*(COPY|ADD)\s+(\/|\.\.)/im.test(ref)) return null;
    return { sourceType, sourceRef: ref };
  }
  return null;
}

// متغيرات بيئة الخادم: مفاتيح صالحة وقيم محدودة، تُحقن وقت التشغيل فقط
export function sanitizeEnvVars(
  input: unknown,
): Record<string, string> | null {
  if (input === undefined || input === null) return {};
  if (typeof input !== "object" || Array.isArray(input)) return null;
  const entries = Object.entries(input as Record<string, unknown>);
  if (entries.length > 30) return null;
  const result: Record<string, string> = {};
  for (const [key, value] of entries) {
    if (!/^[A-Z_][A-Z0-9_]{0,63}$/.test(key)) return null;
    if (typeof value !== "string" || value.length > 500) return null;
    result[key] = value;
  }
  return result;
}

export function isValidServerName(name: unknown): name is string {
  return typeof name === "string" && /^[a-z0-9][a-z0-9-]{2,39}$/.test(name);
}

// تكلفة فترة قياس بالثواني من سعر الساعة، بسبع خانات عشرية كحد Pi
export function meteringChargePi(pricePerHourPi: number, periodSeconds: number): number {
  const seconds = Math.min(3600, Math.max(0, Math.floor(periodSeconds)));
  return Math.round(((pricePerHourPi * seconds) / 3600) * 10_000_000) / 10_000_000;
}

// تعويض توقف: رد تكلفة دقائق التوقف كاملة للعميل
export function downtimeCreditPi(pricePerHourPi: number, downtimeSeconds: number): number {
  return meteringChargePi(pricePerHourPi, Math.min(3600, downtimeSeconds));
}

// فترة سماح بعد نفاد الرصيد قبل الإيقاف الأوتوماتيكي
export const GRACE_SECONDS = 3600;
// نبض مزود أقدم من هذا يعني عقدة ميتة وإعادة جدولة
export const FAILOVER_SECONDS = 90;
