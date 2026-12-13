// منطق P7 النقي: Merkle وسمعة وفترة اختبار واسترداد SLA وكشف إساءة وحصص
// كل دالة هنا حتمية وقابلة للاختبار دون قاعدة بيانات أو شبكة

import { createHash } from "node:crypto";

export interface ReceiptInput {
  receiptKey: string;
  source: string;
  sourceId: string;
  kind: string;
  amountPi: number;
  actorHash: string | null;
  occurredAt: string;
  payload?: Record<string, unknown>;
}

export interface MerkleProofStep {
  hash: string;
  side: "left" | "right";
}

// بصمة SHA-256 سداسية لنص
export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

// تقريب مبلغ Pi إلى سبع خانات كما في بقية النظام
export function roundPi7(value: number): number {
  return Math.round(value * 10_000_000) / 10_000_000;
}

// تمثيل قانوني ثابت للإيصال حتى يتحقق أي مراقب من الورقة بنفسه
export function canonicalReceipt(receipt: ReceiptInput): string {
  return JSON.stringify({
    actorHash: receipt.actorHash,
    amountPi: roundPi7(receipt.amountPi).toFixed(7),
    kind: receipt.kind,
    occurredAt: new Date(receipt.occurredAt).toISOString(),
    payload: receipt.payload ?? {},
    receiptKey: receipt.receiptKey,
    source: receipt.source,
    sourceId: receipt.sourceId,
  });
}

export function receiptLeafHash(receipt: ReceiptInput): string {
  return sha256Hex(`linko:leaf:${canonicalReceipt(receipt)}`);
}

// بصمة فاعل لا تكشف معرف Pi الخام في السجل العام
export function actorHash(piUid: string | null | undefined): string | null {
  if (!piUid) return null;
  return sha256Hex(`linko:actor:${piUid}`);
}

// جذر Merkle؛ الحقبة الفارغة جذرها بصمة ثابتة معلنة لا رقم وهمي
export function merkleRoot(leafHashes: string[]): string {
  if (leafHashes.length === 0) return sha256Hex("linko:empty-epoch");
  let level = [...leafHashes];
  while (level.length > 1) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i];
      const right = level[i + 1] ?? left;
      next.push(sha256Hex(`linko:node:${left}:${right}`));
    }
    level = next;
  }
  return level[0];
}

// برهان إدراج ورقة واحدة بترتيبها في الحقبة
export function merkleProof(leafHashes: string[], index: number): MerkleProofStep[] {
  if (index < 0 || index >= leafHashes.length) return [];
  const proof: MerkleProofStep[] = [];
  let level = [...leafHashes];
  let cursor = index;
  while (level.length > 1) {
    const siblingIndex = cursor % 2 === 0 ? cursor + 1 : cursor - 1;
    const sibling = level[siblingIndex] ?? level[cursor];
    proof.push({ hash: sibling, side: cursor % 2 === 0 ? "right" : "left" });
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i];
      const right = level[i + 1] ?? left;
      next.push(sha256Hex(`linko:node:${left}:${right}`));
    }
    level = next;
    cursor = Math.floor(cursor / 2);
  }
  return proof;
}

// التحقق المستقل من برهان مقابل جذر منشور
export function verifyMerkleProof(
  leafHash: string,
  proof: MerkleProofStep[],
  root: string,
): boolean {
  if (!/^[a-f0-9]{64}$/.test(leafHash) || !/^[a-f0-9]{64}$/.test(root)) return false;
  let current = leafHash;
  for (const step of proof) {
    if (!/^[a-f0-9]{64}$/.test(step.hash)) return false;
    current =
      step.side === "left"
        ? sha256Hex(`linko:node:${step.hash}:${current}`)
        : sha256Hex(`linko:node:${current}:${step.hash}`);
  }
  return current === root;
}

// بداية الحقبة الساعية UTC لوقت معين
export function epochStartFor(date: Date): Date {
  const start = new Date(date);
  start.setUTCMinutes(0, 0, 0);
  return start;
}

// تخرج المزود من فترة الاختبار: عمر وسمعة وفحوص ناجحة كافية
export function shouldGraduateProbation(input: {
  ageHours: number;
  reputation: number;
  successfulProbes: number;
  failedProbes: number;
  minAgeHours?: number;
}): boolean {
  const minAge = input.minAgeHours ?? 24;
  const total = input.successfulProbes + input.failedProbes;
  if (input.ageHours < minAge || input.reputation < 90 || total < 20) return false;
  return input.successfulProbes / total >= 0.95;
}

// قرار حجر وحجز عند عبث أو فشل فحوص متكرر
export function shouldQuarantine(input: {
  reputation: number;
  failedChallenges24h: number;
  tamperEvents24h: number;
}): boolean {
  return input.reputation <= 50 || input.failedChallenges24h >= 3 || input.tamperEvents24h >= 1;
}

// مبلغ حجز الأرباح: نسبة من المستحقات بسقفها، ولا حجز دون حد أدنى
export function earningsHoldAmount(pendingPi: number, percent = 0.5): number {
  if (!(pendingPi > 0)) return 0;
  return roundPi7(Math.min(pendingPi, pendingPi * Math.max(0, Math.min(1, percent))));
}

// استرداد SLA: لا استرداد قبل تجاوز حد التوقف، وبعده نسبة من المفوتر بسقف المفوتر
export function slaRefundPi(input: {
  billedPi: number;
  downtimeSeconds: number;
  thresholdSeconds: number;
  refundPercent?: number;
}): number {
  if (input.billedPi <= 0 || input.downtimeSeconds <= input.thresholdSeconds) return 0;
  const percent = Math.max(0, Math.min(1, input.refundPercent ?? 0.25));
  return roundPi7(Math.min(input.billedPi, input.billedPi * percent));
}

// كشف أنماط إساءة واضحة في نصوص النشر؛ قرار إيقاف لا حكم قانوني
const ABUSE_PATTERNS: Array<{ category: string; pattern: RegExp }> = [
  { category: "mining", pattern: /\b(xmrig|minerd|cryptonight|stratum\+tcp|nicehash)\b/i },
  { category: "spam", pattern: /\b(send\s+bulk|mass\s+mail|spam\s+bot)\b/i },
];

export function detectAbuse(text: string): string | null {
  for (const item of ABUSE_PATTERNS) {
    if (item.pattern.test(text)) return item.category;
  }
  return null;
}

// حصص افتراضية لكل مستخدم؛ الإعداد يغيرها دون كود
export const DEFAULT_QUOTAS = {
  servers: 5,
  functions: 20,
  sites: 20,
  buckets: 20,
  runningJobs: 10,
  abuseReportsPerDay: 10,
} as const;

export function quotaExceeded(current: number, limit: number): boolean {
  return current >= Math.max(0, limit);
}

// قرار تسوية دفع A2U غير مكتمل وفق وثائق Pi الرسمية
export function incompleteA2uAction(payment: {
  transaction?: { txid?: string } | null;
  status?: { developer_completed?: boolean; cancelled?: boolean };
  metadata?: Record<string, unknown> | null;
}): "complete" | "submit_and_complete" | "cancel_unknown" | "already_done" {
  if (payment.status?.developer_completed || payment.status?.cancelled) return "already_done";
  if (payment.transaction?.txid) return "complete";
  const purpose = payment.metadata?.purpose;
  if (typeof purpose === "string" && purpose.startsWith("linko_")) {
    return "submit_and_complete";
  }
  return "cancel_unknown";
}
