// منطق حتمي نقي لمهام الحوسبة المسموحة فقط، دون تنفيذ أي كود عشوائي

export const TASK_TYPES = ["word_count", "sha256_lines", "image_resize"] as const;
export type TaskType = (typeof TASK_TYPES)[number];

export const MAX_TEXT_CHARS = 100_000;
export const MAX_IMAGE_DATA_URL_CHARS = 2_000_000;
export const CHUNK_CHARS = 2_000;
export const WORKER_SHARE = 0.8;

// الشبكة تحدد توفر العقد تلقائيًا: نبض كل 10 ثوانٍ، وتُعد العقدة ميتة بعد 30 ثانية صمت
export const NODE_HEARTBEAT_SECONDS = 10;
export const NODE_TTL_SECONDS = 30;

// عقدة متاحة فقط إذا وصل نبضها داخل مهلة TTL
export function isNodeAvailable(
  lastSeenAt: Date | string | null | undefined,
  now: Date = new Date(),
  ttlSeconds: number = NODE_TTL_SECONDS,
): boolean {
  if (!lastSeenAt) return false;
  const seen = new Date(lastSeenAt).getTime();
  if (!Number.isFinite(seen)) return false;
  return now.getTime() - seen <= ttlSeconds * 1000;
}

export interface MicroPayload {
  kind: TaskType;
  text?: string;
  imageDataUrl?: string;
  targetWidth?: number;
}

export type JobValidation =
  | { ok: true; micros: MicroPayload[]; meta: Record<string, unknown> }
  | { ok: false; reason: string };

// تقسيم النص إلى قطع لا تتجاوز حد الأحرف مع الحفاظ على حدود الأسطر قدر الإمكان
export function splitText(text: string, maxChars: number = CHUNK_CHARS): string[] {
  const chunks: string[] = [];
  let current = "";
  for (const line of text.split("\n")) {
    const piece = current === "" ? line : `${current}\n${line}`;
    if (piece.length <= maxChars) {
      current = piece;
      continue;
    }
    if (current !== "") chunks.push(current);
    if (line.length <= maxChars) {
      current = line;
    } else {
      for (let i = 0; i < line.length; i += maxChars) {
        chunks.push(line.slice(i, i + maxChars));
      }
      current = "";
    }
  }
  if (current !== "") chunks.push(current);
  return chunks.length > 0 ? chunks : [""];
}

// عد الكلمات حتميًا بفصل المسافات البيضاء
export function countWords(text: string): number {
  const trimmed = text.trim();
  if (trimmed === "") return 0;
  return trimmed.split(/\s+/u).length;
}

// التحقق من مدخلات مهمة وبناء قطعها المصغرة على الخادم فقط
export function validateAndChunkJob(
  taskType: unknown,
  input: unknown,
): JobValidation {
  if (typeof taskType !== "string" || !TASK_TYPES.includes(taskType as TaskType)) {
    return { ok: false, reason: "invalid_task_type" };
  }
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, reason: "invalid_input" };
  }
  const record = input as Record<string, unknown>;
  const kind = taskType as TaskType;

  if (kind === "word_count" || kind === "sha256_lines") {
    const text = record.text;
    if (typeof text !== "string" || text.trim() === "") {
      return { ok: false, reason: "empty_text" };
    }
    if (text.length > MAX_TEXT_CHARS) return { ok: false, reason: "text_too_large" };
    const chunks = splitText(text);
    return {
      ok: true,
      micros: chunks.map((chunk) => ({ kind, text: chunk })),
      meta: { chars: text.length, chunks: chunks.length },
    };
  }

  // صورة: data URL بأنواع صور آمنة فقط وحجم محدود وعرض مستهدف محدود
  const imageDataUrl = record.imageDataUrl;
  const targetWidth = record.targetWidth;
  if (
    typeof imageDataUrl !== "string" ||
    !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(imageDataUrl)
  ) {
    return { ok: false, reason: "invalid_image" };
  }
  if (imageDataUrl.length > MAX_IMAGE_DATA_URL_CHARS) {
    return { ok: false, reason: "image_too_large" };
  }
  if (
    typeof targetWidth !== "number" ||
    !Number.isInteger(targetWidth) ||
    targetWidth < 16 ||
    targetWidth > 1024
  ) {
    return { ok: false, reason: "invalid_target_width" };
  }
  return {
    ok: true,
    micros: [{ kind, imageDataUrl, targetWidth }],
    meta: { targetWidth, imageChars: imageDataUrl.length },
  };
}

export interface ResultVote {
  workerUid: string;
  hash: string;
}

export type Consensus =
  | { state: "waiting" }
  | { state: "tiebreak" }
  | { state: "accepted"; hash: string; winners: string[]; losers: string[] }
  | { state: "failed"; losers: string[] };

// قرار التوافق: قطعة لعاملين، قبول بتطابق البصمات، اختلاف يستدعي ثالثًا
export function consensusDecision(votes: ResultVote[]): Consensus {
  if (votes.length < 2) return { state: "waiting" };
  const byHash = new Map<string, string[]>();
  for (const vote of votes) {
    byHash.set(vote.hash, [...(byHash.get(vote.hash) ?? []), vote.workerUid]);
  }
  for (const [hash, workers] of byHash) {
    if (workers.length >= 2) {
      const losers = votes.filter((v) => v.hash !== hash).map((v) => v.workerUid);
      return { state: "accepted", hash, winners: workers, losers };
    }
  }
  if (votes.length === 2) return { state: "tiebreak" };
  return { state: "failed", losers: votes.map((v) => v.workerUid) };
}

// مكافأة العامل الواحد عن قطعة موثقة من سعر المهمة
export function workerReward(
  jobPrice: number,
  microCount: number,
  winnerCount: number,
): number {
  if (jobPrice <= 0 || microCount <= 0 || winnerCount <= 0) return 0;
  const pool = (jobPrice * WORKER_SHARE) / microCount;
  // تقريب لأسفل بسبع خانات حتى لا يتجاوز مجموع المكافآت حصة العمال
  return Math.floor((pool / winnerCount) * 10_000_000) / 10_000_000;
}

// التحقق من بصمة SHA-256 سداسية صغيرة
export function isValidResultHash(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}
