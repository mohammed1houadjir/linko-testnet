// خدمة P2: سجل المزودين وإعلانات الوكيل الموقعة وCDN الموثق من الطرف إلى الطرف

import { randomBytes } from "node:crypto";
import type { Pool } from "pg";
import { logFailover } from "./failover-log";
import {
  benchmarkScore,
  canonicalJson,
  cidOf,
  isFreshTimestamp,
  validateManifest,
  verifyAgentSignature,
  type SignedEnvelope,
} from "./p2-logic";
import { checkQuota } from "./p7-service";

// عقدة مزود متاحة إن أعلنت خلال 90 ثانية (إعلان كل 30)
export const PROVIDER_TTL_SECONDS = 90;

export function isMissingTable(error: unknown): boolean {
  return (
    !!error &&
    typeof error === "object" &&
    "code" in error &&
    (error as { code?: string }).code === "42P01"
  );
}

export async function p2Ready(db: Pool): Promise<boolean> {
  try {
    await db.query("select 1 from providers limit 1");
    return true;
  } catch (error) {
    if (isMissingTable(error)) return false;
    throw error;
  }
}

// رمز اقتران يربط وكيلًا بحساب Pi؛ يُعرض مرة ويُحفظ تجزئته فقط
export async function createPairingCode(db: Pool, piUid: string): Promise<string> {
  const code = randomBytes(9).toString("base64url");
  await db.query(
    `insert into pairing_codes (code_hash, pi_uid, expires_at)
     values ($1, $2, now() + interval '30 minutes')`,
    [cidOf(code), piUid],
  );
  return code;
}

async function consumePairingCode(db: Pool, code: unknown): Promise<string | null> {
  if (typeof code !== "string" || code.length < 8) return null;
  const row = await db.query<{ pi_uid: string }>(
    `update pairing_codes set used_at = now()
     where code_hash = $1 and used_at is null and expires_at > now()
     returning pi_uid`,
    [cidOf(code)],
  );
  return row.rows[0]?.pi_uid ?? null;
}

function numberOrNull(value: unknown, max: number): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= max
    ? value
    : null;
}

function textOrNull(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;
}

// التحقق المشترك من رسالة وكيل موقعة وحماية إعادتها
export async function verifyEnvelope(
  db: Pool,
  publicKey: unknown,
  envelope: SignedEnvelope,
): Promise<{ providerId: string } | { error: string; status: number }> {
  if (typeof publicKey !== "string" || publicKey.length > 2000) {
    return { error: "invalid_public_key", status: 400 };
  }
  if (!isFreshTimestamp(envelope.timestamp)) {
    return { error: "stale_timestamp", status: 401 };
  }
  if (typeof envelope.nonce !== "string" || envelope.nonce.length < 8 || envelope.nonce.length > 100) {
    return { error: "invalid_nonce", status: 400 };
  }
  if (!verifyAgentSignature(publicKey, envelope)) {
    return { error: "invalid_signature", status: 401 };
  }
  const existing = await db.query<{ id: string; status: string }>(
    "select id, status from providers where public_key = $1",
    [publicKey],
  );
  if (existing.rows[0]?.status === "quarantined") {
    return { error: "provider_quarantined", status: 403 };
  }
  return { providerId: existing.rows[0]?.id ?? "" };
}

export async function recordNonce(db: Pool, providerId: string, nonce: string): Promise<boolean> {
  const row = await db.query(
    `insert into provider_nonces (provider_id, nonce) values ($1, $2)
     on conflict do nothing returning nonce`,
    [providerId, nonce],
  );
  return row.rows.length > 0;
}

// إعلان ذاتي موقّع: تسجيل أوتوماتيكي دون موافقة يدوية، وربط بالحساب برمز اقتران
export async function agentAnnounce(
  db: Pool,
  publicKey: unknown,
  envelope: SignedEnvelope,
) {
  const verified = await verifyEnvelope(db, publicKey, envelope);
  if ("error" in verified) return verified;
  const payload = envelope.payload;
  const owner = verified.providerId
    ? null
    : await consumePairingCode(db, payload.pairingCode);
  const runtimes = Array.isArray(payload.runtimes)
    ? payload.runtimes.filter((r) => typeof r === "string").slice(0, 10)
    : [];
  const row = await db.query<{ id: string; owner_pi_uid: string | null; probation: boolean }>(
    `insert into providers (owner_pi_uid, public_key, label, region, version, runtimes, specs, load, uptime_seconds)
     values ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb, $9)
     on conflict (public_key) do update set
       owner_pi_uid = coalesce(providers.owner_pi_uid, excluded.owner_pi_uid),
       label = excluded.label, region = excluded.region, version = excluded.version,
       runtimes = excluded.runtimes, specs = excluded.specs, load = excluded.load,
       uptime_seconds = excluded.uptime_seconds,
       status = case when providers.status = 'quarantined' then 'quarantined' else 'online' end,
       last_announce_at = now()
     returning id, owner_pi_uid, probation`,
    [
      owner,
      publicKey,
      textOrNull(payload.label, 60) ?? "agent",
      textOrNull(payload.region, 60),
      textOrNull(payload.version, 30),
      JSON.stringify(runtimes),
      JSON.stringify(payload.specs ?? {}),
      JSON.stringify(payload.load ?? {}),
      Math.floor(numberOrNull(payload.uptimeSeconds, 10 ** 10) ?? 0),
    ],
  );
  const provider = row.rows[0];
  if (!(await recordNonce(db, provider.id, envelope.nonce))) {
    return { error: "replayed_nonce", status: 401 };
  }
  await db.query(
    "insert into probes (provider_id, kind, ok, detail) values ($1, 'announce', true, $2::jsonb)",
    [provider.id, JSON.stringify({ version: textOrNull(payload.version, 30) })],
  );
  return { providerId: provider.id, ownerLinked: !!provider.owner_pi_uid, probation: provider.probation };
}

// قياس أداء موقّع بقيم قاسها الوكيل فعلًا على جهازه
export async function agentBenchmark(
  db: Pool,
  publicKey: unknown,
  envelope: SignedEnvelope,
) {
  const verified = await verifyEnvelope(db, publicKey, envelope);
  if ("error" in verified) return verified;
  if (!verified.providerId) return { error: "announce_first", status: 409 };
  if (!(await recordNonce(db, verified.providerId, envelope.nonce))) {
    return { error: "replayed_nonce", status: 401 };
  }
  const p = envelope.payload;
  const values = {
    cpuMs: numberOrNull(p.cpuMs, 600_000),
    ramTotalMb: numberOrNull(p.ramTotalMb, 10 ** 7),
    diskMbps: numberOrNull(p.diskMbps, 10 ** 6),
    downMbps: numberOrNull(p.downMbps, 10 ** 6),
    upMbps: numberOrNull(p.upMbps, 10 ** 6),
    latencyMs: numberOrNull(p.latencyMs, 600_000),
  };
  const score = benchmarkScore(values);
  await db.query(
    `insert into benchmarks (provider_id, cpu_ms, cpu_score, ram_total_mb, ram_free_mb,
       disk_mbps, down_mbps, up_mbps, latency_ms, raw)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
    [
      verified.providerId,
      values.cpuMs,
      score,
      values.ramTotalMb,
      numberOrNull(p.ramFreeMb, 10 ** 7),
      values.diskMbps,
      values.downMbps,
      values.upMbps,
      values.latencyMs,
      JSON.stringify(p),
    ],
  );
  await db.query(
    "insert into probes (provider_id, kind, ok, latency_ms) values ($1, 'benchmark', true, $2)",
    [verified.providerId, values.latencyMs],
  );
  return { score };
}

// مهام تخزين مؤقت للوكيل: أصول منشورة لم يخزنها بعد، يسحبها باتصال صادر
export async function agentTasks(db: Pool, publicKey: unknown, envelope: SignedEnvelope) {
  const verified = await verifyEnvelope(db, publicKey, envelope);
  if ("error" in verified) return verified;
  if (!verified.providerId) return { error: "announce_first", status: 409 };
  if (!(await recordNonce(db, verified.providerId, envelope.nonce))) {
    return { error: "replayed_nonce", status: 401 };
  }
  await settleCdn(db).catch(() => undefined);
  // نسختان حيتان لكل أصل تكفيان؛ الأقل نسخًا أولًا حتى لا تتكدس النسخ عند عقدة واحدة
  const rows = await db.query<{ cid: string; size_bytes: number }>(
    `select a.cid, a.size_bytes,
       (select count(*) from cdn_cache c join providers pr on pr.id = c.provider_id
         where c.cid = a.cid and pr.status = 'online'
           and pr.last_announce_at > now() - ($2 || ' seconds')::interval) as live_copies
     from assets_cid a
     where not exists (
       select 1 from cdn_cache c where c.provider_id = $1 and c.cid = a.cid
     )
     order by live_copies asc, a.created_at desc limit 10`,
    [verified.providerId, String(PROVIDER_TTL_SECONDS)],
  );
  const needed = rows.rows.filter(
    (r) => Number((r as { live_copies?: number }).live_copies ?? 0) < 2,
  );
  return { tasks: needed.map((r) => ({ cid: r.cid, size: r.size_bytes })) };
}

// إيصال موقّع عن تخزين أصل أو تقديمه؛ يبني hit rate وbandwidth الحقيقيين
export async function agentReceipt(db: Pool, publicKey: unknown, envelope: SignedEnvelope) {
  const verified = await verifyEnvelope(db, publicKey, envelope);
  if ("error" in verified) return verified;
  if (!verified.providerId) return { error: "announce_first", status: 409 };
  const p = envelope.payload;
  if (
    typeof p.cid !== "string" ||
    !/^[a-f0-9]{64}$/.test(p.cid) ||
    (p.kind !== "cached" && p.kind !== "served")
  ) {
    return { error: "invalid_receipt", status: 400 };
  }
  const asset = await db.query<{ size_bytes: number }>(
    "select size_bytes from assets_cid where cid = $1",
    [p.cid],
  );
  if (!asset.rows[0]) return { error: "unknown_cid", status: 404 };
  // الحجم من قاعدة البيانات لا من ادعاء الوكيل
  const bytes = asset.rows[0].size_bytes;
  const inserted = await db.query(
    `insert into cdn_receipts (provider_id, cid, kind, bytes, nonce, signature)
     values ($1,$2,$3,$4,$5,$6) on conflict (provider_id, nonce) do nothing returning id`,
    [verified.providerId, p.cid, p.kind, bytes, envelope.nonce, envelope.signature],
  );
  if (inserted.rows.length === 0) return { error: "replayed_nonce", status: 401 };
  await recordNonce(db, verified.providerId, envelope.nonce);
  if (p.kind === "cached") {
    await db.query(
      `insert into cdn_cache (provider_id, cid, bytes) values ($1,$2,$3)
       on conflict (provider_id, cid) do update set cached_at = now()`,
      [verified.providerId, p.cid, bytes],
    );
  } else {
    await db.query(
      `update cdn_cache set hits = hits + 1, last_served_at = now()
       where provider_id = $1 and cid = $2`,
      [verified.providerId, p.cid],
    );
  }
  return { recorded: true, bytes };
}

// سجل العقد الحقيقي: متاحة بالنبض مع آخر قياس أداء
export async function listProviders(db: Pool, ownerUid?: string) {
  const rows = await db.query(
    `select p.id, p.label, p.region, p.version, p.runtimes, p.specs, p.load,
       p.probation, p.reputation, p.uptime_seconds, p.last_announce_at,
       (p.status = 'online' and p.last_announce_at > now() - ($1 || ' seconds')::interval) as online,
       b.cpu_score, b.latency_ms, b.down_mbps, b.up_mbps, b.measured_at as benchmark_at,
       (select count(*) from cdn_cache c where c.provider_id = p.id)::int as cached_assets
     from providers p
     left join lateral (
       select * from benchmarks where provider_id = p.id order by measured_at desc limit 1
     ) b on true
     where ($2::text is null or p.owner_pi_uid = $2)
     order by p.last_announce_at desc limit 100`,
    [String(PROVIDER_TTL_SECONDS), ownerUid ?? null],
  );
  return rows.rows;
}

// نشر موقع: تحقق من توقيع العميل على manifest ومن بصمة كل أصل قبل الحفظ
export async function publishSite(
  db: Pool,
  ownerUid: string,
  slug: string,
  manifest: unknown,
  signatureBase64: unknown,
  clientPublicKey: unknown,
  assets: unknown,
) {
  if (!(await checkQuota(db, "sites", ownerUid).catch(() => true))) {
    return { error: "quota_exceeded", status: 429 };
  }
  const entries = validateManifest(manifest);
  if (!entries) return { error: "invalid_manifest", status: 400 };
  if (typeof signatureBase64 !== "string" || !clientPublicKey || typeof clientPublicKey !== "object") {
    return { error: "invalid_signature", status: 400 };
  }
  try {
    const key = await crypto.subtle.importKey(
      "jwk",
      clientPublicKey as JsonWebKey,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    const ok = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      Buffer.from(signatureBase64, "base64"),
      Buffer.from(canonicalJson(manifest), "utf8"),
    );
    if (!ok) return { error: "invalid_signature", status: 401 };
  } catch {
    return { error: "invalid_signature", status: 401 };
  }
  if (!Array.isArray(assets) || assets.length !== entries.length) {
    return { error: "assets_mismatch", status: 400 };
  }
  const byPath = new Map(entries.map((e) => [e.path, e]));
  const decoded: { entry: (typeof entries)[number]; data: Buffer }[] = [];
  let total = 0;
  for (const asset of assets) {
    if (!asset || typeof asset !== "object") return { error: "invalid_asset", status: 400 };
    const record = asset as Record<string, unknown>;
    const entry = typeof record.path === "string" ? byPath.get(record.path) : undefined;
    if (!entry || typeof record.dataBase64 !== "string") {
      return { error: "invalid_asset", status: 400 };
    }
    const data = Buffer.from(record.dataBase64, "base64");
    total += data.length;
    if (data.length > 512 * 1024 || total > 2 * 1024 * 1024) {
      return { error: "asset_too_large", status: 413 };
    }
    // البصمة الفعلية يجب أن تطابق manifest الموقعة
    if (cidOf(data) !== entry.cid || data.length !== entry.size) {
      return { error: "cid_mismatch", status: 422 };
    }
    decoded.push({ entry, data });
  }
  const client = await db.connect();
  try {
    await client.query("begin");
    const existing = await client.query<{ owner_pi_uid: string }>(
      "select owner_pi_uid from sites where slug = $1 for update",
      [slug],
    );
    if (existing.rows[0] && existing.rows[0].owner_pi_uid !== ownerUid) {
      await client.query("rollback");
      return { error: "slug_taken", status: 409 };
    }
    const site = await client.query<{ id: string }>(
      `insert into sites (owner_pi_uid, slug, manifest, manifest_signature, client_public_key)
       values ($1,$2,$3::jsonb,$4,$5::jsonb)
       on conflict (slug) do update set manifest = excluded.manifest,
         manifest_signature = excluded.manifest_signature,
         client_public_key = excluded.client_public_key, updated_at = now()
       returning id`,
      [ownerUid, slug, JSON.stringify(manifest), signatureBase64, JSON.stringify(clientPublicKey)],
    );
    const siteId = site.rows[0].id;
    await client.query("delete from site_assets where site_id = $1", [siteId]);
    for (const { entry, data } of decoded) {
      await client.query(
        `insert into assets_cid (cid, size_bytes, content_type, data) values ($1,$2,$3,$4)
         on conflict (cid) do nothing`,
        [entry.cid, data.length, entry.contentType, data],
      );
      await client.query(
        "insert into site_assets (site_id, path, cid) values ($1,$2,$3)",
        [siteId, entry.path, entry.cid],
      );
    }
    await client.query("commit");
    return { siteId, slug, assets: decoded.length };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

export async function listSites(db: Pool, ownerUid: string) {
  const rows = await db.query(
    `select s.slug, s.manifest, s.created_at, s.updated_at,
       (select count(*) from site_assets a where a.site_id = s.id)::int as assets,
       (select coalesce(sum(ac.size_bytes),0) from site_assets a
          join assets_cid ac on ac.cid = a.cid where a.site_id = s.id)::bigint as bytes
     from sites s where s.owner_pi_uid = $1 order by s.created_at desc limit 50`,
    [ownerUid],
  );
  return rows.rows;
}

// جلب manifest موقع منشور للتحقق عند العميل
export async function getSiteManifest(db: Pool, slug: string) {
  const row = await db.query(
    "select slug, manifest, manifest_signature, client_public_key, updated_at from sites where slug = $1",
    [slug],
  );
  return row.rows[0] ?? null;
}

// تقديم أصل بمساره داخل موقع مع تسجيل التقديم الفعلي
export async function serveSiteAsset(db: Pool, slug: string, path: string) {
  const row = await db.query<{
    site_id: string;
    cid: string;
    size_bytes: number;
    content_type: string;
    data: Buffer;
  }>(
    `select s.id as site_id, a.cid, ac.size_bytes, ac.content_type, ac.data
     from sites s join site_assets a on a.site_id = s.id
     join assets_cid ac on ac.cid = a.cid
     where s.slug = $1 and a.path = $2`,
    [slug, path],
  );
  const asset = row.rows[0];
  if (!asset) return null;
  await db
    .query("insert into cdn_serves (site_id, cid, bytes) values ($1,$2,$3)", [
      asset.site_id,
      asset.cid,
      asset.size_bytes,
    ])
    .catch(() => undefined);
  return asset;
}

// تقديم أصل ببصمته للعقد التي تخزن مؤقتًا
export async function serveAssetByCid(db: Pool, cid: string) {
  const row = await db.query<{ cid: string; size_bytes: number; content_type: string; data: Buffer }>(
    "select cid, size_bytes, content_type, data from assets_cid where cid = $1",
    [cid],
  );
  return row.rows[0] ?? null;
}

// إحصاءات CDN وسجل المزودين الحقيقية للوحة الشبكة
export async function p2Stats(db: Pool) {
  try {
    const row = await db.query<Record<string, string>>(
      `select
         (select count(*) from providers
           where status = 'online'
             and last_announce_at > now() - ($1 || ' seconds')::interval)::text as providers_online,
         (select count(*) from providers)::text as providers_total,
         (select count(*) from sites)::text as sites_total,
         (select count(*) from assets_cid)::text as cdn_assets,
         (select coalesce(sum(bytes),0) from cdn_receipts where kind = 'served')::text as cdn_bytes_served_by_nodes,
         (select count(*) from cdn_receipts where kind = 'served')::text as cdn_node_hits,
         (select count(*) from cdn_serves)::text as cdn_origin_serves,
         (select count(*) from cdn_cache)::text as cdn_cached_copies`,
      [String(PROVIDER_TTL_SECONDS)],
    );
    return Object.fromEntries(
      Object.entries(row.rows[0]).map(([key, value]) => [key, Number(value)]),
    );
  } catch (error) {
    if (isMissingTable(error)) return null;
    throw error;
  }
}

// تجاوز CDN: نسخ عقد ميتة أو محظورة تخرج من السجل فتُعاد تخزين أصولها عند عقد حية
export async function settleCdn(db: Pool): Promise<void> {
  if (!(await p2Ready(db))) return;
  const stale = await db.query<{ provider_id: string; cid: string }>(
    `delete from cdn_cache c using providers pr
     where pr.id = c.provider_id
       and (pr.status = 'quarantined'
            or pr.last_announce_at < now() - ($1 || ' seconds')::interval)
     returning c.provider_id, c.cid`,
    [String(PROVIDER_TTL_SECONDS)],
  );
  const byProvider = new Map<string, number>();
  for (const row of stale.rows) {
    byProvider.set(row.provider_id, (byProvider.get(row.provider_id) ?? 0) + 1);
  }
  for (const [providerId, count] of byProvider) {
    await logFailover(db, "cdn", providerId, "stale_copies_recache", {
      assets: count,
    });
  }
}
