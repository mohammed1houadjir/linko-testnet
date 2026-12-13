// منطق P4 النقي: توجيه دوال الحافة وتصويت الوضع الموثق والفوترة وقائمة السماح

export const FUNCTION_NAME_RE = /^[a-z0-9][a-z0-9-]{2,39}$/;
export const MAX_SOURCE_BYTES = 262_144;
export const MAX_INPUT_BYTES = 65_536;
export const MAX_OUTPUT_BYTES = 65_536;
export const ATTEMPT_LEASE_SECONDS = 30;
export const SPOT_CHECK_RATE = 0.1;

export interface FunctionCandidate {
  providerId: string;
  online: boolean;
  quarantined: boolean;
  runtimes: string[];
  latencyMs: number | null;
  reputation: number;
}

// أقرب عقدة سليمة: فلاتر صلبة ثم أقل زمن استجابة مقاس ثم أعلى سمعة
export function rankFunctionNodes(candidates: FunctionCandidate[]): FunctionCandidate[] {
  return candidates
    .filter(
      (c) =>
        c.online &&
        !c.quarantined &&
        c.runtimes.includes("wasm-functions") &&
        c.reputation > 0,
    )
    .sort((a, b) => {
      const la = a.latencyMs ?? Number.POSITIVE_INFINITY;
      const lb = b.latencyMs ?? Number.POSITIVE_INFINITY;
      if (la !== lb) return la - lb;
      return b.reputation - a.reputation;
    });
}

// عدد المحاولات الأولية بحسب الوضع؛ fast فحص عشوائي إضافي عند تحقق القرعة
export function initialAttempts(mode: string, spotRoll: number): number {
  if (mode === "verified") return 2;
  return spotRoll < SPOT_CHECK_RATE ? 2 : 1;
}

export interface AttemptVote {
  providerId: string;
  outputHash: string | null;
  spotCheck: boolean;
}

// تصويت الأغلبية على بصمات المخرجات؛ التعادل أو النقص يعني انتظار محاولة حاسمة
export function decideVotes(
  mode: string,
  votes: AttemptVote[],
): { decided: boolean; winningHash: string | null; losers: string[]; needTiebreak: boolean } {
  const submitted = votes.filter((v) => v.outputHash);
  if (mode === "fast") {
    const primary = submitted.find((v) => !v.spotCheck) ?? submitted[0];
    if (!primary) return { decided: false, winningHash: null, losers: [], needTiebreak: false };
    const losers = submitted
      .filter((v) => v.outputHash !== primary.outputHash)
      .map((v) => v.providerId);
    return { decided: true, winningHash: primary.outputHash, losers, needTiebreak: false };
  }
  const counts = new Map<string, number>();
  for (const vote of submitted) counts.set(vote.outputHash!, (counts.get(vote.outputHash!) ?? 0) + 1);
  for (const [hash, count] of counts) {
    if (count >= 2) {
      return {
        decided: true,
        winningHash: hash,
        losers: submitted.filter((v) => v.outputHash !== hash).map((v) => v.providerId),
        needTiebreak: false,
      };
    }
  }
  return {
    decided: false,
    winningHash: null,
    losers: [],
    needTiebreak: submitted.length >= 2,
  };
}

// قائمة سماح fetch: أسماء مضيفين فقط، مطابقة تامة أو نطاق فرعي صريح بنجمة
export function sanitizeAllowlist(value: unknown): string[] | null {
  if (value === undefined || value === null || value === "") return [];
  const items = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(",")
      : null;
  if (!items || items.length > 20) return null;
  const hosts: string[] = [];
  for (const item of items) {
    if (typeof item !== "string") return null;
    const host = item.trim().toLowerCase();
    if (!host) continue;
    if (!/^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) return null;
    if (!hosts.includes(host)) hosts.push(host);
  }
  return hosts;
}

export function isFetchAllowed(url: string, allowlist: string[]): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  return allowlist.some((entry) =>
    entry.startsWith("*.") ? host.endsWith(entry.slice(1)) && host !== entry.slice(2) : host === entry,
  );
}

// حدود تنفيذ صارمة تُقص إلى نطاق آمن
export function sanitizeLimits(cpuMs: unknown, memoryMb: unknown): { cpuMs: number; memoryMb: number } {
  const cpu = typeof cpuMs === "number" && Number.isFinite(cpuMs) ? Math.floor(cpuMs) : 1000;
  const mem = typeof memoryMb === "number" && Number.isFinite(memoryMb) ? Math.floor(memoryMb) : 64;
  return {
    cpuMs: Math.min(5000, Math.max(50, cpu)),
    memoryMb: Math.min(256, Math.max(8, mem)),
  };
}

// سعر الاستدعاء من الإعداد؛ الموثق يضاعف بعدد التنفيذات
export function invocationChargePi(basePrice: number, mode: string): number {
  const multiplier = mode === "verified" ? 2 : 1;
  return Math.round(basePrice * multiplier * 10_000_000) / 10_000_000;
}

export function parseFunctionPrice(value: string | undefined): number {
  const price = value ? Number(value) : NaN;
  return Number.isFinite(price) && price > 0 && price <= 10 ? price : 0.001;
}

// تحقق وحدة WASM: البصمة السحرية والإصدار فقط؛ التنفيذ الآمن عند الوكيل
export function isWasmModule(bytes: Buffer): boolean {
  return (
    bytes.length >= 8 &&
    bytes[0] === 0x00 &&
    bytes[1] === 0x61 &&
    bytes[2] === 0x73 &&
    bytes[3] === 0x6d
  );
}
