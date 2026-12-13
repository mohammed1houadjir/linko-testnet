// تقديم أصل ببصمته CID للعقد التي تخزنه مؤقتًا وتتحقق منه

import { NextResponse } from "next/server";
import { getPool } from "@/lib/db";
import { enforceRateLimit, errorResponse } from "@/lib/http";
import { serveAssetByCid } from "@/lib/p2-service";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ cid: string }> },
) {
  const limited = enforceRateLimit(request, "asset", 600);
  if (limited) return limited;
  const db = getPool();
  if (!db) return errorResponse(503, "server_not_configured");
  const { cid } = await context.params;
  if (!/^[a-f0-9]{64}$/.test(cid)) return errorResponse(400, "invalid_cid");
  try {
    const asset = await serveAssetByCid(db, cid);
    if (!asset) return errorResponse(404, "asset_not_found");
    return new NextResponse(new Uint8Array(asset.data), {
      headers: {
        "content-type": asset.content_type,
        "x-linko-cid": asset.cid,
        "cache-control": "public, max-age=31536000, immutable",
      },
    });
  } catch {
    return errorResponse(503, "p2_migration_required");
  }
}
