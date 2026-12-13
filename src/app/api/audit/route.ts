// API تدقيق عام: جذور Merkle وبراهين الإيصالات ومدقق برهان، بلا بيانات شخصية
import { NextResponse } from "next/server";
import { getPool } from "@/lib/db";
import { enforceRateLimit, errorResponse, readJsonBody } from "@/lib/http";
import { verifyMerkleProof, type MerkleProofStep } from "@/lib/p7-logic";
import { listAuditRoots, receiptProof, settleEpochs } from "@/lib/p7-service";

export const dynamic = "force-dynamic";

// جذور الحقب المنشورة أو برهان إيصال بمفتاحه
export async function GET(request: Request) {
  const limited = enforceRateLimit(request, "audit", 120);
  if (limited) return limited;
  const db = getPool();
  if (!db) return errorResponse(503, "server_not_configured");
  await settleEpochs(db).catch(() => undefined);
  const receiptKey = new URL(request.url).searchParams.get("receiptKey");
  if (receiptKey) {
    if (receiptKey.length > 200) return errorResponse(400, "invalid_receipt_key");
    const proof = await receiptProof(db, receiptKey);
    if (!proof) return errorResponse(404, "receipt_not_found");
    return NextResponse.json({ ok: true, ...proof });
  }
  const audit = await listAuditRoots(db);
  return NextResponse.json({
    ok: true,
    migrationRequired: audit.migrationRequired,
    // الجذور منشورة هنا علنًا؛ وثائق Pi لا تسمح بادعاء تثبيتها في مذكرة معاملة
    anchor: "public_endpoint",
    roots: audit.roots,
  });
}

// مدقق برهان مستقل: ورقة وخطوات وجذر فقط
export async function POST(request: Request) {
  const limited = enforceRateLimit(request, "audit-verify", 60);
  if (limited) return limited;
  const body = await readJsonBody(request, 65_536);
  if (!body || typeof body.leafHash !== "string" || typeof body.merkleRoot !== "string"
      || !Array.isArray(body.proof) || body.proof.length > 64) {
    return errorResponse(400, "invalid_proof");
  }
  const proof: MerkleProofStep[] = [];
  for (const step of body.proof) {
    if (!step || typeof step !== "object") return errorResponse(400, "invalid_proof");
    const item = step as Record<string, unknown>;
    if (typeof item.hash !== "string" || (item.side !== "left" && item.side !== "right")) {
      return errorResponse(400, "invalid_proof");
    }
    proof.push({ hash: item.hash, side: item.side });
  }
  return NextResponse.json({
    ok: true,
    valid: verifyMerkleProof(body.leafHash, proof, body.merkleRoot),
  });
}
