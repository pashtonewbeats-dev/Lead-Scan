// Offline-first sync engine. Every capture is written locally first, then sent.
// The submission_id (UUID) makes retries safe: the server returns the first
// result for a repeated submission instead of creating a second lead.
import { supabase, callFunction, ApiError } from "../lib/supabase.js";
import { isOnline, onConnectivityChange, isNative } from "../lib/platform.js";
import * as store from "./store.js";

export const events = new EventTarget();
const emit = (type, detail) => events.dispatchEvent(new CustomEvent(type, { detail }));

let running = false;
let timer;

/** Save a capture locally and try to send it right away. */
export async function enqueue(data, { status = "pending" } = {}) {
  const now = new Date().toISOString();
  const item = {
    id: data.submission_id, status, created_at: now, updated_at: now,
    attempts: 0, next_retry_at: null, last_error: null, data,
  };
  await store.putItem(item);
  emit("changed");
  if (status === "pending") processQueue();
  return item;
}

export async function updateItem(id, patch) {
  const item = await store.getItem(id);
  if (!item) return null;
  const next = { ...item, ...patch, data: { ...item.data, ...(patch.data ?? {}) }, updated_at: new Date().toISOString() };
  await store.putItem(next);
  emit("changed");
  return next;
}

export async function pendingCount() {
  const c = await store.countByStatus();
  return {
    pending: (c.pending ?? 0) + (c.syncing ?? 0),
    attention: (c.needs_review ?? 0) + (c.failed ?? 0) + (c.awaiting_card_review ?? 0),
    synced: c.synced ?? 0,
  };
}

async function uploadFiles(item) {
  const files = item.data.files ?? [];
  let changed = false;
  for (const f of files) {
    if (f.uploaded) continue;
    const blob = await store.getFile(f.file_id);
    if (!blob) { f.missing = true; continue; }
    const { error } = await supabase.storage.from("lead-files").upload(f.storage_path, blob, {
      contentType: f.content_type || blob.type, upsert: false,
    });
    // "already exists" means a previous attempt uploaded it
    if (error && !/exist|duplicate/i.test(error.message)) {
      throw new ApiError(error.statusCode ? Number(error.statusCode) : 0, "upload_failed", error.message);
    }
    f.uploaded = true; changed = true;
  }
  if (changed) await updateItem(item.id, { data: { files } });
  return files.filter((f) => f.uploaded).map((f) => ({
    storage_path: f.storage_path, attachment_type: f.attachment_type, file_type: f.content_type, file_size: f.size,
  }));
}

async function sendOne(item) {
  await updateItem(item.id, { status: "syncing" });
  const d = item.data;
  const attachments = await uploadFiles(item);
  const payload = {
    submission_id: d.submission_id,
    booth_id: d.booth_id,
    device_id: d.device_id,
    platform: d.platform,
    source: d.source,
    captured_at: d.captured_at,
    captured_offline: d.captured_offline,
    badge_payload: d.badge_payload ?? null,
    contact: d.contact,
    qualification: d.qualification,
    priority: d.priority ?? null,
    lead_score: d.lead_score ?? null,
    note: d.note ?? null,
    consents: d.consents ?? [],
    attachments,
    duplicate_decision: d.duplicate_decision ?? null,
  };
  const res = await callFunction("submit-lead", payload);

  if (res.status === "needs_review") {
    await updateItem(item.id, { status: "needs_review", last_error: res.message, data: { candidates: res.candidates ?? [] } });
    emit("needs_review", { id: item.id, res });
    return;
  }
  if (res.status === "in_progress") throw new ApiError(409, "in_progress", res.message, res);

  // The form's answers, score and "needs details" are stored exactly as captured (database/140 lc_save_answers),
  // whatever the server's own scoring did. A new lead only: an extra scan of an existing lead keeps that lead's answers.
  const leadId = res.lead?.id ?? res.lead_id;
  const q = d.qualification ?? {};
  if (leadId && q.answers && res.status !== "updated") {
    const { error } = await supabase.rpc("lc_save_answers", {
      p_lead: leadId, p_answers: q.answers, p_labels: q.answer_labels ?? null,
      p_priority: d.priority ?? null, p_score: q.form_score ?? null, p_needs_details: !!q.needs_details,
      p_extra: { form: q.form ?? null, capture_mode: q.capture_mode ?? null, form_score: q.form_score ?? null },
    });
    if (error && !/lc_save_answers|schema cache|could not find/i.test(error.message)) console.warn("answers not stored", error.message);
  }
  await updateItem(item.id, { status: "synced", last_error: null, data: { result: res } });
  for (const f of d.files ?? []) await store.deleteFile(f.file_id); // free space on the device
  emit("synced", { id: item.id, res });
}

/** Process everything that is due. Safe to call often. */
export async function processQueue() {
  if (running || !isOnline()) return;
  const { data } = await supabase.auth.getSession();
  if (!data.session) return;
  running = true;
  emit("sync_start");
  try {
    const now = Date.now();
    const due = await store.listItems((r) => r.status === "pending" || r.status === "syncing");
    for (const item of due.reverse()) { // oldest first
      if (item.next_retry_at && Date.parse(item.next_retry_at) > now) continue;
      try {
        await sendOne(item);
      } catch (e) {
        const err = e instanceof ApiError ? e : new ApiError(0, "unknown", String(e?.message ?? e));
        if (err.code === "device_revoked" || err.code === "device_unknown") {
          await store.wipeAll();
          await supabase.auth.signOut();
          emit("revoked");
          return;
        }
        if (err.status === 401) { await updateItem(item.id, { status: "pending" }); emit("auth_required"); return; }
        if (err.retryable) {
          const attempts = (item.attempts ?? 0) + 1;
          const backoff = Math.min(15 * 60_000, 2 ** attempts * 5000);
          await updateItem(item.id, {
            status: "pending", attempts, last_error: err.message,
            next_retry_at: new Date(Date.now() + backoff).toISOString(),
          });
          if (err.status === 0) break; // offline again, stop this round
        } else {
          await updateItem(item.id, { status: "failed", last_error: err.message, data: { error_code: err.code } });
          emit("failed", { id: item.id, error: err });
        }
      }
    }
    await store.pruneSynced();
    await setLastSync();
  } finally {
    running = false;
    emit("sync_end");
    emit("changed");
  }
}

async function setLastSync() { await store.setMeta("last_sync_at", new Date().toISOString()); }
export async function lastSyncAt() { return store.getMeta("last_sync_at"); }

/** Put a failed or reviewed item back in the queue. */
export async function retry(id, dataPatch = {}) {
  await updateItem(id, { status: "pending", attempts: 0, next_retry_at: null, last_error: null, data: dataPatch });
  processQueue();
}

export async function discard(id) {
  const item = await store.getItem(id);
  for (const f of item?.data?.files ?? []) await store.deleteFile(f.file_id);
  await store.deleteItem(id);
  emit("changed");
}

export function startAutoSync() {
  onConnectivityChange((online) => { emit("connectivity", online); if (online) processQueue(); });
  clearInterval(timer);
  timer = setInterval(processQueue, 60_000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) processQueue(); });
  if (isNative) {
    import("@capacitor/app").then(({ App }) => App.addListener("resume", processQueue));
  }
  processQueue();
}
