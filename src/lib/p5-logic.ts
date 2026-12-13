// منطق P5 النقي: تشفير العميل وترميز محو Reed-Solomon وتوظيف الشظايا وإثبات التخزين

import { createHash } from "node:crypto";

// معاملات ترميز المحو: 10 شظايا بيانات + 6 تكافؤ، يسترجع الكائن من أي 10
export const DATA_SHARDS = 10;
export const PARITY_SHARDS = 6;
export const TOTAL_SHARDS = DATA_SHARDS + PARITY_SHARDS;
export const MAX_OBJECT_BYTES = 2 * 1024 * 1024;
export const CHALLENGE_TTL_SECONDS = 120;
export const CHALLENGE_INTERVAL_SECONDS = 3600;
export const REPUTATION_PENALTY = 5;

export const BUCKET_RE = /^[a-z0-9][a-z0-9-]{2,62}$/;

// مفتاح كائن آمن: مسارات نسبية دون قفز للأعلى
export function isValidObjectKey(key: unknown): key is string {
  return (
    typeof key === "string" &&
    key.length >= 1 &&
    key.length <= 512 &&
    !key.startsWith("/") &&
    !key.includes("..") &&
    !/[\u0000-\u001f\u007f]/.test(key)
  );
}

// سعر التخزين لكل ميغابايت مشفرة من الإعداد مع افتراضي اختباري
export function parseStoragePrice(value: string | undefined): number {
  const price = value ? Number(value) : NaN;
  return Number.isFinite(price) && price > 0 && price <= 100 ? price : 0.01;
}

// رسم رفع كائن: بحسب الحجم المشفر وبحد أدنى صغير، بسبع خانات عشرية
export function storageChargePi(cipherBytes: number, pricePerMb: number): number {
  const mb = Math.max(0, cipherBytes) / (1024 * 1024);
  return Math.max(0.001, Math.round(mb * pricePerMb * 10_000_000) / 10_000_000);
}

// ---- تشفير AES-GCM من جانب العميل؛ المفتاح لا يغادر جهاز العميل أبدًا ----

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(text: string): Uint8Array {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(text.length / 4) * 4, "=");
  const binary = atob(padded);
  return Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
}

// توليد مفتاح AES-256 قابل للتصدير حتى يحفظه العميل بنفسه
export async function generateStorageKey(): Promise<{ key: CryptoKey; exported: string }> {
  const key = await globalThis.crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt", "decrypt"],
  );
  const raw = await globalThis.crypto.subtle.exportKey("raw", key);
  return { key, exported: bytesToBase64Url(new Uint8Array(raw)) };
}

export async function importStorageKey(exported: string): Promise<CryptoKey> {
  return globalThis.crypto.subtle.importKey(
    "raw",
    base64UrlToBytes(exported.trim()) as BufferSource,
    { name: "AES-GCM" },
    true,
    ["encrypt", "decrypt"],
  );
}

// تشفير بمتجه تهيئة عشوائي جديد لكل كائن؛ يعيد النص المشفر والمتجه فقط
export async function encryptObject(
  key: CryptoKey,
  plain: Uint8Array,
): Promise<{ cipher: Uint8Array; iv: Uint8Array }> {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const cipher = await globalThis.crypto.subtle.encrypt(
    { name: "AES-GCM", iv: iv as BufferSource },
    key,
    plain as BufferSource,
  );
  return { cipher: new Uint8Array(cipher), iv };
}

export async function decryptObject(
  key: CryptoKey,
  cipher: Uint8Array,
  iv: Uint8Array,
): Promise<Uint8Array> {
  const plain = await globalThis.crypto.subtle.decrypt(
    { name: "AES-GCM", iv: iv as BufferSource },
    key,
    cipher as BufferSource,
  );
  return new Uint8Array(plain);
}

// ---- Reed-Solomon على GF(256) بمصفوفة Vandermonde ----

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) GF_EXP[i] = GF_EXP[i - 255];
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function gfDiv(a: number, b: number): number {
  if (a === 0) return 0;
  if (b === 0) throw new Error("gf_divide_by_zero");
  return GF_EXP[(GF_LOG[a] - GF_LOG[b] + 255) % 255];
}

function gfPow(a: number, power: number): number {
  if (power === 0) return 1;
  if (a === 0) return 0;
  return GF_EXP[(GF_LOG[a] * power) % 255];
}

// معامل الشظية row للعمود col في مصفوفة الترميز
function coeff(row: number, col: number): number {
  return gfPow(row, col);
}

// تقطيع البيانات وترميزها إلى k+m شظية متساوية الحجم
export function encodeShards(
  data: Uint8Array,
  k: number = DATA_SHARDS,
  m: number = PARITY_SHARDS,
): Uint8Array[] {
  if (k < 1 || m < 0 || k + m > 255) throw new Error("invalid_shard_params");
  const shardSize = Math.max(1, Math.ceil(data.length / k));
  const padded = new Uint8Array(shardSize * k);
  padded.set(data);
  const shards: Uint8Array[] = [];
  for (let row = 0; row < k + m; row += 1) {
    const shard = new Uint8Array(shardSize);
    for (let col = 0; col < k; col += 1) {
      const c = coeff(row, col);
      if (c === 0) continue;
      const offset = col * shardSize;
      for (let i = 0; i < shardSize; i += 1) {
        shard[i] ^= c === 1 ? padded[offset + i] : gfMul(c, padded[offset + i]);
      }
    }
    shards.push(shard);
  }
  return shards;
}

// عكس مصفوفة مربعة على GF(256) بحذف غاوس-جوردان
function invertMatrix(matrix: number[][]): number[][] {
  const n = matrix.length;
  const aug = matrix.map((row, i) => [
    ...row,
    ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)),
  ]);
  for (let col = 0; col < n; col += 1) {
    let pivot = -1;
    for (let row = col; row < n; row += 1) {
      if (aug[row][col] !== 0) {
        pivot = row;
        break;
      }
    }
    if (pivot === -1) throw new Error("singular_matrix");
    [aug[col], aug[pivot]] = [aug[pivot], aug[col]];
    const pivotValue = aug[col][col];
    for (let j = 0; j < 2 * n; j += 1) aug[col][j] = gfDiv(aug[col][j], pivotValue);
    for (let row = 0; row < n; row += 1) {
      if (row === col || aug[row][col] === 0) continue;
      const factor = aug[row][col];
      for (let j = 0; j < 2 * n; j += 1) {
        aug[row][j] ^= gfMul(factor, aug[col][j]);
      }
    }
  }
  return aug.map((row) => row.slice(n));
}

// استرجاع البيانات من أي k شظية سليمة؛ يرمي إن نقص العدد
export function decodeShards(
  available: Map<number, Uint8Array>,
  originalLength: number,
  k: number = DATA_SHARDS,
): Uint8Array {
  const entries = [...available.entries()]
    .filter(([, shard]) => shard.length > 0)
    .sort(([a], [b]) => a - b)
    .slice(0, k);
  if (entries.length < k) throw new Error("insufficient_shards");
  const shardSize = entries[0][1].length;
  const matrix = entries.map(([row]) =>
    Array.from({ length: k }, (_, col) => coeff(row, col)),
  );
  const inverse = invertMatrix(matrix);
  const result = new Uint8Array(shardSize * k);
  for (let col = 0; col < k; col += 1) {
    for (let i = 0; i < k; i += 1) {
      const c = inverse[col][i];
      if (c === 0) continue;
      const shard = entries[i][1];
      const offset = col * shardSize;
      for (let j = 0; j < shardSize; j += 1) {
        result[offset + j] ^= c === 1 ? shard[j] : gfMul(c, shard[j]);
      }
    }
  }
  return result.slice(0, originalLength);
}

export function shardHash(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

// إثبات تخزين: بصمة nonce العشوائي مع مقطع من الشظية يختاره المنسق
export function challengeProof(nonceHex: string, slice: Uint8Array): string {
  return createHash("sha256")
    .update(Buffer.from(nonceHex, "hex"))
    .update(slice)
    .digest("hex");
}

// ---- توظيف الشظايا: مزود مختلف لكل شظية، وتفضيل منطقة ومالك مختلفين ----

export interface StorageCandidate {
  providerId: string;
  online: boolean;
  quarantined: boolean;
  runtimes: string[];
  reputation: number;
  region: string | null;
  ownerId: string | null;
  // درجة P3 المحسوبة خادميًا من السعة والسمعة والتشغيل والقياس
  score: number;
}

// اختيار مزودين للشظايا بدرجة P3 مع عقوبة تكرار المالك أو المنطقة
export function selectShardProviders(
  candidates: StorageCandidate[],
  count: number,
  excludeProviderIds: Set<string> = new Set(),
  alreadyUsed: Array<{ region: string | null; ownerId: string | null }> = [],
): string[] {
  const eligible = candidates.filter(
    (c) =>
      c.online &&
      !c.quarantined &&
      c.runtimes.includes("storage") &&
      c.reputation > 0 &&
      !excludeProviderIds.has(c.providerId),
  );
  const chosen: StorageCandidate[] = [];
  const pool = [...eligible];
  while (chosen.length < count && pool.length > 0) {
    let bestIndex = 0;
    let bestValue = Number.NEGATIVE_INFINITY;
    pool.forEach((candidate, index) => {
      const sameOwner =
        candidate.ownerId !== null &&
        [...alreadyUsed, ...chosen].some((u) => u.ownerId === candidate.ownerId);
      const sameRegion =
        candidate.region !== null &&
        [...alreadyUsed, ...chosen].some((u) => u.region === candidate.region);
      // لا شظيتين عند المالك نفسه إن أمكن، والمنطقة المختلفة مفضلة بقوة
      const value = candidate.score - (sameOwner ? 10 : 0) - (sameRegion ? 0.25 : 0);
      if (value > bestValue) {
        bestValue = value;
        bestIndex = index;
      }
    });
    chosen.push(pool.splice(bestIndex, 1)[0]);
  }
  return chosen.map((c) => c.providerId);
}
