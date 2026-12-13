// تقديم مواقع CDN: manifest للتحقق وأصول ببصمتها في الترويسة

import { NextResponse } from "next/server";
import { getPool } from "@/lib/db";
import { enforceRateLimit, errorResponse } from "@/lib/http";
import { getSiteManifest, serveSiteAsset } from "@/lib/p2-service";

export const dynamic = "force-dynamic";

// المسار: /api/cdn/<slug>/manifest.json أو /api/cdn/<slug>/<asset path>
export async function GET(
  request: Request,
  context: { params: Promise<{ path: string[] }> },
) {
  const limited = enforceRateLimit(request, "cdn", 600);
  if (limited) return limited;
  const db = getPool();
  if (!db) return errorResponse(503, "server_not_configured");
  const segments = (await context.params).path.map(decodeURIComponent);
  const [slug, ...rest] = segments;
  if (!slug || rest.length === 0) return errorResponse(404, "not_found");
  try {
    if (rest.length === 1 && rest[0] === "manifest.json") {
      const manifest = await getSiteManifest(db, slug);
      if (!manifest) return errorResponse(404, "site_not_found");
      return NextResponse.json({ ok: true, ...manifest });
    }
    const asset = await serveSiteAsset(db, slug, rest.join("/"));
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
