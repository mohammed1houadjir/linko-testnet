// خدمة P5: تخزين مشفر بترميز محو على عقد المزودين وإثبات تخزين وإصلاح وفوترة

import { randomBytes, randomInt } from "node:crypto";
import type { Pool } from "pg";
import { isMissingTable, recordNonce, verifyEnvelope, PROVIDER_TTL_SECONDS } from "./p2-service";
import { logFailover } from "./failover-log";
import type { SignedEnvelope } from "./p2-logic";
import { DEFAULT_PLANS, parseWeights, scoreNode, type NodeCandidate } from "./p3-logic";
import {
  BUCKET_RE,
  CHALLENGE_INTERVAL_SECONDS,
  CHALLENGE_TTL_SECONDS,
  DATA_SHARDS,
  MAX_OBJECT_BYTES,
  PARITY_SHARDS,
  REPUTATION_PENALTY,
  TOTAL_SHARDS,
  challengeProof,
  decodeShards,
  encodeShards,
  isValidObjectKey,
  parseStoragePrice,
  selectShardProviders,
  shardHash,
  storageChargePi,
  type StorageCandidate,
} from "./p5-logic";
import { checkQuota } from "./p7-service";

export async function p5Ready(db: Pool): Promise<boolean> {
  try {
    await db.query("select 1 from storage_objects limit 1");
    return true;
  } catch (error) {
    if (isMissingTable(error)) return false;
    throw error;
  }
}

export function storagePricePerMb(): number {
  return parseStoragePrice(process.env.LINKO_STORAGE_PRICE_PI_PER_MB);
}

// خصم من الرصيد الموحد بسجل حركات؛ يعيد false إن لم يكفِ الرصيد
async function debit(db: Pool, piUid: string, amount: number, reference: string): Promise<boolean> {
  if (amount <= 0) return true;
  const client = await db.connect();
  try {
    await client.query("begin");
    const updated = await client.query<{ balance: string }>(
      `update prepaid_balances set balance = balance - $2, updated_at = now()
       where pi_uid = $1 and balance >= $2 returning balance`,
      [piUid, amount],
    );
    if (!updated.rows[0]) {
      await client.query("rollback");
      return false;
    }
    await client.query(
      `insert into balance_ledger (pi_uid, kind, amount, balance_after, reference)
       values ($1, 'debit', $2, $3, $4)`,
      [piUid, -amount, Number(updated.rows[0].balance), reference],
    );
    await client.query("commit");
    return true;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

// مرشحو التخزين بدرجة P3 وبيانات المنطقة والمالك لتنويع الشظايا
async function candidates(db: Pool): Promise<StorageCandidate[]> {
  const rows = await db.query<Record<string, unknown>>(
    `select p.id, p.owner_pi_uid, p.region, p.status, p.runtimes, p.specs, p.load,
       p.probation, p.reputation, p.price_per_hour_pi,
       (p.status = 'online' and p.last_announce_at > now() - ($1 || ' seconds')::interval) as online,
       (select avg(case when ok then 1 else 0 end) from probes
         where provider_id = p.id and created_at > now() - interval '30 days') as uptime_30d,
       (select latency_ms from benchmarks where provider_id = p.id
         order by measured_at desc limit 1) as latency_ms,
       (select coalesce(jsonb_agg(cpu_score order by measured_at desc), '[]'::jsonb)
          from (select cpu_score, measured_at from benchmarks
                where provider_id = p.id and cpu_score is not null
                order by measured_at desc limit 10) recent) as benchmark_scores
     from providers p order by p.last_announce_at desc limit 100`,
    [String(PROVIDER_TTL_SECONDS)],
  );
  const weights = parseWeights();
  return rows.rows.map((r) => {
    const specs = (r.specs ?? {}) as Record<string, unknown>;
    const load = (r.load ?? {}) as Record<string, unknown>;
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
    const node: NodeCandidate = {
      providerId: String(r.id),
      online: r.online === true,
      quarantined: r.status === "quarantined",
      runtimes: Array.isArray(r.runtimes) ? (r.runtimes as string[]) : [],
      probation: r.probation === true,
      cpuCores: num(specs.cpuCores),
      ramFreeMb: num(load.ramFreeMb),
      ramTotalMb: num(specs.ramTotalMb),
      reputation: Number(r.reputation ?? 100),
      uptime30d: r.uptime_30d === null ? null : Number(r.uptime_30d),
      latencyMs: r.latency_ms === null ? null : Number(r.latency_ms),
      pricePerHourPi: r.price_per_hour_pi === null ? null : Number(r.price_per_hour_pi),
      benchmarkScores: Array.isArray(r.benchmark_scores)
        ? (r.benchmark_scores as unknown[]).map(Number).filter(Number.isFinite)
        : [],
      runningServers: 0,
    };
    return {
      providerId: node.providerId,
      online: node.online,
      quarantined: node.quarantined,
      runtimes: node.runtimes,
      reputation: node.reputation,
      region: typeof r.region === "string" ? r.region : null,
      ownerId: typeof r.owner_pi_uid === "string" ? r.owner_pi_uid : null,
      score: scoreNode(node, DEFAULT_PLANS[0], weights).total,
    };
  });
}

// توظيف شظية واحدة على أفضل مزود لا يحمل شظية أخرى من الكائن نفسه
async function placeShard(
  db: Pool,
  shardId: string,
  objectId: string,
  excludeProviderId?: string,
): Promise<boolean> {
  const holders = await db.query<{ provider_id: string; region: string | null; owner_pi_uid: string | null }>(
    `select s.provider_id, p.region, p.owner_pi_uid
     from storage_shards s left join providers p on p.id = s.provider_id
     where s.object_id = $1 and s.provider_id is not null and s.id <> $2
       and s.status in ('assigned', 'stored')`,
    [objectId, shardId],
  );
  const exclude = new Set(holders.rows.map((r) => r.provider_id));
  if (excludeProviderId) exclude.add(excludeProviderId);
  const used = holders.rows.map((r) => ({ region: r.region, ownerId: r.owner_pi_uid }));
  const [providerId] = selectShardProviders(await candidates(db), 1, exclude, used);
  if (!providerId) {
    await db.query(
      "update storage_shards set status = 'unplaced', provider_id = null where id = $1",
      [shardId],
    );
    return false;
  }
  await db.query(
    `update storage_shards set provider_id = $2, status = 'assigned',
       assigned_at = now(), stored_at = null where id = $1`,
    [shardId, providerId],
  );
  return true;
}

export async function createBucket(db: Pool, ownerUid: string, name: unknown) {
  if (typeof name !== "string" || !BUCKET_RE.test(name)) {
    return { error: "invalid_bucket_name", status: 400 };
  }
  if (!(await checkQuota(db, "buckets", ownerUid).catch(() => true))) {
    return { error: "quota_exceeded", status: 429 };
  }
  const row = await db.query<{ id: string }>(
    `insert into buckets (owner_pi_uid, name) values ($1, $2)
     on conflict (owner_pi_uid, name) do update set name = excluded.name
     returning id`,
    [ownerUid, name],
  );
  return { bucketId: row.rows[0].id, name };
}

async function bucketId(db: Pool, ownerUid: string, name: string): Promise<string | null> {
  const row = await db.query<{ id: string }>(
    "select id from buckets where owner_pi_uid = $1 and name = $2",
    [ownerUid, name],
  );
  return row.rows[0]?.id ?? null;
}

// رفع كائن مشفر: ترميز محو وتوظيف شظايا وفوترة من الرصيد الموحد
export async function putObject(
  db: Pool,
  ownerUid: string,
  bucketName: string,
  key: string,
  cipher: Buffer,
  iv: string,
  plainSize: number,
  contentType: string,
) {
  if (!BUCKET_RE.test(bucketName)) return { error: "invalid_bucket_name", status: 400 };
  if (!isValidObjectKey(key)) return { error: "invalid_object_key", status: 400 };
  if (cipher.length === 0 || cipher.length > MAX_OBJECT_BYTES) {
    return { error: "object_too_large", status: 413 };
  }
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(iv)) return { error: "invalid_iv", status: 400 };
  if (!Number.isFinite(plainSize) || plainSize < 0 || plainSize > MAX_OBJECT_BYTES) {
    return { error: "invalid_plain_size", status: 400 };
  }
  const bucket = await bucketId(db, ownerUid, bucketName);
  if (!bucket) return { error: "bucket_not_found", status: 404 };
  const charge = storageChargePi(cipher.length, storagePricePerMb());
  // الخصم أولًا حتى لا تُفقد نسخة سابقة عند عدم كفاية الرصيد
  if (!(await debit(db, ownerUid, charge, `storage:${bucketName}/${key}`))) {
    return { error: "insufficient_balance", status: 402 };
  }
  const object = await db.query<{ id: string }>(
    `insert into storage_objects
       (bucket_id, owner_pi_uid, key, content_type, plain_size, cipher_size, iv,
        data_shards, parity_shards, charge_pi)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     on conflict (bucket_id, key) do update set
       content_type = excluded.content_type, plain_size = excluded.plain_size,
       cipher_size = excluded.cipher_size, iv = excluded.iv,
       charge_pi = excluded.charge_pi, updated_at = now()
     returning id`,
    [bucket, ownerUid, key, contentType.slice(0, 120), plainSize, cipher.length, iv,
     DATA_SHARDS, PARITY_SHARDS, charge],
  );
  const objectId = object.rows[0].id;
  // استبدال شظايا النسخة السابقة عند الكتابة فوق المفتاح نفسه
  await db.query("delete from storage_shards where object_id = $1", [objectId]);
  const shards = encodeShards(new Uint8Array(cipher));
  const shardIds: string[] = [];
  for (let index = 0; index < shards.length; index += 1) {
    const data = Buffer.from(shards[index]);
    const row = await db.query<{ id: string }>(
      `insert into storage_shards (object_id, shard_index, data, size_bytes, hash)
       values ($1, $2, $3, $4, $5) returning id`,
      [objectId, index, data, data.length, shardHash(data)],
    );
    shardIds.push(row.rows[0].id);
  }
  let placed = 0;
  for (const shardId of shardIds) {
    if (await placeShard(db, shardId, objectId)) placed += 1;
  }
  return {
    objectId,
    bucket: bucketName,
    key,
    cipherSize: cipher.length,
    chargePi: charge,
    dataShards: DATA_SHARDS,
    parityShards: PARITY_SHARDS,
    shardsPlaced: placed,
    shardsTotal: TOTAL_SHARDS,
  };
}

// تنزيل كائن: استرجاع النص المشفر من أي 10 شظايا سليمة البصمة
export async function getObject(db: Pool, ownerUid: string, bucketName: string, key: string) {
  const row = await db.query<Record<string, unknown>>(
    `select o.id, o.content_type, o.plain_size, o.cipher_size, o.iv, o.data_shards
     from storage_objects o join buckets b on b.id = o.bucket_id
     where o.owner_pi_uid = $1 and b.name = $2 and o.key = $3`,
    [ownerUid, bucketName, key],
  );
  if (!row.rows[0]) return { error: "object_not_found", status: 404 };
  const object = row.rows[0];
  const shardRows = await db.query<{ shard_index: number; data: Buffer; hash: string }>(
    "select shard_index, data, hash from storage_shards where object_id = $1 order by shard_index",
    [object.id],
  );
  const available = new Map<number, Uint8Array>();
  for (const shard of shardRows.rows) {
    // شظية تالفة البصمة لا تدخل الاسترجاع أبدًا
    if (shardHash(shard.data) === shard.hash) {
      available.set(shard.shard_index, new Uint8Array(shard.data));
    }
  }
  try {
    const cipher = decodeShards(
      available,
      Number(object.cipher_size),
      Number(object.data_shards),
    );
    return {
      cipher: Buffer.from(cipher),
      iv: String(object.iv),
      contentType: String(object.content_type),
      plainSize: Number(object.plain_size),
      shardsUsed: Math.min(available.size, Number(object.data_shards)),
    };
  } catch {
    return { error: "insufficient_shards", status: 503 };
  }
}

export async function deleteObject(db: Pool, ownerUid: string, bucketName: string, key: string) {
  const row = await db.query(
    `delete from storage_objects o using buckets b
     where o.bucket_id = b.id and o.owner_pi_uid = $1 and b.name = $2 and o.key = $3
     returning o.id`,
    [ownerUid, bucketName, key],
  );
  if (row.rows.length === 0) return { error: "object_not_found", status: 404 };
  return { deleted: true };
}

export async function deleteBucket(db: Pool, ownerUid: string, bucketName: string) {
  const bucket = await bucketId(db, ownerUid, bucketName);
  if (!bucket) return { error: "bucket_not_found", status: 404 };
  const objects = await db.query<{ count: string }>(
    "select count(*)::text as count from storage_objects where bucket_id = $1",
    [bucket],
  );
  if (Number(objects.rows[0].count) > 0) return { error: "bucket_not_empty", status: 409 };
  await db.query("delete from buckets where id = $1", [bucket]);
  return { deleted: true };
}

// قائمة دلاء وكائنات المستخدم مع صحة الشظايا الحقيقية
export async function listStorage(db: Pool, ownerUid: string, bucketName?: string) {
  const buckets = await db.query<Record<string, unknown>>(
    `select b.name, b.created_at,
       (select count(*) from storage_objects o where o.bucket_id = b.id)::int as objects,
       (select coalesce(sum(plain_size), 0) from storage_objects o
         where o.bucket_id = b.id)::bigint as plain_bytes
     from buckets b where b.owner_pi_uid = $1 order by b.created_at desc limit 50`,
    [ownerUid],
  );
  const objects = await db.query<Record<string, unknown>>(
    `select o.id, b.name as bucket, o.key, o.content_type, o.plain_size, o.cipher_size,
       o.charge_pi, o.data_shards, o.parity_shards, o.created_at, o.updated_at,
       (select count(*) from storage_shards s where s.object_id = o.id)::int as shards_total,
       (select count(*) from storage_shards s where s.object_id = o.id
          and s.status = 'stored')::int as shards_stored,
       (select count(*) from storage_shards s where s.object_id = o.id
          and s.status = 'assigned')::int as shards_assigned,
       (select count(*) from storage_shards s where s.object_id = o.id
          and s.status = 'unplaced')::int as shards_unplaced,
       (select coalesce(sum(repairs), 0) from storage_shards s
          where s.object_id = o.id)::int as repairs
     from storage_objects o join buckets b on b.id = o.bucket_id
     where o.owner_pi_uid = $1 and ($2::text is null or b.name = $2)
     order by o.updated_at desc limit 100`,
    [ownerUid, bucketName ?? null],
  );
  const challenges = await db.query<Record<string, unknown>>(
    `select c.status, count(*)::int as count from storage_challenges c
     join storage_shards s on s.id = c.shard_id
     join storage_objects o on o.id = s.object_id
     where o.owner_pi_uid = $1 group by c.status`,
    [ownerUid],
  );
  return {
    pricePerMbPi: storagePricePerMb(),
    dataShards: DATA_SHARDS,
    parityShards: PARITY_SHARDS,
    maxObjectBytes: MAX_OBJECT_BYTES,
    buckets: buckets.rows.map((r) => ({
      name: r.name,
      objects: r.objects,
      plainBytes: Number(r.plain_bytes),
      createdAt: r.created_at,
    })),
    objects: objects.rows.map((r) => ({
      id: r.id,
      bucket: r.bucket,
      key: r.key,
      contentType: r.content_type,
      plainSize: Number(r.plain_size),
      cipherSize: Number(r.cipher_size),
      chargePi: Number(r.charge_pi),
      dataShards: r.data_shards,
      parityShards: r.parity_shards,
      shardsTotal: r.shards_total,
      shardsStored: r.shards_stored,
      shardsAssigned: r.shards_assigned,
      shardsUnplaced: r.shards_unplaced,
      repairs: r.repairs,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    })),
    challenges: Object.fromEntries(challenges.rows.map((r) => [r.status, r.count])),
  };
}

// عقوبة فشل إثبات وإصلاح الشظية على مزود جديد أوتوماتيكيًا
async function failShard(db: Pool, shardId: string, providerId: string): Promise<void> {
  await db.query(
    "update providers set reputation = greatest(0, reputation - $2) where id = $1",
    [providerId, REPUTATION_PENALTY],
  );
  const shard = await db.query<{ object_id: string }>(
    `update storage_shards set status = 'lost', repairs = repairs + 1
     where id = $1 returning object_id`,
    [shardId],
  );
  if (shard.rows[0]) {
    const placed = await placeShard(db, shardId, shard.rows[0].object_id, providerId);
    await logFailover(db, "storage", shardId, "shard_repair", {
      fromProviderId: providerId,
      replaced: placed,
    });
  }
}

// تسوية: انتهاء تحديات، توظيف شظايا غير موضوعة، وإصدار تحديات عشوائية دورية
export async function settleStorage(db: Pool): Promise<void> {
  if (!(await p5Ready(db))) return;
  const expired = await db.query<{ shard_id: string; provider_id: string }>(
    `update storage_challenges set status = 'expired'
     where status = 'pending' and deadline_at < now()
     returning shard_id, provider_id`,
  );
  for (const challenge of expired.rows) {
    await failShard(db, challenge.shard_id, challenge.provider_id);
  }
  // شظية مسندة لمزود مات أو تأخر تأكيدها: إصلاح دون عقوبة سمعة
  const staleAssigned = await db.query<{ id: string; object_id: string; provider_id: string }>(
    `select s.id, s.object_id, s.provider_id from storage_shards s
     join providers pr on pr.id = s.provider_id
     where s.status = 'assigned'
       and (pr.status = 'quarantined'
            or pr.last_announce_at < now() - ($1 || ' seconds')::interval
            or s.assigned_at < now() - interval '10 minutes')
     order by s.assigned_at limit 32`,
    [String(PROVIDER_TTL_SECONDS)],
  );
  for (const shard of staleAssigned.rows) {
    await db.query(
      "update storage_shards set status = 'lost', repairs = repairs + 1 where id = $1",
      [shard.id],
    );
    const placed = await placeShard(db, shard.id, shard.object_id, shard.provider_id);
    await logFailover(db, "storage", shard.id, "assigned_shard_repair", {
      fromProviderId: shard.provider_id,
      replaced: placed,
    });
  }
  const unplaced = await db.query<{ id: string; object_id: string }>(
    "select id, object_id from storage_shards where status in ('unplaced', 'lost') order by created_at limit 32",
  );
  for (const shard of unplaced.rows) {
    await placeShard(db, shard.id, shard.object_id);
  }
  // تحديات عشوائية لشظايا مخزنة لم تُتحدَّ منذ ساعة، بحد أقصى لكل تسوية
  const due = await db.query<{ id: string; provider_id: string; data: Buffer }>(
    `select s.id, s.provider_id, s.data from storage_shards s
     where s.status = 'stored' and s.provider_id is not null
       and (s.last_challenge_at is null
            or s.last_challenge_at < now() - ($1 || ' seconds')::interval)
       and not exists (
         select 1 from storage_challenges c
         where c.shard_id = s.id and c.status = 'pending')
     order by random() limit 20`,
    [String(CHALLENGE_INTERVAL_SECONDS)],
  );
  for (const shard of due.rows) {
    const length = Math.min(64, shard.data.length);
    const offset = shard.data.length > length ? randomInt(shard.data.length - length + 1) : 0;
    const nonce = randomBytes(16).toString("hex");
    const proof = challengeProof(nonce, shard.data.subarray(offset, offset + length));
    await db.query(
      `insert into storage_challenges
         (shard_id, provider_id, nonce, slice_offset, slice_length, expected_proof, deadline_at)
       values ($1,$2,$3,$4,$5,$6, now() + ($7 || ' seconds')::interval)`,
      [shard.id, shard.provider_id, nonce, offset, length, proof, String(CHALLENGE_TTL_SECONDS)],
    );
    await db.query(
      "update storage_shards set last_challenge_at = now() where id = $1",
      [shard.id],
    );
  }
}

// مهام تخزين للوكيل باتصال صادر: شظايا لحفظها وتحديات إثبات للإجابة عنها
export async function agentStorageTasks(db: Pool, publicKey: unknown, envelope: SignedEnvelope) {
  const verified = await verifyEnvelope(db, publicKey, envelope);
  if ("error" in verified) return verified;
  if (!verified.providerId) return { error: "announce_first", status: 409 };
  if (!(await recordNonce(db, verified.providerId, envelope.nonce))) {
    return { error: "replayed_nonce", status: 401 };
  }
  if (!(await p5Ready(db))) return { storageTasks: [], challenges: [] };
  await settleStorage(db).catch(() => undefined);
  const tasks = await db.query<Record<string, unknown>>(
    `select id, object_id, shard_index, data, hash from storage_shards
     where provider_id = $1 and status = 'assigned'
     order by assigned_at limit 8`,
    [verified.providerId],
  );
  const challenges = await db.query<Record<string, unknown>>(
    `select id, shard_id, nonce, slice_offset, slice_length from storage_challenges
     where provider_id = $1 and status = 'pending' and deadline_at > now()
     order by deadline_at limit 20`,
    [verified.providerId],
  );
  return {
    storageTasks: tasks.rows.map((r) => ({
      shardId: r.id,
      objectId: r.object_id,
      shardIndex: r.shard_index,
      data: (r.data as Buffer).toString("base64"),
      hash: r.hash,
    })),
    challenges: challenges.rows.map((r) => ({
      challengeId: r.id,
      shardId: r.shard_id,
      nonce: r.nonce,
      offset: r.slice_offset,
      length: r.slice_length,
    })),
  };
}

// نتيجة موقعة من الوكيل: تأكيد حفظ شظية أو إجابة تحدي إثبات
export async function agentStorageResult(db: Pool, publicKey: unknown, envelope: SignedEnvelope) {
  const verified = await verifyEnvelope(db, publicKey, envelope);
  if ("error" in verified) return verified;
  if (!verified.providerId) return { error: "announce_first", status: 409 };
  if (!(await recordNonce(db, verified.providerId, envelope.nonce))) {
    return { error: "replayed_nonce", status: 401 };
  }
  const p = envelope.payload;
  if (p.kind === "stored" && typeof p.shardId === "string" && typeof p.hash === "string") {
    const updated = await db.query(
      `update storage_shards set status = 'stored', stored_at = now()
       where id = $1 and provider_id = $2 and status = 'assigned' and hash = $3
       returning id`,
      [p.shardId, verified.providerId, p.hash],
    );
    if (updated.rows.length === 0) return { error: "shard_not_assigned", status: 409 };
    return { recorded: true };
  }
  if (p.kind === "challenge" && typeof p.challengeId === "string") {
    const row = await db.query<{ shard_id: string; expected_proof: string }>(
      `select shard_id, expected_proof from storage_challenges
       where id = $1 and provider_id = $2 and status = 'pending' and deadline_at > now()`,
      [p.challengeId, verified.providerId],
    );
    if (!row.rows[0]) return { error: "challenge_not_pending", status: 409 };
    const passed = typeof p.proof === "string" && p.proof === row.rows[0].expected_proof;
    await db.query(
      "update storage_challenges set status = $2, responded_at = now() where id = $1",
      [p.challengeId, passed ? "passed" : "failed"],
    );
    if (!passed) await failShard(db, row.rows[0].shard_id, verified.providerId);
    return { recorded: true, passed };
  }
  return { error: "invalid_storage_result", status: 400 };
}

export async function p5Stats(db: Pool) {
  const row = await db.query<Record<string, string>>(
    `select
       (select count(*) from buckets)::text as buckets_total,
       (select count(*) from storage_objects)::text as storage_objects,
       (select coalesce(sum(plain_size), 0) from storage_objects)::text as storage_plain_bytes,
       (select count(*) from storage_shards where status = 'stored')::text as shards_stored,
       (select count(*) from storage_shards)::text as shards_total,
       (select coalesce(sum(repairs), 0) from storage_shards)::text as shard_repairs,
       (select count(*) from storage_challenges where status = 'passed')::text as challenges_passed,
       (select count(*) from storage_challenges where status in ('failed','expired'))::text as challenges_failed,
       (select coalesce(sum(charge_pi), 0) from storage_objects)::text as storage_billed_pi`,
  );
  return Object.fromEntries(
    Object.entries(row.rows[0]).map(([k, v]) => [k, Number(v)]),
  );
}
