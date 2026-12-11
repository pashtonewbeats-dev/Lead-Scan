// POST /functions/v1/submit-lead
// The single entry point for saving a captured lead from desktop, Android or iOS,
// online or from the offline queue.
//
// Guarantees
//  * Idempotent: the client's submission_id is the idempotency key. Retries
//    return the first result and never create a second lead.
//  * Booth, event, exhibitor and role are derived on the server from the
//    caller's memberships. Client-supplied ids are only hints.
//  * Duplicates: visitor id → email → phone match updates the existing lead
//    and records a repeat scan. A similar name/company only asks for review.
//  * Consent is stored per type with method, text version and timestamp.
//
// Response status codes
//   200 { status: "created" | "updated" | "needs_review" }
//   422 { status: "rejected", error }   permanent: show in "needs attention"
//   401/403                              sign-in or permission problem
//   5xx                                  temporary: the client retries later
import { serve, json, adminClient, requireUser, requireBoothAccess, checkDevice, isUuid, HttpError } from "../_shared/common.ts";
import { resolveBadge } from "../_shared/badge.ts";
import { cleanContact, cleanText, scoreLead, DEFAULT_SCORING } from "../_shared/lead-core.js";

const SOURCES = ["qr", "card", "nfc", "manual", "kiosk"];
const PLATFORMS = ["web", "android", "ios"];
const CONSENT_TYPES = ["data_collection", "email_marketing", "promotional", "data_sharing", "whatsapp"];
const ATTACH_TYPES = ["card_front", "card_back", "voice_note", "document"];
const PRIORITIES = ["hot", "warm", "cold"];

// deno-lint-ignore no-explicit-any
type Any = any;

serve(async (req, body: Any) => {
  const user = await requireUser(req);
  const db = adminClient();

  const submissionId = body.submission_id;
  if (!isUuid(submissionId)) throw new HttpError(400, "invalid_submission_id");

  // ---------- 1. idempotency ----------
  const { data: prior } = await db.from("lc_sync_submissions").select("*").eq("submission_id", submissionId).maybeSingle();
  if (prior) {
    if (prior.user_id !== user.id) throw new HttpError(409, "submission_id_conflict");
    const decided = body.duplicate_decision && prior.status === "needs_review";
    if (!decided && ["processed", "rejected", "needs_review"].includes(prior.status)) {
      return json(req, { ...(prior.result ?? {}), replayed: true }, prior.status === "rejected" ? 422 : 200);
    }
    // a previous attempt crashed after inserting the lead: finish it instead of inserting again
    const { data: already } = await db.from("lc_leads")
      .select("id, lead_code, full_name, company_name, priority, lead_score, status")
      .eq("submission_id", submissionId).maybeSingle();
    if (already) {
      const result = { status: "created", lead: already, replayed: true, message: "Lead saved" };
      await db.from("lc_sync_submissions").update({ status: "processed", result, lead_id: already.id,
        processed_at: new Date().toISOString() }).eq("submission_id", submissionId);
      return json(req, result);
    }
  } else {
    const { error } = await db.from("lc_sync_submissions").insert({
      submission_id: submissionId, user_id: user.id, payload_type: "lead", status: "received",
    });
    if (error && error.code === "23505") {
      // a parallel retry is processing the same submission
      return json(req, { status: "in_progress", message: "Already processing, try again shortly" }, 409);
    }
    if (error) throw error;
  }

  const finish = async (status: string, result: Any, leadId: string | null, httpStatus = 200, errorCode?: string) => {
    await db.from("lc_sync_submissions").update({
      status, result, lead_id: leadId, error_code: errorCode ?? null,
      processed_at: new Date().toISOString(),
    }).eq("submission_id", submissionId);
    return json(req, result, httpStatus);
  };
  const reject = (code: string, message: string) =>
    finish("rejected", { status: "rejected", error: code, message }, null, 422, code);

  // ---------- 2. who and where ----------
  let booth;
  try {
    booth = await requireBoothAccess(req, String(body.booth_id ?? ""));
  } catch (e) {
    if (e instanceof HttpError && e.status === 403) return reject(e.code, "You can no longer capture leads for this booth.");
    throw e;
  }
  const deviceId = isUuid(body.device_id) ? body.device_id : null;
  try { await checkDevice(db, deviceId, user.id); }
  catch (e) { if (e instanceof HttpError) return reject(e.code, "This device was signed out by your exhibitor admin."); throw e; }

  await db.from("lc_sync_submissions").update({ booth_id: booth.booth_id, device_id: deviceId }).eq("submission_id", submissionId);

  const source = SOURCES.includes(body.source) ? body.source : null;
  if (!source) return reject("invalid_source", "Unknown capture source.");
  const platform = PLATFORMS.includes(body.platform) ? body.platform : "web";
  const settings: Any = booth.event_settings ?? {};
  const countryCode = String(settings.default_country_code ?? "").replace(/\D/g, "");

  const capturedAtRaw = Date.parse(body.captured_at ?? "");
  const now = Date.now();
  // accept client time within the event window: up to 14 days back, 5 minutes ahead
  const capturedAt = Number.isFinite(capturedAtRaw) && capturedAtRaw <= now + 300_000 && capturedAtRaw >= now - 14 * 864e5
    ? new Date(capturedAtRaw).toISOString() : new Date(now).toISOString();

  // ---------- 3. badge → visitor (server-side, never trust a client visitor_id) ----------
  let visitorId: string | null = null;
  let badgeContact: Any = null;
  let payloadHash: string | null = null;
  let badgeShared = false;
  if (typeof body.badge_payload === "string" && body.badge_payload) {
    if (body.badge_payload.length > 4000) return reject("invalid_payload", "QR content is too long.");
    const r = await resolveBadge(db, booth.event_id, body.badge_payload);
    payloadHash = r.payload_hash;
    if (r.kind === "invalid_signature") return reject("invalid_badge_signature", "Badge signature is invalid.");
    if (r.kind === "booth_join") return reject("not_a_badge", "That QR is a booth login code.");
    if (r.kind === "visitor") { visitorId = r.visitor_id!; badgeContact = r.contact ?? null; badgeShared = !!r.consent_shared; }
    if (r.kind === "contact_card") badgeContact = r.contact;
  }

  // Staff edits win over badge data; badge data fills gaps
  const merged: Any = { ...(badgeContact ?? {}) };
  for (const [k, v] of Object.entries(body.contact ?? {})) if (v !== null && v !== undefined && String(v).trim() !== "") merged[k] = v;
  const contact = cleanContact(merged, countryCode);

  // Any scanned QR counts as a lead (details can be added later); otherwise need name, email or phone.
  if (!visitorId && !payloadHash && !contact.full_name && !contact.normalized_email && !contact.normalized_phone) {
    return reject("empty_lead", "Add at least a name, email or phone.");
  }
  if (contact.email && !contact.normalized_email) return reject("invalid_email", "Email address looks invalid.");

  // ---------- 4. consent ----------
  const consents: Any[] = Array.isArray(body.consents) ? body.consents : [];
  const cleanConsents = consents
    .filter((c) => CONSENT_TYPES.includes(c?.consent_type) && ["granted", "denied"].includes(c?.consent_status))
    .slice(0, 10)
    .map((c) => ({
      consent_type: c.consent_type, consent_status: c.consent_status,
      collection_method: cleanText(c.collection_method, 60) ?? "verbal_at_booth",
      consent_text_version: cleanText(c.consent_text_version, 40) ?? (settings.consent_text_version ?? null),
      recorded_by: user.id, recorded_at: capturedAt,
    }));
  if (badgeShared && !cleanConsents.some((c) => c.consent_type === "data_sharing")) {
    cleanConsents.push({ consent_type: "data_sharing", consent_status: "granted", collection_method: "badge_registration",
      consent_text_version: settings.consent_text_version ?? null, recorded_by: user.id, recorded_at: capturedAt });
  }
  const requireConsent = settings.require_capture_consent !== false; // default ON
  const hasCollection = badgeShared || cleanConsents.some((c) => c.consent_type === "data_collection" && c.consent_status === "granted");
  if (requireConsent && !hasCollection) {
    return reject("consent_required", "Confirm the visitor agreed to share their details.");
  }

  // ---------- 5. qualification + score ----------
  const qIn: Any = body.qualification ?? {};
  const qualification = {
    product_interest: Array.isArray(qIn.product_interest) ? qIn.product_interest.slice(0, 20).map((x: Any) => cleanText(x, 80)).filter(Boolean) : [],
    purchase_intention: cleanText(qIn.purchase_intention, 40),
    budget: cleanText(qIn.budget, 80),
    budget_confirmed: qIn.budget_confirmed === true,
    timeline: cleanText(qIn.timeline, 40),
    decision_maker: qIn.decision_maker === true,
    competitors: cleanText(qIn.competitors, 300),
    answers: typeof qIn.answers === "object" && qIn.answers ? qIn.answers : {},
  };
  const { data: questions } = await db.from("lc_questions").select("id, type, score_rules")
    .eq("company_id", booth.company_id).eq("active", true);
  const rules = { ...DEFAULT_SCORING, ...((booth.company_settings as Any)?.scoring ?? {}) };
  const scored = scoreLead(qualification, questions ?? [], rules);
  const priority = PRIORITIES.includes(body.priority) ? body.priority : scored.priority;
  const note = cleanText(body.note, 5000);

  // ---------- 6. duplicates ----------
  let targetLeadId: string | null = null;
  let matchType: string | null = null;
  const decision = body.duplicate_decision ?? null;

  if (decision?.action === "link" && isUuid(decision.lead_id)) {
    const { data: l } = await db.from("lc_leads").select("id")
      .eq("id", decision.lead_id).eq("event_id", booth.event_id).eq("company_id", booth.company_id).maybeSingle();
    if (!l) return reject("invalid_link_target", "The selected existing lead was not found.");
    targetLeadId = l.id; matchType = "manual_link";
  } else {
    const { data: dups, error } = await db.rpc("lc_find_duplicates", {
      p_event: booth.event_id, p_company: booth.company_id, p_visitor: visitorId,
      p_email: contact.normalized_email, p_phone: contact.normalized_phone,
      p_name: contact.full_name, p_org: contact.company_name,
    });
    if (error) throw error;
    const exact = (dups ?? []).find((d: Any) => d.match_type !== "similar_name");
    if (exact) { targetLeadId = exact.lead_id; matchType = exact.match_type; }
    else if (decision?.action !== "create_new") {
      const similar = (dups ?? []).filter((d: Any) => d.match_type === "similar_name" && d.similarity >= 0.45);
      if (similar.length) {
        const { data: cands } = await db.from("lc_leads")
          .select("id, lead_code, full_name, company_name, email, phone, created_at")
          .in("id", similar.map((d: Any) => d.lead_id));
        return finish("needs_review", {
          status: "needs_review",
          message: "A lead with a similar name already exists. Link to it or save as new.",
          candidates: cands ?? [],
        }, null);
      }
    }
  }

  // ---------- 7. write ----------
  let leadId: string;
  let outcome: "created" | "updated";

  const leadRow: Any = {
    event_id: booth.event_id, company_id: booth.company_id, booth_id: booth.booth_id,
    visitor_id: visitorId,
    ...stripNormalized(contact),
    normalized_phone: contact.normalized_phone,
    source, priority, lead_score: scored.score, qualification,
    submission_id: submissionId, capture_device_id: deviceId,
    captured_offline: body.captured_offline === true,
    client_captured_at: capturedAt, first_captured_at: capturedAt, last_activity_at: new Date().toISOString(),
    created_by: user.id,
  };

  if (!targetLeadId) {
    const { data: ins, error } = await db.from("lc_leads").insert(leadRow).select("id").single();
    if (error?.code === "23505" && visitorId) {
      // lost a race with another scan of the same visitor: treat as repeat
      const { data: l } = await db.from("lc_leads").select("id").eq("event_id", booth.event_id)
        .eq("company_id", booth.company_id).eq("visitor_id", visitorId).is("archived_at", null).single();
      targetLeadId = l!.id; matchType = "visitor";
    } else if (error) throw error;
    else { leadId = ins!.id; outcome = "created"; }
  }

  if (targetLeadId) {
    leadId = targetLeadId; outcome = "updated";
    const { data: cur } = await db.from("lc_leads").select("*").eq("id", targetLeadId).single();
    const patch: Any = { last_activity_at: new Date().toISOString() };
    // fill only empty fields — never overwrite data the team already has
    for (const k of ["full_name", "company_name", "job_title", "email", "phone", "website", "country", "address"]) {
      if (!cur[k] && (contact as Any)[k]) patch[k] = (contact as Any)[k];
    }
    if (!cur.normalized_phone && contact.normalized_phone) patch.normalized_phone = contact.normalized_phone;
    if (!cur.visitor_id && visitorId) patch.visitor_id = visitorId;
    const rank = { cold: 0, warm: 1, hot: 2 } as Record<string, number>;
    if (rank[priority] > rank[cur.priority]) patch.priority = priority;
    if (scored.score > cur.lead_score) patch.lead_score = scored.score;
    patch.qualification = mergeQualification(cur.qualification ?? {}, qualification);
    const { error } = await db.from("lc_leads").update(patch).eq("id", targetLeadId);
    if (error) throw error;
  }

  const scanStatus = outcome! === "created" ? "new_lead" : matchType === "manual_link" ? "linked" : "repeat";
  const children: Promise<Any>[] = [
    db.from("lc_lead_scans").insert({
      event_id: booth.event_id, company_id: booth.company_id, booth_id: booth.booth_id, lead_id: leadId!,
      scan_method: source, scanner_user_id: user.id, device_id: deviceId, platform,
      scan_status: scanStatus, source_reference: visitorId ? `visitor:${visitorId}` : null,
      raw_payload_hash: payloadHash, captured_at: capturedAt,
    }),
    db.from("lc_lead_activities").insert({
      lead_id: leadId!, activity_type: outcome! === "created" ? "capture" : "rescan",
      description: outcome! === "created" ? `Captured by ${source} at booth ${booth.booth_number}`
        : `Scanned again at booth ${booth.booth_number} (${matchType})`,
      metadata: { source, platform, booth_id: booth.booth_id, offline: body.captured_offline === true },
      performed_by: user.id, activity_date: capturedAt,
    }),
  ];
  if (note) children.push(db.from("lc_lead_notes").insert({ lead_id: leadId!, author_user_id: user.id, note }));
  if (cleanConsents.length) children.push(db.from("lc_lead_consents").insert(cleanConsents.map((c) => ({ ...c, lead_id: leadId! }))));

  const retentionDays = Number(settings.retention_days_card_images ?? 0);
  const attachments = (Array.isArray(body.attachments) ? body.attachments : []).slice(0, 6)
    .filter((a: Any) => typeof a?.storage_path === "string"
      && a.storage_path.startsWith(`${booth.company_id}/${submissionId}/`)
      && !a.storage_path.includes("..")
      && ATTACH_TYPES.includes(a.attachment_type))
    .map((a: Any) => ({
      lead_id: leadId!, attachment_type: a.attachment_type, storage_path: a.storage_path,
      file_type: cleanText(a.file_type, 60), file_size: Number(a.file_size) || null,
      upload_status: a.upload_status === "pending" ? "pending" : "uploaded", uploaded_by: user.id,
      delete_after: retentionDays > 0 ? new Date(now + retentionDays * 864e5).toISOString() : null,
    }));
  if (attachments.length) children.push(db.from("lc_lead_attachments").insert(attachments));

  const results = await Promise.all(children);
  const failed = results.find((r) => r.error);
  if (failed) throw failed.error;

  if (deviceId) await db.from("lc_devices").update({ last_sync_at: new Date().toISOString() }).eq("id", deviceId);

  const { data: lead } = await db.from("lc_leads")
    .select("id, lead_code, full_name, company_name, priority, lead_score, status").eq("id", leadId!).single();

  return finish("processed", {
    status: outcome!,
    match_type: matchType,
    lead,
    booth: { id: booth.booth_id, number: booth.booth_number, company: booth.company_name },
    message: outcome! === "created" ? "Lead saved" : "Already a lead — scan added to the existing record",
  }, leadId!);
});

function stripNormalized(c: Any) {
  const { normalized_email: _e, normalized_phone: _p, ...rest } = c;
  return rest;
}

function mergeQualification(a: Any, b: Any) {
  const out: Any = { ...a };
  for (const [k, v] of Object.entries(b)) {
    if (k === "product_interest") out[k] = [...new Set([...(a[k] ?? []), ...((v as Any[]) ?? [])])];
    else if (k === "answers") out[k] = { ...(a.answers ?? {}), ...(v as Any) };
    else if (v !== null && v !== "" && v !== false) out[k] = v;
  }
  return out;
}
