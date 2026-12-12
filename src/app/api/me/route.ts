// ملف المستخدم الحقيقي: سمعة ومستحقات وعقدة من قاعدة البيانات

import { NextResponse } from "next/server";
import { getServerConfig } from "@/lib/config";
import { getPool } from "@/lib/db";
import { enforceRateLimit, errorResponse, requireConfigured } from "@/lib/http";
import {
  authenticateRequest,
  piErrorMessage,
  piErrorStatus,
} from "@/lib/payment-service";

export const dynamic = "force-dynamic";

// جلب ملف العامل أو الطالب المصادق عليه
export async function GET(request: Request) {
  const limited = enforceRateLimit(request, "me", 120);
  if (limited) return limited;
  const notConfigured = requireConfigured();
  if (notConfigured) return notConfigured;
  const db = getPool();
  if (!db) return errorResponse(503, "server_not_configured");
  try {
    const user = await authenticateRequest(request, db);
    const profile = await db.query(
      `select u.username, u.reputation, u.pending_balance, u.total_earned,
              n.label as node_label, n.tasks_done, n.tasks_failed, n.last_seen_at
       from users u left join nodes n on n.pi_uid = u.pi_uid
       where u.pi_uid = $1`,
      [user.uid],
    );
    const row = profile.rows[0] ?? {};
    const config = getServerConfig();
    return NextResponse.json({
      ok: true,
      profile: {
        username: row.username ?? user.username,
        reputation: Number(row.reputation ?? 100),
        pendingBalance: Number(row.pending_balance ?? 0),
        totalEarned: Number(row.total_earned ?? 0),
        nodeLabel: row.node_label ?? null,
        tasksDone: Number(row.tasks_done ?? 0),
        tasksFailed: Number(row.tasks_failed ?? 0),
      },
      payoutMin: config.payoutMin,
      payoutReady: Boolean(config.appWalletSeed),
      jobPrice: config.jobPrice,
    });
  } catch (error) {
    return errorResponse(piErrorStatus(error), piErrorMessage(error));
  }
}
