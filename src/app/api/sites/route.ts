// مواقع CDN الموثقة: نشر manifest موقعة وأصولها، وقائمة مواقع المستخدم

import { NextResponse } from "next/server";
import { getPool } from "@/lib/db";
import { enforceRateLimit, errorResponse, readJsonBody, requireConfigured } from "@/lib/http";
import { isValidSlug } from "@/lib/p2-logic";
import { listSites, p2Ready, publishSite } from "@/lib/p2-service";
import { authenticateRequest, piErrorMessage, piErrorStatus } from "@/lib/payment-service";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const limited = enforceRateLimit(request, "sites", 120);
  if (limited) return limited;
  const db = getPool();
  if (!db) return errorResponse(503, "server_not_configured");
  try {
    if (!(await p2Ready(db))) return errorResponse(503, "p2_migration_required");
    const user = await authenticateRequest(request, db);
    return NextResponse.json({ ok: true, sites: await listSites(db, user.uid) });
  } catch (error) {
    return errorResponse(piErrorStatus(error), piErrorMessage(error));
  }
}

// نشر موقع بأصول حتى 2MB إجمالًا في هذه المرحلة
export async function POST(request: Request) {
  const limited = enforceRateLimit(request, "sites-publish", 30);
  if (limited) return limited;
  const notConfigured = requireConfigured();
  if (notConfigured) return notConfigured;
  const db = getPool();
  if (!db) return errorResponse(503, "server_not_configured");
  const body = await readJsonBody(request, 3_000_000);
  if (!body || !isValidSlug(body.slug)) return errorResponse(400, "invalid_slug");
  try {
    if (!(await p2Ready(db))) return errorResponse(503, "p2_migration_required");
    const user = await authenticateRequest(request, db);
    const outcome = await publishSite(
      db,
      user.uid,
      body.slug,
      body.manifest,
      body.signature,
      body.clientPublicKey,
      body.assets,
    );
    if ("error" in outcome && outcome.error) return errorResponse(outcome.status ?? 400, outcome.error);
    return NextResponse.json({ ok: true, ...outcome });
  } catch (error) {
    return errorResponse(piErrorStatus(error), piErrorMessage(error));
  }
}
