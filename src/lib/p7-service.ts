// خدمة P7: سجل Merkle وسمعة وحجز واسترداد SLA وبلاغات وحصص وتدقيق
// قبل ترحيل P7 تتدهور القراءات بصدق ولا ينكسر أي مسار عامل

import type { Pool } from "pg";
import { settleAutoPayouts, settleIncompleteA2u } from "./a2u";
import { getServerConfig } from "./config";
import {
  actorHash,
  DEFAULT_QUOTAS,
  epochStartFor,
  earningsHoldAmount,
  merkleProof,
  merkleRoot,
  quotaExceeded,
  receiptLeafHash,
  roundPi7,
  shouldGraduateProbation,
  shouldQuarantine,
  slaRefundPi,
  verifyMerkleProof,
  type ReceiptInput,
} from "./p7-logic";

export function isP7Missing(error: unknown): boolean {
  const code = error && typeof error === "object" && "code" in error
    ? String((error as { code?: unknown }).code) : "";
  return code === "42P01" || code === "42703";
}

async function tableReady(db: Pool): Promise<boolean> {
  try {
    await db.query("select 1 from epochs limit 0");
    return true;
  } catch (error) {
    if (isP7Missing(error)) return false;
    throw error;
  }
}

// تسجيل حدث تدقيق دون أسرار؛ غياب الترحيل لا يكسر الفعل الأصلي
export async function recordAudit(
  db: Pool,
  input: { actorType: "user" | "provider" | "system"; actorId?: string | null;
    action: string; entityType?: string; entityId?: string;
    detail?: Record<string, unknown> },
): Promise<void> {
  await db.query(
    `insert into audit_log (actor_type, actor_id, action, entity_type, entity_id, detail)
     values ($1, $2, $3, $4, $5, $6::jsonb)`,
    [input.actorType, input.actorId ?? null, input.action,
      input.entityType ?? null, input.entityId ?? null,
      JSON.stringify(input.detail ?? {})],
  ).catch(() => undefined);
}

// جمع إيصالات حقبة من مصادر حقيقية؛ كل مصدر غائب الترحيل يُتخطى بصدق
async function collectReceipts(db: Pool, start: Date, end: Date): Promise<ReceiptInput[]> {
  const receipts: ReceiptInput[] = [];
  const queries: Array<() => Promise<void>> = [
    async () => {
      const rows = await db.query<{ id: string; pi_uid: string; kind: string;
        amount: string; reference: string | null; created_at: string }>(
        `select id, pi_uid, kind, amount, reference, created_at from balance_ledger
         where created_at >= $1 and created_at < $2 order by created_at, id`,
        [start, end],
      );
      for (const r of rows.rows) receipts.push({
        receiptKey: `balance:${r.id}`, source: "balance_ledger", sourceId: r.id,
        kind: r.kind, amountPi: Number(r.amount), actorHash: actorHash(r.pi_uid),
        occurredAt: new Date(r.created_at).toISOString(),
        payload: { reference: r.reference },
      });
    },
    async () => {
      const rows = await db.query<{ id: string; pi_uid: string; amount: string;
        txid: string | null; completed_at: string }>(
        `select id, pi_uid, amount, txid, completed_at from payouts
         where status = 'completed' and completed_at >= $1 and completed_at < $2
         order by completed_at, id`,
        [start, end],
      );
      for (const r of rows.rows) receipts.push({
        receiptKey: `payout:${r.id}`, source: "payouts", sourceId: r.id,
        kind: "a2u_payout", amountPi: Number(r.amount), actorHash: actorHash(r.pi_uid),
        occurredAt: new Date(r.completed_at).toISOString(), payload: { txid: r.txid },
      });
    },
    async () => {
      const rows = await db.query<{ id: string; provider_id: string;
        charge_pi: string; period_seconds: number; created_at: string }>(
        `select id, provider_id, charge_pi, period_seconds, created_at from receipts
         where created_at >= $1 and created_at < $2 order by created_at, id`,
        [start, end],
      );
      for (const r of rows.rows) receipts.push({
        receiptKey: `metering:${r.id}`, source: "receipts", sourceId: r.id,
        kind: "server_metering", amountPi: Number(r.charge_pi),
        actorHash: actorHash(r.provider_id),
        occurredAt: new Date(r.created_at).toISOString(),
        payload: { periodSeconds: r.period_seconds },
      });
    },
    async () => {
      const rows = await db.query<{ id: string; provider_id: string; kind: string;
        bytes: number; created_at: string }>(
        `select id, provider_id, kind, bytes, created_at from cdn_receipts
         where created_at >= $1 and created_at < $2 order by created_at, id`,
        [start, end],
      );
      for (const r of rows.rows) receipts.push({
        receiptKey: `cdn:${r.id}`, source: "cdn_receipts", sourceId: r.id,
        kind: `cdn_${r.kind}`, amountPi: 0, actorHash: actorHash(r.provider_id),
        occurredAt: new Date(r.created_at).toISOString(), payload: { bytes: r.bytes },
      });
    },
  ];
  for (const query of queries) {
    try { await query(); } catch (error) { if (!isP7Missing(error)) throw error; }
  }
  return receipts.sort((a, b) =>
    a.occurredAt.localeCompare(b.occurredAt) || a.receiptKey.localeCompare(b.receiptKey));
}

// بناء حقبة ساعية مكتملة مرة واحدة؛ تكرار النداء يعيد الجذر نفسه
export async function buildEpoch(db: Pool, startInput?: Date): Promise<{
  epochStart: string; merkleRoot: string; receiptCount: number; totalPi: number;
} | null> {
  if (!(await tableReady(db))) return null;
  const start = epochStartFor(startInput ?? new Date(Date.now() - 3_600_000));
  const end = new Date(start.getTime() + 3_600_000);
  if (end.getTime() > Date.now()) return null;
  const existing = await db.query<{ merkle_root: string; receipt_count: number; total_pi: string }>(
    "select merkle_root, receipt_count, total_pi from epochs where epoch_start = $1", [start],
  );
  if (existing.rows[0]) return {
    epochStart: start.toISOString(), merkleRoot: existing.rows[0].merkle_root,
    receiptCount: existing.rows[0].receipt_count, totalPi: Number(existing.rows[0].total_pi),
  };
  const receipts = await collectReceipts(db, start, end);
  const leaves = receipts.map(receiptLeafHash);
  const root = merkleRoot(leaves);
  const totalPi = roundPi7(receipts.reduce((sum, r) => sum + r.amountPi, 0));
  const client = await db.connect();
  try {
    await client.query("begin");
    const epoch = await client.query<{ id: string }>(
      `insert into epochs (epoch_start, epoch_end, merkle_root, receipt_count, total_pi)
       values ($1, $2, $3, $4, $5)
       on conflict (epoch_start) do nothing returning id`,
      [start, end, root, receipts.length, totalPi],
    );
    if (epoch.rows.length === 0) {
      await client.query("rollback");
      return buildEpoch(db, start);
    }
    const epochId = epoch.rows[0].id;
    for (let i = 0; i < receipts.length; i += 1) {
      const r = receipts[i];
      await client.query(
        `insert into epoch_receipts
           (epoch_id, receipt_key, source, source_id, kind, amount_pi, actor_hash,
            payload, leaf_hash, leaf_index, occurred_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11)
         on conflict (receipt_key) do nothing`,
        [epochId, r.receiptKey, r.source, r.sourceId, r.kind, r.amountPi,
          r.actorHash, JSON.stringify(r.payload ?? {}), leaves[i], i, r.occurredAt],
      );
    }
    await client.query(
      `insert into merkle_roots (epoch_id, epoch_start, merkle_root, receipt_count)
       values ($1,$2,$3,$4) on conflict (epoch_start) do nothing`,
      [epochId, start, root, receipts.length],
    );
    await client.query("commit");
    return { epochStart: start.toISOString(), merkleRoot: root,
      receiptCount: receipts.length, totalPi };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

// بناء آخر حقبة مكتملة عند cron وقراءة التدقيق
export async function settleEpochs(db: Pool): Promise<number> {
  const built = await buildEpoch(db).catch(() => null);
  return built ? 1 : 0;
}

// جذور منشورة علنًا؛ قبل الترحيل قائمة فارغة وحالة صادقة
export async function listAuditRoots(db: Pool): Promise<{
  migrationRequired: boolean;
  roots: Array<{ epochStart: string; merkleRoot: string; receiptCount: number;
    totalPi: number; publishedAt: string }>;
}> {
  try {
    const rows = await db.query<{ epoch_start: string; merkle_root: string;
      receipt_count: number; total_pi: string; published_at: string }>(
      `select e.epoch_start, e.merkle_root, e.receipt_count, e.total_pi, m.published_at
       from epochs e join merkle_roots m on m.epoch_id = e.id
       order by e.epoch_start desc limit 48`,
    );
    return { migrationRequired: false, roots: rows.rows.map((r) => ({
      epochStart: new Date(r.epoch_start).toISOString(), merkleRoot: r.merkle_root,
      receiptCount: r.receipt_count, totalPi: Number(r.total_pi),
      publishedAt: new Date(r.published_at).toISOString(),
    })) };
  } catch (error) {
    if (isP7Missing(error)) return { migrationRequired: true, roots: [] };
    throw error;
  }
}

// برهان إيصال واحد بمفتاحه العام
export async function receiptProof(db: Pool, receiptKey: string): Promise<Record<string, unknown> | null> {
  try {
    const row = await db.query<{ epoch_id: string; receipt_key: string; source: string;
      source_id: string; kind: string; amount_pi: string; actor_hash: string | null;
      payload: Record<string, unknown>; leaf_hash: string; leaf_index: number;
      occurred_at: string; merkle_root: string; epoch_start: string }>(
      `select r.*, e.merkle_root, e.epoch_start from epoch_receipts r
       join epochs e on e.id = r.epoch_id where r.receipt_key = $1`,
      [receiptKey],
    );
    if (!row.rows[0]) return null;
    const r = row.rows[0];
    const leaves = await db.query<{ leaf_hash: string }>(
      "select leaf_hash from epoch_receipts where epoch_id = $1 order by leaf_index",
      [r.epoch_id],
    );
    const proof = merkleProof(leaves.rows.map((x) => x.leaf_hash), r.leaf_index);
    return {
      receiptKey: r.receipt_key, source: r.source, sourceId: r.source_id, kind: r.kind,
      amountPi: Number(r.amount_pi), actorHash: r.actor_hash, payload: r.payload,
      occurredAt: new Date(r.occurred_at).toISOString(), leafHash: r.leaf_hash,
      leafIndex: r.leaf_index, proof, merkleRoot: r.merkle_root,
      epochStart: new Date(r.epoch_start).toISOString(),
      valid: verifyMerkleProof(r.leaf_hash, proof, r.merkle_root),
    };
  } catch (error) {
    if (isP7Missing(error)) return null;
    throw error;
  }
}

// تطبيق تغير سمعة مع سجل مرة واحدة لكل مرجع
export async function applyReputation(
  db: Pool,
  input: { subjectType: "user" | "provider"; subjectId: string; delta: number;
    reason: string; reference?: string },
): Promise<number | null> {
  if (!(await tableReady(db).catch(() => false))) return null;
  const client = await db.connect();
  try {
    await client.query("begin");
    if (input.reference) {
      const seen = await client.query(
        "select 1 from reputation_log where reference = $1", [input.reference],
      );
      if (seen.rows.length > 0) { await client.query("rollback"); return null; }
    }
    const table = input.subjectType === "provider" ? "providers" : "users";
    const key = input.subjectType === "provider" ? "id" : "pi_uid";
    const updated = await client.query<{ reputation: string }>(
      `update ${table} set reputation = least(200, greatest(0, reputation + $2))
       where ${key} = $1 returning reputation`,
      [input.subjectId, input.delta],
    );
    if (!updated.rows[0]) { await client.query("rollback"); return null; }
    const after = Number(updated.rows[0].reputation);
    await client.query(
      `insert into reputation_log
         (subject_type, subject_id, delta, reputation_after, reason, reference)
       values ($1,$2,$3,$4,$5,$6)`,
      [input.subjectType, input.subjectId, input.delta, after, input.reason,
        input.reference ?? null],
    );
    await client.query("commit");
    return after;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    if (isP7Missing(error)) return null;
    throw error;
  } finally {
    client.release();
  }
}

// تخرج فترة الاختبار وحجر العابث وحجز أرباحه أوتوماتيكيًا
export async function settleProviders(db: Pool): Promise<{ graduated: number; quarantined: number; holds: number }> {
  const out = { graduated: 0, quarantined: 0, holds: 0 };
  if (!(await tableReady(db).catch(() => false))) return out;
  const config = getServerConfig();
  const rows = await db.query<{ id: string; owner_pi_uid: string | null; probation: boolean;
    reputation: string; status: string; age_hours: string;
    ok_probes: string; failed_probes: string; failed_challenges: string }>(
    `select p.id, p.owner_pi_uid, p.probation, p.reputation, p.status,
       extract(epoch from (now() - p.created_at)) / 3600 as age_hours,
       (select count(*) from probes where provider_id = p.id and ok) as ok_probes,
       (select count(*) from probes where provider_id = p.id and not ok) as failed_probes,
       (select count(*) from storage_challenges
         where provider_id = p.id and status in ('failed','expired')
           and created_at > now() - interval '24 hours') as failed_challenges
     from providers p where p.status <> 'quarantined' limit 200`,
  ).catch(() => ({ rows: [] as never[] }));
  for (const row of rows.rows as Array<Record<string, unknown>>) {
    const reputation = Number(row.reputation);
    if (row.probation && shouldGraduateProbation({
      ageHours: Number(row.age_hours), reputation,
      successfulProbes: Number(row.ok_probes), failedProbes: Number(row.failed_probes),
      minAgeHours: config.probationMinHours,
    })) {
      await db.query("update providers set probation = false where id = $1", [row.id]);
      out.graduated += 1;
    }
    if (shouldQuarantine({
      reputation, failedChallenges24h: Number(row.failed_challenges), tamperEvents24h: 0,
    })) {
      await db.query("update providers set status = 'quarantined' where id = $1", [row.id]);
      out.quarantined += 1;
      const owner = row.owner_pi_uid as string | null;
      if (owner) {
        const user = await db.query<{ pending_balance: string }>(
          "select pending_balance from users where pi_uid = $1", [owner],
        );
        const hold = earningsHoldAmount(Number(user.rows[0]?.pending_balance ?? 0));
        if (hold > 0) {
          const reference = `hold:provider:${row.id}:${new Date().toISOString().slice(0, 10)}`;
          const inserted = await db.query(
            `insert into earnings_holds (pi_uid, provider_id, amount_pi, reason, reference)
             values ($1,$2,$3,'provider_quarantined',$4)
             on conflict (reference) do nothing returning id`,
            [owner, row.id, hold, reference],
          );
          if (inserted.rows.length > 0) {
            await db.query(
              `update users set pending_balance = pending_balance - $2,
                 held_balance = held_balance + $2, updated_at = now() where pi_uid = $1`,
              [owner, hold],
            );
            await db.query(
              "update providers set held_pi = held_pi + $2 where id = $1", [row.id, hold],
            );
            out.holds += 1;
          }
        }
      }
    }
  }
  return out;
}

// استرداد SLA إضافي مرة واحدة لخادم تجاوز توقفه الحد، فوق تعويض التوقف القائم
export async function settleSlaRefunds(db: Pool): Promise<number> {
  if (!(await tableReady(db).catch(() => false))) return 0;
  const config = getServerConfig();
  const rows = await db.query<{ id: string; owner_pi_uid: string;
    total_billed_pi: string; downtime_seconds: string }>(
    `select s.id, s.owner_pi_uid, s.total_billed_pi,
       coalesce(max(case when pl.reason ~ 'heartbeat_lost_[0-9]+s'
         then substring(pl.reason from 'heartbeat_lost_([0-9]+)s')::bigint else 0 end), 0)
         as downtime_seconds
     from servers s left join placement_log pl on pl.server_id = s.id
     where s.total_billed_pi > 0
     group by s.id, s.owner_pi_uid, s.total_billed_pi limit 200`,
  ).catch(() => ({ rows: [] as never[] }));
  let refunded = 0;
  for (const row of rows.rows as Array<Record<string, unknown>>) {
    const amount = slaRefundPi({
      billedPi: Number(row.total_billed_pi),
      downtimeSeconds: Number(row.downtime_seconds),
      thresholdSeconds: config.slaDowntimeThresholdSeconds,
    });
    if (amount <= 0) continue;
    const reference = `sla:server:${row.id}`;
    const client = await db.connect();
    try {
      await client.query("begin");
      const inserted = await client.query(
        `insert into refunds (pi_uid, service, amount_pi, reason, reference)
         values ($1,'sla',$2,'downtime_beyond_threshold',$3)
         on conflict (reference) do nothing returning id`,
        [row.owner_pi_uid, amount, reference],
      );
      if (inserted.rows.length === 0) { await client.query("rollback"); continue; }
      const balance = await client.query<{ balance: string }>(
        `insert into prepaid_balances (pi_uid, balance) values ($1,$2)
         on conflict (pi_uid) do update
           set balance = prepaid_balances.balance + excluded.balance, updated_at = now()
         returning balance`,
        [row.owner_pi_uid, amount],
      );
      await client.query(
        `insert into balance_ledger (pi_uid, kind, amount, balance_after, reference)
         values ($1,'refund',$2,$3,$4)`,
        [row.owner_pi_uid, amount, Number(balance.rows[0].balance), reference],
      );
      await client.query("commit");
      refunded += 1;
    } catch {
      await client.query("rollback").catch(() => undefined);
    } finally {
      client.release();
    }
  }
  return refunded;
}

// بلاغ إساءة بحصة يومية، وسجل تدقيق مرافق
export async function createAbuseReport(
  db: Pool,
  input: { reporterUid: string; category: string; entityType?: string;
    entityId?: string; description: string },
): Promise<{ id: string } | { error: string }> {
  if (!(await tableReady(db).catch(() => false))) return { error: "p7_migration_required" };
  const count = await db.query<{ count: string }>(
    `select count(*)::text as count from abuse_reports
     where reporter_pi_uid = $1 and created_at > now() - interval '24 hours'`,
    [input.reporterUid],
  );
  if (quotaExceeded(Number(count.rows[0].count), DEFAULT_QUOTAS.abuseReportsPerDay)) {
    return { error: "quota_exceeded" };
  }
  const inserted = await db.query<{ id: string }>(
    `insert into abuse_reports (reporter_pi_uid, category, entity_type, entity_id, description)
     values ($1,$2,$3,$4,$5) returning id`,
    [input.reporterUid, input.category, input.entityType ?? null,
      input.entityId ?? null, input.description],
  );
  await recordAudit(db, { actorType: "user", actorId: input.reporterUid,
    action: "abuse_report_created", entityType: input.entityType,
    entityId: input.entityId, detail: { category: input.category } });
  return { id: inserted.rows[0].id };
}

// فحص حصة إنشاء قبل أي مورد جديد؛ غياب جدول الخدمة يعني لا حصة بعد
export async function checkQuota(
  db: Pool,
  kind: "servers" | "functions" | "sites" | "buckets" | "runningJobs",
  piUid: string,
): Promise<boolean> {
  const queries: Record<string, string> = {
    servers: "select count(*)::text as count from servers where owner_pi_uid = $1 and status <> 'deleted'",
    functions: "select count(*)::text as count from edge_functions where owner_pi_uid = $1",
    sites: "select count(*)::text as count from sites where owner_pi_uid = $1",
    buckets: "select count(*)::text as count from buckets where owner_pi_uid = $1",
    runningJobs: "select count(*)::text as count from jobs where requester_uid = $1 and status = 'running'",
  };
  try {
    const rows = await db.query<{ count: string }>(queries[kind], [piUid]);
    return !quotaExceeded(Number(rows.rows[0].count), DEFAULT_QUOTAS[kind]);
  } catch (error) {
    if (isP7Missing(error)) return true;
    throw error;
  }
}

// إحصاءات P7 الحقيقية للوحة؛ قبل الترحيل أصفار صادقة
export async function p7Stats(db: Pool): Promise<Record<string, number>> {
  const empty = { audit_epochs: 0, audit_receipts: 0, refunds_total_pi: 0,
    earnings_held_pi: 0, abuse_reports_open: 0, payouts_needs_reconcile: 0 };
  try {
    const rows = await db.query<Record<string, string>>(
      `select
         (select count(*) from epochs)::text as audit_epochs,
         (select count(*) from epoch_receipts)::text as audit_receipts,
         (select coalesce(sum(amount_pi),0) from refunds)::text as refunds_total_pi,
         (select coalesce(sum(amount_pi),0) from earnings_holds where status = 'held')::text as earnings_held_pi,
         (select count(*) from abuse_reports where status = 'open')::text as abuse_reports_open,
         (select count(*) from payouts where status = 'needs_reconcile')::text as payouts_needs_reconcile`,
    );
    const row = rows.rows[0] as unknown as Record<string, string>;
    return Object.fromEntries(Object.keys(empty).map((k) => [k, Number(row[k] ?? 0)]));
  } catch (error) {
    if (isP7Missing(error)) return empty;
    throw error;
  }
}

// تسوية P7 الكاملة عند الإقلاع وcron وقراءة اللوحة بخنق زمني في العملية
let lastSettleAt = 0;
export async function settleP7(db: Pool, force = false): Promise<Record<string, unknown>> {
  const now = Date.now();
  if (!force && now - lastSettleAt < 60_000) return { throttled: true };
  lastSettleAt = now;
  const [incomplete, payouts, providers, sla, epochs] = await Promise.allSettled([
    settleIncompleteA2u(db),
    settleAutoPayouts(db),
    settleProviders(db),
    settleSlaRefunds(db),
    settleEpochs(db),
  ]);
  const value = (r: PromiseSettledResult<unknown>) =>
    r.status === "fulfilled" ? r.value : { error: "settlement_failed" };
  return { incomplete: value(incomplete), payouts: value(payouts),
    providers: value(providers), slaRefunds: value(sla), epochs: value(epochs) };
}
