// منطق P2 النقي: توقيع الوكيل وحماية الإعادة والقياس وبصمات CDN والـmanifest

import { createHash, createPublicKey, verify as cryptoVerify } from "node:crypto";

// تسلسل JSON حتمي بمفاتيح مرتبة، أساس كل توقيع وبصمة
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

// بصمة محتوى SHA-256 هي عنوان الأصل CID
export function cidOf(data: Buffer | Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

export interface SignedEnvelope {
  action: string;
  timestamp: number;
  nonce: string;
  payload: Record<string, unknown>;
  signature: string;
}

// نافذة قبول التوقيت لمنع إعادة تشغيل رسائل قديمة
export const REPLAY_WINDOW_MS = 5 * 60 * 1000;

export function isFreshTimestamp(timestamp: unknown, now: number = Date.now()): boolean {
  return (
    typeof timestamp === "number" &&
    Number.isFinite(timestamp) &&
    Math.abs(now - timestamp) <= REPLAY_WINDOW_MS
  );
}

// التحقق من توقيع Ed25519 لوكيل على رسالته القانونية
export function verifyAgentSignature(
  publicKeyPem: string,
  envelope: SignedEnvelope,
): boolean {
  try {
    const key = createPublicKey(publicKeyPem);
    if (key.asymmetricKeyType !== "ed25519") return false;
    const message = Buffer.from(
      canonicalJson({
        action: envelope.action,
        timestamp: envelope.timestamp,
        nonce: envelope.nonce,
        payload: envelope.payload,
      }),
      "utf8",
    );
    return cryptoVerify(null, message, key, Buffer.from(envelope.signature, "base64"));
  } catch {
    return false;
  }
}

// درجة قياس أداء من قيم مقاسة فعلًا؛ الغائب لا يساهم بصدق
export interface BenchmarkValues {
  cpuMs: number | null;
  ramTotalMb: number | null;
  diskMbps: number | null;
  downMbps: number | null;
  upMbps: number | null;
  latencyMs: number | null;
}

export function benchmarkScore(values: BenchmarkValues): number {
  let score = 0;
  if (values.cpuMs && values.cpuMs > 0) score += Math.min(40, 4000 / values.cpuMs);
  if (values.ramTotalMb) score += Math.min(15, values.ramTotalMb / 1024);
  if (values.diskMbps) score += Math.min(15, values.diskMbps / 20);
  if (values.downMbps) score += Math.min(10, values.downMbps / 10);
  if (values.upMbps) score += Math.min(10, values.upMbps / 10);
  if (values.latencyMs !== null && values.latencyMs >= 0) {
    score += Math.max(0, 10 - values.latencyMs / 20);
  }
  return Math.round(score * 100) / 100;
}

// اسم موقع صالح كجزء رابط
export function isValidSlug(slug: unknown): slug is string {
  return typeof slug === "string" && /^[a-z0-9][a-z0-9-]{2,39}$/.test(slug);
}

// مسار أصل آمن داخل موقع: لا خروج عن الجذر ولا مسارات مطلقة
export function isValidAssetPath(path: unknown): path is string {
  return (
    typeof path === "string" &&
    path.length > 0 &&
    path.length <= 200 &&
    !path.startsWith("/") &&
    !path.includes("..") &&
    !path.includes("\\") &&
    /^[A-Za-z0-9._\-/]+$/.test(path)
  );
}

export interface ManifestEntry {
  path: string;
  cid: string;
  size: number;
  contentType: string;
}

// التحقق البنيوي من manifest قبل قبولها أو التحقق من توقيعها
export function validateManifest(manifest: unknown): ManifestEntry[] | null {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) return null;
  const files = (manifest as Record<string, unknown>).files;
  if (!Array.isArray(files) || files.length === 0 || files.length > 50) return null;
  const seen = new Set<string>();
  const entries: ManifestEntry[] = [];
  for (const file of files) {
    if (!file || typeof file !== "object") return null;
    const entry = file as Record<string, unknown>;
    if (
      !isValidAssetPath(entry.path) ||
      typeof entry.cid !== "string" ||
      !/^[a-f0-9]{64}$/.test(entry.cid) ||
      typeof entry.size !== "number" ||
      entry.size < 0 ||
      typeof entry.contentType !== "string" ||
      seen.has(entry.path)
    ) {
      return null;
    }
    seen.add(entry.path);
    entries.push({
      path: entry.path,
      cid: entry.cid,
      size: entry.size,
      contentType: entry.contentType.slice(0, 100),
    });
  }
  return entries;
}
