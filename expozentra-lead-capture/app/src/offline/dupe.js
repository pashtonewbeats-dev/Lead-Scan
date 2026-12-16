// No duplicate leads (database/142).
// Before a capture becomes a lead, look for the company's existing lead: the same scanned code (any QR or barcode),
// the same registered visitor, the same email or the same phone.
//   * nothing new compared with that lead  -> nothing is created
//   * something new                         -> the person is asked "Update this lead?" and only what they tick is changed
import { supabase } from "../lib/supabase.js";
import { normalizePhone } from "@shared/lead-core.js";
import * as store from "./store.js";

export const FIELDS = ["full_name", "company_name", "job_title", "email", "phone", "website", "country", "address"];

function norm(k, v, cc) {
  if (v == null) return "";
  const s = String(v).trim();
  if (!s) return "";
  if (k === "email") return s.toLowerCase();
  if (k === "phone") return normalizePhone(s, cc) || s.replace(/\D/g, "");
  if (k === "website") return s.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/+$/, "");
  return s.toLowerCase().replace(/\s+/g, " ");
}
const sameValue = (a, b) => JSON.stringify(Array.isArray(a) ? [...a].map(String).sort() : a ?? null)
  === JSON.stringify(Array.isArray(b) ? [...b].map(String).sort() : b ?? null);
const empty = (v) => v == null || v === "" || (Array.isArray(v) && !v.length);

/**
 * The company's existing lead for this capture.
 * Returns the lead, null when there is none, or undefined when it cannot be checked now (offline, older database);
 * then the check runs again when the capture is sent.
 */
export async function lookupExisting({ boothId, payload = null, visitorId = null, email = null, phone = null, cc = "" }) {
  if (!navigator.onLine || !boothId) return undefined;
  if (!payload && !visitorId && !email && !phone) return null;
  const { data, error } = await supabase.rpc("lc_scan_lookup", {
    p_booth: boothId, p_payload: payload || null, p_visitor: visitorId || null,
    p_email: email || null, p_phone: phone ? normalizePhone(phone, cc) || null : null,
  });
  if (error) {
    if (/no_access|not_allowed/.test(error.message)) throw error;   // the company lost access: stop
    return undefined;                                                // database/142 not installed or network trouble
  }
  return data ?? null;
}

/** The same check for a capture that is still on this device (not sent yet). */
export async function findQueued(d, { exceptId = null, cc = "" } = {}) {
  const email = norm("email", d.contact?.email), phone = norm("phone", d.contact?.phone, cc);
  const items = await store.listItems((r) => r.id !== exceptId && r.status !== "synced");
  return items.find((r) => {
    const x = r.data ?? {};
    return (d.badge_payload && x.badge_payload === d.badge_payload)
      || (email && norm("email", x.contact?.email) === email)
      || (phone && norm("phone", x.contact?.phone, cc) === phone);
  }) ?? null;
}

/** A capture still on the device, shaped like a lead from lc_scan_lookup (so the same comparison works). */
export function queuedAsLead(item) {
  const x = item.data ?? {};
  return { ...(x.contact ?? {}), id: null, queue_id: item.id, lead_code: null, match: "device", can_update: true,
    priority: x.priority ?? null, answers: x.qualification?.answers ?? {}, notes: x.note ? [x.note] : [] };
}

/**
 * What this capture adds to the existing lead.
 * labels: { question id: label } for the answers.
 */
export function diffLead(ex, d, { cc = "", labels = {} } = {}) {
  if (!ex || ex.can_update === false) return [];
  const out = [];
  for (const k of FIELDS) {
    const nv = d.contact?.[k];
    if (empty(nv)) continue;
    if (norm(k, nv, cc) !== norm(k, ex[k], cc)) out.push({ kind: "field", key: k, old: ex[k] ?? "", value: String(nv).trim() });
  }
  // note lines the lead does not have yet
  const known = (ex.notes ?? []).join("\n").toLowerCase();
  const lines = String(d.note ?? "").split("\n").map((s) => s.trim()).filter((s) => s && !known.includes(s.toLowerCase()));
  if (lines.length) out.push({ kind: "note", key: "note", old: "", value: lines.join("\n") });
  // a rating the person chose (not the automatic one)
  if (d.priority && d.priority_chosen && d.priority !== ex.priority) out.push({ kind: "priority", key: "priority", old: ex.priority ?? "", value: d.priority });
  // answers that are new or different
  for (const [k, v] of Object.entries(d.qualification?.answers ?? {})) {
    if (empty(v) || sameValue(v, ex.answers?.[k])) continue;
    out.push({ kind: "answer", key: k, label: labels[k] ?? d.qualification?.answer_labels?.[k] ?? k, old: ex.answers?.[k] ?? "", value: v });
  }
  if (d.follow_up?.due_at) out.push({ kind: "follow_up", key: "follow_up", old: "", value: d.follow_up.title, due: d.follow_up.due_at });
  return out;
}

/** Apply the changes the person ticked to the lead on the server. d = the capture (draft or queue data). */
export async function applyUpdate(ex, changes, d, { cc = "" } = {}) {
  const fields = {};
  for (const c of changes.filter((c) => c.kind === "field")) {
    fields[c.key] = c.value;
    if (c.key === "phone") fields.normalized_phone = normalizePhone(c.value, cc);
  }
  const note = changes.find((c) => c.kind === "note")?.value ?? null;
  const prio = changes.find((c) => c.kind === "priority")?.value ?? null;
  const { data: lead, error } = await supabase.rpc("lc_apply_scan_update", {
    p_lead: ex.id, p_fields: fields, p_note: note, p_priority: prio, p_source: d.source ?? null,
    p_payload: d.badge_payload ?? null, p_device: d.device_id ?? null,
  });
  if (error) throw error;

  const answers = changes.filter((c) => c.kind === "answer");
  if (answers.length) {
    // photo / voice / signature answers: upload their files first
    for (const f of d.files ?? []) {
      const key = String(f.attachment_type).replace(/^answer_/, "");
      if (!String(f.attachment_type).startsWith("answer_") || !answers.some((a) => a.key === key) || f.uploaded) continue;
      const blob = await store.getFile(f.file_id);
      if (!blob) continue;
      const up = await supabase.storage.from("lead-files").upload(f.storage_path, blob, { contentType: f.content_type || blob.type, upsert: false });
      if (up.error && !/exist|duplicate/i.test(up.error.message)) throw up.error;
      f.uploaded = true;
    }
    const { error: e2 } = await supabase.rpc("lc_save_answers", {
      p_lead: ex.id,
      p_answers: Object.fromEntries(answers.map((a) => [a.key, a.value])),
      p_labels: Object.fromEntries(answers.map((a) => [a.key, a.label])),
      p_priority: null, p_score: null,
      p_needs_details: !!ex.needs_details && d.qualification?.needs_details !== false,
      p_extra: d.qualification?.answer_media ? { answer_media: d.qualification.answer_media } : null,
    });
    if (e2) throw e2;
  }
  const fu = changes.find((c) => c.kind === "follow_up");
  if (fu) {
    const { data: s } = await supabase.auth.getSession();
    const uid = s.session?.user?.id;
    await supabase.from("lc_lead_tasks").insert({ lead_id: ex.id, task_title: fu.value || "Follow up", due_date: fu.due, assigned_user_id: uid, created_by: uid });
  }
  return lead ?? { id: ex.id, lead_code: ex.lead_code, full_name: ex.full_name, company_name: ex.company_name };
}

/** Merge the ticked changes into a capture that is still on the device (offline). */
export function mergeIntoQueued(x, changes, d) {
  const data = { contact: { ...(x.contact ?? {}) }, qualification: { ...(x.qualification ?? {}), answers: { ...(x.qualification?.answers ?? {}) } } };
  for (const c of changes) {
    if (c.kind === "field") data.contact[c.key] = c.value;
    if (c.kind === "note") data.note = [x.note, c.value].filter(Boolean).join("\n");
    if (c.kind === "priority") { data.priority = c.value; data.priority_chosen = true; }
    if (c.kind === "answer") data.qualification.answers[c.key] = c.value;
    if (c.kind === "follow_up") data.follow_up = d.follow_up;
  }
  // photo / voice / signature files of the new answers go with the capture
  const keys = new Set(changes.filter((c) => c.kind === "answer").map((c) => `answer_${c.key}`));
  const add = (d.files ?? []).filter((f) => keys.has(f.attachment_type));
  if (add.length) data.files = [...(x.files ?? []).filter((f) => !keys.has(f.attachment_type)), ...add];
  return data;
}
