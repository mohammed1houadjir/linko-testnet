// منطق نقي للمرحلة الثالثة: قدرات عقد حقيقية وتسعير شبكة وقرارات تسوية الكراء

export interface NodeCapabilities {
  cpuCores: number | null;
  deviceMemoryGb: number | null;
  connectionType: string | null;
  downlinkMbps: number | null;
  rttMs: number | null;
  platform: string | null;
  sessionUptimeSeconds: number;
}

export const RENTAL_DURATIONS = [5, 15, 30, 60] as const;
export const RENTAL_WORKER_SHARE = 0.8;
// نبض الجلسة كل 10 ثوانٍ؛ إثبات التنفيذ يتطلب نصف النبضات المتوقعة على الأقل
export const RENTAL_HEARTBEAT_SECONDS = 10;
export const RENTAL_MIN_HEARTBEAT_RATIO = 0.5;

function cleanNumber(
  value: unknown,
  min: number,
  max: number,
  integer = false,
): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value < min || value > max) return null;
  return integer ? Math.round(value) : Math.round(value * 100) / 100;
}

function cleanText(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().slice(0, maxLength);
  return trimmed === "" ? null : trimmed;
}

// تنقية قدرات معلنة من المتصفح: قيم حقيقية ضمن حدود معقولة، وغيابها يبقى null بصدق
export function sanitizeCapabilities(input: unknown): NodeCapabilities {
  const record =
    typeof input === "object" && input !== null && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {};
  return {
    cpuCores: cleanNumber(record.cpuCores, 1, 256, true),
    deviceMemoryGb: cleanNumber(record.deviceMemoryGb, 0.1, 1024),
    connectionType: cleanText(record.connectionType, 32),
    downlinkMbps: cleanNumber(record.downlinkMbps, 0, 100_000),
    rttMs: cleanNumber(record.rttMs, 0, 60_000, true),
    platform: cleanText(record.platform, 80),
    sessionUptimeSeconds:
      cleanNumber(record.sessionUptimeSeconds, 0, 31_536_000, true) ?? 0,
  };
}

export interface NodePerformance {
  reputation: number;
  tasksDone: number;
  tasksFailed: number;
  avgExecMs: number | null;
  disconnects: number;
}

// سعر مقترح من الشبكة لكل دقيقة بناءً على المواصفات الحقيقية والأداء الموثق فقط
export function suggestedPricePerMinute(
  caps: NodeCapabilities,
  perf: NodePerformance,
): number {
  let price = 0.005;
  if (caps.cpuCores) price += Math.min(caps.cpuCores, 16) * 0.001;
  if (caps.deviceMemoryGb) price += Math.min(caps.deviceMemoryGb, 16) * 0.0005;
  if (caps.downlinkMbps) price += Math.min(caps.downlinkMbps, 100) * 0.00002;
  const reputationFactor = Math.max(0.5, Math.min(1.5, perf.reputation / 100));
  const total = perf.tasksDone + perf.tasksFailed;
  const successFactor = total === 0 ? 1 : 0.7 + 0.3 * (perf.tasksDone / total);
  const disconnectFactor = Math.max(0.7, 1 - perf.disconnects * 0.02);
  const speedFactor =
    perf.avgExecMs && perf.avgExecMs > 0
      ? Math.max(0.8, Math.min(1.2, 10_000 / perf.avgExecMs))
      : 1;
  const raw =
    price * reputationFactor * successFactor * disconnectFactor * speedFactor;
  // تقريب لأقرب 0.0001 Pi مع حد أدنى صادق على Testnet
  return Math.max(0.001, Math.round(raw * 10_000) / 10_000);
}

// درجة اختيار الشبكة التلقائي: أداء موثق وسمعة ومواصفات مقابل السعر
export function nodeScore(
  caps: NodeCapabilities,
  perf: NodePerformance,
  pricePerMinute: number,
): number {
  const capacity =
    (caps.cpuCores ?? 1) * 2 +
    (caps.deviceMemoryGb ?? 1) +
    Math.min(caps.downlinkMbps ?? 0, 100) / 10;
  const reliability =
    perf.reputation / 100 +
    (perf.tasksDone + 1) / (perf.tasksDone + perf.tasksFailed + 1);
  return (capacity * reliability) / Math.max(pricePerMinute, 0.0001);
}

export type RentalSettlement =
  | { action: "wait" }
  | { action: "release"; workerAmount: number }
  | { action: "refund"; refundAmount: number; reason: string }
  | { action: "partial"; workerAmount: number; refundAmount: number };

// قرار تسوية جلسة كراء من نبضات الإثبات الحقيقية فقط
export function rentalSettlement(input: {
  totalPrice: number;
  durationMinutes: number;
  heartbeats: number;
  startedAt: Date | string | null;
  endsAt: Date | string | null;
  lastHeartbeatAt: Date | string | null;
  now?: Date;
}): RentalSettlement {
  const now = input.now ?? new Date();
  if (!input.startedAt || !input.endsAt) return { action: "wait" };
  const ends = new Date(input.endsAt).getTime();
  const lastBeat = input.lastHeartbeatAt
    ? new Date(input.lastHeartbeatAt).getTime()
    : new Date(input.startedAt).getTime();
  const expectedBeats = Math.max(
    1,
    Math.floor((input.durationMinutes * 60) / RENTAL_HEARTBEAT_SECONDS),
  );
  const ratio = Math.min(1, input.heartbeats / expectedBeats);
  const workerPool = input.totalPrice * RENTAL_WORKER_SHARE;

  // موت العقدة قبل نهاية الجلسة: صمت أطول من 30 ثانية والجلسة لم تنته
  if (now.getTime() < ends && now.getTime() - lastBeat > 30_000) {
    if (ratio >= RENTAL_MIN_HEARTBEAT_RATIO) {
      const workerAmount = floor7(workerPool * ratio);
      return {
        action: "partial",
        workerAmount,
        refundAmount: floor7(input.totalPrice - workerAmount),
      };
    }
    return {
      action: "refund",
      refundAmount: floor7(input.totalPrice),
      reason: "node_disconnected",
    };
  }
  if (now.getTime() < ends) return { action: "wait" };
  if (ratio >= RENTAL_MIN_HEARTBEAT_RATIO) {
    return { action: "release", workerAmount: floor7(workerPool) };
  }
  if (ratio > 0) {
    const workerAmount = floor7(workerPool * ratio);
    return {
      action: "partial",
      workerAmount,
      refundAmount: floor7(input.totalPrice - workerAmount),
    };
  }
  return {
    action: "refund",
    refundAmount: floor7(input.totalPrice),
    reason: "no_heartbeat_proof",
  };
}

// تقريب لأسفل بسبع خانات حتى لا يتجاوز المحرر المحجوز أبدًا
export function floor7(value: number): number {
  return Math.floor(value * 10_000_000) / 10_000_000;
}

// التحقق من مدة كراء مسموحة
export function isValidRentalDuration(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 1440
  );
}
