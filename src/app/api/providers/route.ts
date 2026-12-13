// سجل المزودين ورمز اقتران وكيل بحساب Pi

import { NextResponse } from "next/server";
import { getPool } from "@/lib/db";
import { enforceRateLimit, errorResponse, readJsonBody, requireConfigured } from "@/lib/http";
import { createPairingCode, listProviders, p2Ready } from "@/lib/p2-service";
import { authenticateRequest, piErrorMessage, piErrorStatus } from "@/lib/payment-service";

export const dynamic = "force-dynamic";

// سجل عام حقيقي، ومع مصادقة يعيد عقد المستخدم نفسه
export async function GET(request: Request) {
  const limited = enforceRateLimit(request, "providers", 120);
  if (limited) return limited;
  const db = getPool();
  if (!db) return errorResponse(503, "server_not_configured");
  try {
    if (!(await p2Ready(db))) return errorResponse(503, "p2_migration_required");
    const mine = new URL(request.url).searchParams.get("mine") === "1";
    const user = mine ? await authenticateRequest(request, db) : null;
    return NextResponse.json({
      ok: true,
      providers: await listProviders(db, user?.uid),
    });
  } catch (error) {
    return errorResponse(piErrorStatus(error), piErrorMessage(error));
  }
}

// إنشاء رمز اقتران لمرة واحدة يربط الوكيل بحساب صاحبه
export async function POST(request: Request) {
  const limited = enforceRateLimit(request, "pairing", 30);
  if (limited) return limited;
  const notConfigured = requireConfigured();
  if (notConfigured) return notConfigured;
  const db = getPool();
  if (!db) return errorResponse(503, "server_not_configured");
  const body = await readJsonBody(request);
  if (!body || body.action !== "pairing_code") {
    return errorResponse(400, "invalid_provider_action");
  }
  try {
    if (!(await p2Ready(db))) return errorResponse(503, "p2_migration_required");
    const user = await authenticateRequest(request, db);
    return NextResponse.json({ ok: true, code: await createPairingCode(db, user.uid) });
  } catch (error) {
    return errorResponse(piErrorStatus(error), piErrorMessage(error));
  }
}
