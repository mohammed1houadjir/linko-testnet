// خدمة P6: تسوية تجاوز فشل موحدة لكل الخدمات عند قراءة اللوحة أو طلب وكيل
// كل تسوية مستقلة؛ فشل واحدة لا يمنع بقية الخدمات من الإصلاح

import type { Pool } from "pg";
import { settleCompute } from "./compute-service";
import { settleCdn } from "./p2-service";
import { settleServers } from "./p3-service";
import { settleInvocations } from "./p4-service";
import { settleStorage } from "./p5-service";
import { settleRentals } from "./rental-service";

export { listFailoverEvents } from "./failover-log";

// تشغيل كل مسارات التجاوز: خوادم ودوال وCDN وتخزين وكراء وحوسبة
export async function settleAllFailover(db: Pool): Promise<void> {
  await Promise.allSettled([
    settleServers(db),
    settleInvocations(db),
    settleCdn(db),
    settleStorage(db),
    settleRentals(db),
    settleCompute(db),
  ]);
}
