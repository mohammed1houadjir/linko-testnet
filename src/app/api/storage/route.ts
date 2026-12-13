// تخزين مشفر بواجهة S3 بالحد الأدنى: PUT/GET/DELETE/LIST بمصادقة Pi
// النص المشفر فقط يصل الخادم؛ مفتاح AES-GCM يبقى عند العميل

import { NextResponse } from "next/server";
import { getPool } from "@/lib/db";
import { enforceRateLimit, errorResponse, requireConfigured } from "@/lib/http";
import { authenticateRequest, piErrorMessage, piErrorStatus } from "@/lib/payment-service";
import { MAX_OBJECT_BYTES } from "@/lib/p5-logic";
import {
  createBucket,
  deleteBucket,
  deleteObject,
  getObject,
  listStorage,
  p5Ready,
  putObject,
  settleStorage,
} from "@/lib/p5-service";

export const dynamic = "force-dynamic";

// تجهيز مشترك: حد معدل وإعداد وقاعدة وترحيل ومصادقة Pi
async function prepare(request: Request, bucket: string, limit: number) {
  const limited = enforceRateLimit(request, bucket, limit);
  if (limited) return { response: limited };
  const notConfigured = requireConfigured();
  if (notConfigured) return { response: notConfigured };
  const db = getPool();
  if (!db) return { response: errorResponse(503, "server_not_configured") };
  if (!(await p5Ready(db))) {
    return { response: errorResponse(503, "p5_migration_required") };
  }
  const user = await authenticateRequest(request, db);
  return { db, user };
}

function outcomeResponse(outcome: Record<string, unknown>) {
  if ("error" in outcome && outcome.error) {
    return errorResponse(
      typeof outcome.status === "number" ? outcome.status : 400,
      String(outcome.error),
    );
  }
  return NextResponse.json({ ok: true, ...outcome });
}

// LIST: دون معاملات قائمة الدلاء والكائنات، ومع bucket كائنات الدلو فقط
// GET مع bucket وkey: تنزيل النص المشفر مع متجه التهيئة في الترويسات
export async function GET(request: Request) {
  try {
    const prepared = await prepare(request, "storage", 120);
    if (prepared.response) return prepared.response;
    const { db, user } = prepared;
    await settleStorage(db).catch(() => undefined);
    const url = new URL(request.url);
    const bucket = url.searchParams.get("bucket");
    const key = url.searchParams.get("key");
    if (bucket && key) {
      const outcome = await getObject(db, user.uid, bucket, key);
      if ("error" in outcome && outcome.error) return outcomeResponse(outcome);
      const found = outcome as {
        cipher: Buffer;
        iv: string;
        contentType: string;
        plainSize: number;
        shardsUsed: number;
      };
      return new NextResponse(new Uint8Array(found.cipher), {
        headers: {
          "Content-Type": "application/octet-stream",
          "x-linko-iv": found.iv,
          "x-linko-content-type": found.contentType,
          "x-linko-plain-size": String(found.plainSize),
          "x-linko-shards-used": String(found.shardsUsed),
        },
      });
    }
    return NextResponse.json({
      ok: true,
      ...(await listStorage(db, user.uid, bucket ?? undefined)),
    });
  } catch (error) {
    return errorResponse(piErrorStatus(error), piErrorMessage(error));
  }
}

// PUT مع bucket فقط ينشئ دلوًا، ومع key يرفع نصًا مشفرًا خامًا
export async function PUT(request: Request) {
  try {
    const prepared = await prepare(request, "storage-write", 60);
    if (prepared.response) return prepared.response;
    const { db, user } = prepared;
    const url = new URL(request.url);
    const bucket = url.searchParams.get("bucket") ?? "";
    const key = url.searchParams.get("key");
    if (!key) return outcomeResponse(await createBucket(db, user.uid, bucket));
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (Number.isFinite(declared) && declared > MAX_OBJECT_BYTES) {
      return errorResponse(413, "object_too_large");
    }
    const cipher = Buffer.from(await request.arrayBuffer());
    const outcome = await putObject(
      db,
      user.uid,
      bucket,
      key,
      cipher,
      request.headers.get("x-linko-iv") ?? "",
      Number(request.headers.get("x-linko-plain-size") ?? "0"),
      request.headers.get("x-linko-content-type") ?? "application/octet-stream",
    );
    return outcomeResponse(outcome as Record<string, unknown>);
  } catch (error) {
    return errorResponse(piErrorStatus(error), piErrorMessage(error));
  }
}

// DELETE مع key يحذف كائنًا، ومع bucket فقط يحذف دلوًا فارغًا
export async function DELETE(request: Request) {
  try {
    const prepared = await prepare(request, "storage-write", 60);
    if (prepared.response) return prepared.response;
    const { db, user } = prepared;
    const url = new URL(request.url);
    const bucket = url.searchParams.get("bucket") ?? "";
    const key = url.searchParams.get("key");
    const outcome = key
      ? await deleteObject(db, user.uid, bucket, key)
      : await deleteBucket(db, user.uid, bucket);
    return outcomeResponse(outcome as Record<string, unknown>);
  } catch (error) {
    return errorResponse(piErrorStatus(error), piErrorMessage(error));
  }
}
