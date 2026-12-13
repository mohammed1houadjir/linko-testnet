// سجل أحداث تجاوز الفشل لكل الخدمات: حدث حقيقي واحد لكل إجراء إصلاح فعلي
// قبل تشغيل ترحيل P6 يُتجاهل التسجيل بصمت ولا ينكسر أي مسار عامل

import type { Pool, PoolClient } from "pg";

export type FailoverService =
  | "servers"
  | "functions"
  | "cdn"
  | "storage"
  | "rentals"
  | "compute";

// تسجيل حدث تجاوز؛ الفشل هنا لا يجب أن يكسر الخدمة نفسها أبدًا
export async function logFailover(
  db: Pool | PoolClient,
  service: FailoverService,
  entityId: string | null,
  eventType: string,
  detail: Record<string, unknown> = {},
): Promise<void> {
  // داخل معاملة: نقطة حفظ حتى لا يُجهض غياب الجدول المعاملة كلها قبل الترحيل
  const inTransaction = "release" in db;
  try {
    if (inTransaction) await db.query("savepoint linko_failover_log");
    await db.query(
      `insert into failover_events (service, entity_id, event_type, detail)
       values ($1, $2, $3, $4::jsonb)`,
      [service, entityId, eventType, JSON.stringify(detail)],
    );
    if (inTransaction) await db.query("release savepoint linko_failover_log");
  } catch {
    if (inTransaction) {
      await db
        .query("rollback to savepoint linko_failover_log")
        .catch(() => undefined);
    }
  }
}

// آخر أحداث التجاوز الحقيقية لشاشة الشبكة؛ قبل الترحيل قائمة فارغة صادقة
export async function listFailoverEvents(db: Pool, limit = 30) {
  try {
    const rows = await db.query<{
      service: string;
      entity_id: string | null;
      event_type: string;
      detail: Record<string, unknown>;
      created_at: string;
    }>(
      `select service, entity_id, event_type, detail, created_at
       from failover_events order by created_at desc limit $1`,
      [Math.min(100, Math.max(1, limit))],
    );
    return rows.rows.map((row) => ({
      service: row.service,
      entityId: row.entity_id,
      eventType: row.event_type,
      detail: row.detail,
      createdAt: row.created_at,
    }));
  } catch (error) {
    const code =
      error && typeof error === "object" && "code" in error
        ? String((error as { code?: unknown }).code)
        : "";
    if (code === "42P01") return [];
    throw error;
  }
}
