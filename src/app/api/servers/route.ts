// خوادم الحاويات: قائمة وخطط وإنشاء وإجراءات، كلها من قاعدة البيانات

import { NextResponse } from "next/server";
import { getPool } from "@/lib/db";
import { enforceRateLimit, errorResponse, readJsonBody, requireConfigured } from "@/lib/http";
import {
  authenticateRequest,
  piErrorMessage,
  piErrorStatus,
} from "@/lib/payment-service";
import {
  createServer,
  listServers,
  p3Ready,
  serverAction,
  settleServers,
} from "@/lib/p3-service";

export const dynamic = "force-dynamic";

// خوادم المستخدم وخطط الأسعار الحقيقية من جدول الإعداد
export async function GET(request: Request) {
  const limited = enforceRateLimit(request, "servers", 120);
  if (limited) return limited;
  const notConfigured = requireConfigured();
  if (notConfigured) return notConfigured;
  const db = getPool();
  if (!db) return errorResponse(503, "server_not_configured");
  try {
    if (!(await p3Ready(db))) return errorResponse(503, "p3_migration_required");
    const user = await authenticateRequest(request, db);
    await settleServers(db).catch(() => undefined);
    return NextResponse.json({ ok: true, ...(await listServers(db, user.uid)) });
  } catch (error) {
    return errorResponse(piErrorStatus(error), piErrorMessage(error));
  }
}

// إنشاء خادم أو إجراء عليه؛ التوظيف والفوترة أوتوماتيكيان
export async function POST(request: Request) {
  const limited = enforceRateLimit(request, "servers-write", 60);
  if (limited) return limited;
  const notConfigured = requireConfigured();
  if (notConfigured) return notConfigured;
  const db = getPool();
  if (!db) return errorResponse(503, "server_not_configured");
  const body = await readJsonBody(request, 32_768);
  if (!body) return errorResponse(400, "invalid_body");
  try {
    if (!(await p3Ready(db))) return errorResponse(503, "p3_migration_required");
    const user = await authenticateRequest(request, db);
    const outcome =
      body.action === "create"
        ? await createServer(db, user.uid, body)
        : await serverAction(db, user.uid, body.serverId, body.action);
    if ("error" in outcome && outcome.error) {
      return errorResponse(outcome.status ?? 400, outcome.error);
    }
    return NextResponse.json({ ok: true, ...outcome });
  } catch (error) {
    return errorResponse(piErrorStatus(error), piErrorMessage(error));
  }
}
