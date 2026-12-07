import { abortMultipartUpload, beginMultipartUpload, referenceObjectKey, sourceObjectKey } from "@/lib/jobs/storage";
import { createUploadJob, failUploadJob, getActiveConversationalExport, getCustomerSession, releaseUnattachedRenderReservation, setUploadSources } from "@/lib/jobs/job-store";
import { jsonError, PublicRequestError, safeJobResponse } from "@/lib/jobs/http";
import { assertCustomerReferenceVideoUploadAllowed, MULTIPART_PART_SIZE_BYTES, referenceRequiresMultipartUpload, validateReferenceColourProfile, validateReferenceManifest, validateUploadManifest } from "@/lib/jobs/job-config";
import { authorizePaidEdit } from "@/lib/paid-editing";
import { customerMklRuntimeConfig } from "@/lib/editor-core/prepared-mkl-runtime";
import { assertFounderTypographyV1a, validateTypographyV1a } from "@/lib/editor-core/typography-v1a";
import { validateEditPlan } from "@/lib/editor-core/plan-validator";
import { customerSessionToken } from "@/lib/customer-auth";
import { isTrustedCustomerOrigin } from "@/lib/customer-request-origin";
import { verifyConversationalProjectIdentity } from "@/lib/editor-core/conversational-project-identity";

export const runtime = "nodejs";

export function validateConversationalExportRequest(conversationalExport, files, subscriberId, projectIdentityVerifier = verifyConversationalProjectIdentity) {
  if (!conversationalExport || typeof conversationalExport !== "object" || Array.isArray(conversationalExport)) return null;
  if (Buffer.byteLength(JSON.stringify(conversationalExport), "utf8") > 100_000) throw new PublicRequestError("The saved export metadata exceeds the 100 KB limit.", 413);
  const ownership = projectIdentityVerifier(conversationalExport.projectIdentity?.token, subscriberId);
  if (!ownership || ownership.projectId !== conversationalExport.projectIdentity?.projectId) throw new PublicRequestError("This project is not available to the signed-in account.", 404);
  if (!Number.isInteger(conversationalExport.revision) || conversationalExport.revision < 1 || !Array.isArray(conversationalExport.sourceCatalog) || conversationalExport.sourceCatalog.length !== files.length) {
    throw new PublicRequestError("The saved project export metadata is invalid.");
  }
  const sourceCatalog = conversationalExport.sourceCatalog.map((source, index) => {
    const file = files[index];
    if (!source || source.sourceId !== `source-${index + 1}` || source.index !== index || source.ordinal !== index + 1
      || source.name !== file.name || source.filename !== file.name || !Number.isFinite(source.duration) || source.duration <= 0
      || !Number.isFinite(source.width) || source.width <= 0 || !Number.isFinite(source.height) || source.height <= 0 || typeof source.hasAudio !== "boolean") {
      throw new PublicRequestError("The saved project sources do not match the export files.");
    }
    return { sourceId: source.sourceId, index, ordinal: index + 1, filename: source.filename, name: source.name, duration: source.duration, width: source.width, height: source.height, hasAudio: source.hasAudio };
  });
  try { return validateEditPlan(structuredClone(conversationalExport.plan), { sourceCatalog }); }
  catch { throw new PublicRequestError("The saved project export plan is invalid."); }
}

export async function POST(req) {
  let job;
  const started = [];
  let stage = "request parsing";
  let authorization;
  try {
    const { files, reference: requestedReference, referenceProfile, typographyV1a: requestedTypographyV1a, conversationalExport } = await req.json();
    try { validateUploadManifest(files); } catch (error) { throw new PublicRequestError(error.message); }
    let editPlan = null;
    let exportSubscriberId = null;
    let exportIdentity = null;
    if (conversationalExport) {
      if (!isTrustedCustomerOrigin(req)) throw new PublicRequestError("This export request must come from the configured Cliponaut origin.", 403);
      const customer = await getCustomerSession(customerSessionToken(req));
      if (!customer?.subscriber_id) throw new PublicRequestError("Sign in with Google to export this project.", 401);
      editPlan = validateConversationalExportRequest(conversationalExport, files, customer.subscriber_id);
      exportSubscriberId = customer.subscriber_id;
      exportIdentity = { projectId: conversationalExport.projectIdentity.projectId, revision: conversationalExport.revision };
      const existing = await getActiveConversationalExport(exportSubscriberId, exportIdentity);
      if (existing) return Response.json({ ...safeJobResponse(existing.job), accessToken: existing.accessToken, existing: true }, { headers: { "Cache-Control": "no-store" } });
    }
    authorization = await authorizePaidEdit(req);
    let initialReference;
    let typographyV1a;
    try {
      initialReference = validateReferenceManifest(requestedReference);
      assertCustomerReferenceVideoUploadAllowed(initialReference); if (initialReference && referenceProfile) throw new Error("Choose either an image reference or a local video profile"); initialReference ||= validateReferenceColourProfile(referenceProfile);
      if (initialReference?.kind === "video_profile") {
        // The client-side picker is not an authorization boundary.
        customerMklRuntimeConfig({ founderAuthorized: authorization.founderUnlimited === true });
      }
      typographyV1a = validateTypographyV1a(requestedTypographyV1a);
      if (typographyV1a) assertFounderTypographyV1a({ founderAuthorized: authorization.founderUnlimited === true });
    } catch (error) { throw new PublicRequestError(error.message); }
    exportSubscriberId ||= authorization.subscriberId;
    console.info("upload-session: request validated", { sourceCount: files.length, conversationalExport: Boolean(editPlan) });
    const initialSources = files.map((file, index) => ({ index, name: file.name, type: file.type, size: file.size }));
    stage = "database job creation";
    const created = await createUploadJob(initialSources, initialReference, { subscriberId: exportSubscriberId, reservationId: authorization.reservationId, typographyV1a, editPlan, conversationalExport: exportIdentity });
    if (created.reused) {
      if (authorization.reservationId) await releaseUnattachedRenderReservation(authorization.reservationId, authorization.subscriberId);
      return Response.json({ ...safeJobResponse(created.job), accessToken: created.accessToken, existing: true }, { headers: { "Cache-Control": "no-store" } });
    }
    job = created.job;
    console.info("upload-session: database job created", { jobId: job.id, sourceCount: initialSources.length });
    const sources = [];
    for (const file of initialSources) {
      const key = sourceObjectKey(job.id, file.index);
      stage = "bucket multipart creation";
      console.info("upload-session: starting bucket multipart upload", { jobId: job.id, sourceIndex: file.index });
      const uploadId = await beginMultipartUpload({ key, contentType: file.type });
      started.push({ key, uploadId });
      sources.push({ ...file, key, uploadId, parts: [] });
    }
    // A browser-local profile is numerical job metadata, not uploadable media.
    // Preserve it in the job record without creating a bucket object.
    let reference = initialReference?.kind === "video_profile" ? initialReference : null;
    if (referenceRequiresMultipartUpload(initialReference)) {
      const key = referenceObjectKey(job.id, initialReference);
      stage = "reference bucket multipart creation";
      const uploadId = await beginMultipartUpload({ key, contentType: initialReference.type });
      started.push({ key, uploadId });
      reference = { ...initialReference, key, uploadId, parts: [] };
    }
    stage = "database upload-session update";
    await setUploadSources(job.id, sources, reference, typographyV1a);
    console.info("upload-session: ready", { jobId: job.id, sourceCount: sources.length });
    return Response.json({
      ...safeJobResponse(job), accessToken: created.accessToken, partSize: MULTIPART_PART_SIZE_BYTES,
      uploads: sources.map(({ index, key, uploadId }) => ({ index, key, uploadId })),
      referenceUpload: reference ? { key: reference.key, uploadId: reference.uploadId } : null
    }, { status: 201 });
  } catch (error) {
    console.error("upload-session failed", {
      stage,
      jobId: job?.id || null,
      errorName: error?.name || "Error",
      errorCode: error?.code || error?.Code || null,
      httpStatus: error?.$metadata?.httpStatusCode || null,
      message: error instanceof Error ? error.message : "Unknown error"
    });
    await Promise.all(started.map((upload) => abortMultipartUpload(upload).catch(() => {})));
    if (job) await failUploadJob(job.id, "Upload could not be initialized").catch(() => {});
    else if (authorization?.enforced) await releaseUnattachedRenderReservation(authorization.reservationId, authorization.subscriberId).catch(() => {});
    return jsonError(error);
  }
}
