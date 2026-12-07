import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { Client } from "pg";
import { claimNextJob, closeJobStorePool, createUploadJob, getAuthorizedSubscriberJob, migrateEditJobs, queueJob, reserveRenderCapacity } from "@/lib/jobs/job-store";

const integration = process.env.DATABASE_URL ? test : test.skip;
const productId = "conversational-export-hardening";
const source = [{ index: 0, name: "source.mp4", type: "video/mp4", size: 4 }];
const exportIdentity = (projectId) => ({ projectId, revision: 3 });

async function queueConversationalExport(subscriberId, options = {}) {
  const created = await createUploadJob(source, null, { subscriberId, conversationalExport: exportIdentity(crypto.randomUUID()), ...options });
  await queueJob(created.job.id, { prompt: "Export saved conversational project.", exportQuality: "standard", sources: source });
  return created;
}

integration("conversational export workers admit authenticated owners without enforcement and retain paid-mode reservations", async () => {
  const saved = { ...process.env };
  const ordinary = crypto.randomUUID();
  const paid = crypto.randomUUID();
  const founder = crypto.randomUUID();
  const other = crypto.randomUUID();
  const founderSubject = "google-founder-conversational-export";
  Object.assign(process.env, {
    DODO_ENVIRONMENT: "test", DODO_TEST_MODE_ENABLED: "true", DODO_TEST_CLIPONAUT_PRODUCT_ID: productId,
    DODO_TEST_BRAND_ID: "hardening-brand", DODO_TEST_BUSINESS_ID: "hardening-business", PAID_RENDER_ALLOWANCE: "15",
    FOUNDER_GOOGLE_SUBJECT_SHA256_ALLOWLIST: crypto.createHash("sha256").update(founderSubject).digest("hex")
  });
  delete process.env.PAID_EDITING_ENFORCEMENT_ENABLED;
  await migrateEditJobs();
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    await db.query("DELETE FROM render_quota_reservations; DELETE FROM edit_jobs; DELETE FROM dodo_paid_periods; DELETE FROM dodo_webhook_events; DELETE FROM dodo_subscriptions; DELETE FROM subscriber_identities;");
    for (const [id, subject] of [[ordinary, "google-ordinary"], [paid, "google-paid"], [founder, founderSubject], [other, "google-other"]]) {
      await db.query("INSERT INTO subscriber_identities (id,email,google_subject,verified_at) VALUES ($1,$2,$3,now())", [id, `${id}@example.test`, subject]);
    }

    const nonEnforced = await queueConversationalExport(ordinary);
    assert.equal((await claimNextJob("non-enforced-worker")).id, nonEnforced.job.id, "an authenticated owner-bound export without a reservation remains eligible when enforcement is off");
    assert.ok(await getAuthorizedSubscriberJob(nonEnforced.job.id, nonEnforced.accessToken, ordinary));
    assert.equal(await getAuthorizedSubscriberJob(nonEnforced.job.id, nonEnforced.accessToken, other), null, "another authenticated account cannot access the export");

    process.env.PAID_EDITING_ENFORCEMENT_ENABLED = "true";
    const unreserved = await queueConversationalExport(ordinary);
    assert.equal(await claimNextJob("paid-denial-worker"), null, "paid mode still rejects an ordinary export without a reservation");
    await db.query("UPDATE edit_jobs SET status='cancelled' WHERE id=$1", [unreserved.job.id]);

    await db.query("INSERT INTO dodo_subscriptions (dodo_subscription_id,product_id,dodo_customer_id,subscriber_id,ownership_provenance,status) VALUES ('paid-export-sub',$1,'paid-export-customer',$2,'verified','active')", [productId, paid]);
    await db.query("INSERT INTO dodo_webhook_events (event_id,event_type,payload_sha256) VALUES ('paid-export-payment','payment.succeeded','payment'),('paid-export-period','subscription.active','period')");
    await db.query("INSERT INTO dodo_paid_periods (subscription_id,subscriber_id,mode,product_id,customer_id,brand_id,business_id,period_start,period_end,payment_id,payment_event_id,period_event_id) VALUES ('paid-export-sub',$1,'test',$2,'paid-export-customer','hardening-brand','hardening-business',now()-interval '1 hour',now()+interval '1 day','paid-export-payment','paid-export-payment','paid-export-period')", [paid, productId]);
    const reservationId = await reserveRenderCapacity(paid);
    assert.ok(reservationId, "a verified paid owner receives a bounded reservation");
    const paidJob = await queueConversationalExport(paid, { reservationId });
    assert.equal((await claimNextJob("paid-worker")).id, paidJob.job.id, "paid mode admits the export only with its owner-bound reservation");
    assert.equal((await db.query("SELECT state,job_id FROM render_quota_reservations WHERE id=$1", [reservationId])).rows[0].state, "reserved");

    const founderJob = await queueConversationalExport(founder);
    assert.equal((await claimNextJob("founder-worker")).id, founderJob.job.id, "a configured founder remains eligible without a paid reservation");
  } finally {
    await db.end();
    await closeJobStorePool();
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
});
