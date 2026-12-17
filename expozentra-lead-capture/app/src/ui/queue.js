// Sync tab: what is waiting on this device, what needs a person to decide.
import { state } from "../state.js";
import { callFunction } from "../lib/supabase.js";
import { supabase } from "../lib/supabase.js";
import * as sync from "../offline/sync.js";
import * as store from "../offline/store.js";
import { openReview } from "./scanner.js";
import { applyUpdate } from "../offline/dupe.js";
import { readCardFields } from "../lib/ai.js";
import { askUpdate } from "./update-dialog.js";
import { html, raw, $, toast, fmtDate } from "./dom.js";

const STATUS = {
  pending: ["Waiting to sync", "pending"],
  syncing: ["Syncing", "pending"],
  needs_review: ["Possible duplicate", "warn"],
  update_review: ["Already a lead – new info", "warn"],
  awaiting_card_review: ["Card to review", "warn"],
  failed: ["Needs attention", "error"],
  synced: ["Saved", "ok"],
};

export async function renderQueue(root) {
  const draw = async () => {
    const items = await store.listItems();
    const last = await sync.lastSyncAt();
    const attention = items.filter((i) => ["needs_review", "failed", "awaiting_card_review", "update_review"].includes(i.status));
    const waiting = items.filter((i) => ["pending", "syncing"].includes(i.status));
    const done = items.filter((i) => i.status === "synced").slice(0, 15);
    const el = $("#queue-root");
    if (!el) return;
    el.innerHTML = html`
      <div class="row between wrap gap">
        <p class="muted">${navigator.onLine ? "Online" : "Offline"} · last sync ${last ? fmtDate(last) : "never"}</p>
        <button class="btn" id="sync-now" ${navigator.onLine ? "" : "disabled"}>Sync now</button>
      </div>
      ${raw(section("Needs your decision", attention, true))}
      ${raw(section("Waiting to sync", waiting))}
      ${raw(section("Recently saved", done))}`;
    $("#sync-now").onclick = () => sync.processQueue();
  };

  root.innerHTML = '<section class="queue" id="queue-root"></section>';
  await draw();

  root.onclick = async (e) => {
    const btn = e.target.closest("[data-act]");
    if (!btn) return;
    const id = btn.dataset.id;
    const item = await store.getItem(id);
    if (!item) return;
    const act = btn.dataset.act;
    if (act === "retry") sync.retry(id);
    if (act === "discard" && confirm("Remove this capture from the device? It has not been saved to ExpoZentra.")) sync.discard(id);
    if (act === "new") sync.retry(id, { duplicate_decision: { action: "create_new" } });
    if (act === "link") sync.retry(id, { duplicate_decision: { action: "link", lead_id: btn.dataset.lead } });
    if (act === "edit") openFromQueue(item);
    if (act === "read-card") { await ocrItem(item, true); }
    if (act === "update") await reviewUpdate(item);
  };
  sync.events.addEventListener("changed", draw);
  return () => sync.events.removeEventListener("changed", draw);
}

function section(title, items, actions = false) {
  if (!items.length) return actions ? "" : html`<h3>${title}</h3><p class="muted">Nothing here.</p>`;
  return html`<h3>${title}</h3><ul class="queue-list">${raw(items.map((i) => row(i, actions)).join(""))}</ul>`;
}

function row(i, actions) {
  const d = i.data;
  const [label, cls] = STATUS[i.status] ?? [i.status, ""];
  const name = d.result?.lead?.full_name || d.contact?.full_name || (d.badge_payload ? "Badge scan" : d.source === "card" ? "Business card" : "Unnamed");
  const cand = (d.candidates ?? []).map((c) => html`<li><span><strong>${c.full_name ?? ""}</strong> · ${c.company_name ?? ""} · ${c.email ?? c.phone ?? ""} <span class="muted small">${c.lead_code}</span></span>
      <button class="btn small" data-act="link" data-id="${i.id}" data-lead="${c.id}">Same person — link</button></li>`).join("");
  return html`<li class="queue-item">
    <div class="row between wrap gap">
      <div><strong>${name}</strong> <span class="muted">${d.contact?.company_name ?? ""}</span>
        <div class="muted small">${d.source} · ${fmtDate(d.captured_at)}${d.captured_offline ? " · captured offline" : ""}</div></div>
      <span class="chip ${cls}">${label}</span>
    </div>
    ${raw(i.last_error ? html`<p class="small ${i.status === "failed" ? "error" : "muted"}">${i.last_error}</p>` : "")}
    ${raw(i.status === "needs_review" ? html`<ul class="cands">${raw(cand)}</ul>` : "")}
    ${raw(i.status === "update_review" ? html`<p class="small">${d.existing?.full_name ?? ""} ${d.existing?.lead_code ? "(" + d.existing.lead_code + ")" : ""} is already your lead. New: ${(d.changes ?? []).map((c) => c.label ?? c.key).join(", ")}</p>` : "")}
    ${raw(actions ? html`<div class="row gap wrap">
      ${raw(i.status === "needs_review" ? `<button class="btn small primary" data-act="new" data-id="${i.id}">Different person — save as new</button>` : "")}
      ${raw(i.status === "awaiting_card_review" && !d.ocr_done ? `<button class="btn small" data-act="read-card" data-id="${i.id}" ${navigator.onLine ? "" : "disabled"}>Read card now</button>` : "")}
      ${raw(i.status === "update_review" ? `<button class="btn small primary" data-act="update" data-id="${i.id}">Update the lead?</button>` : "")}
      ${raw(!["needs_review", "update_review"].includes(i.status) ? `<button class="btn small primary" data-act="edit" data-id="${i.id}">Review & save</button>` : "")}
      ${raw(i.status === "failed" ? `<button class="btn small" data-act="retry" data-id="${i.id}">Retry</button>` : "")}
      <button class="btn small danger" data-act="discard" data-id="${i.id}">Discard</button>
    </div>` : "")}
  </li>`;
}

/** "Already a lead – new info": ask, then update the lead (or leave it), and take the capture off the device. */
async function reviewUpdate(item) {
  const d = item.data;
  if (!navigator.onLine) return toast("Go online to update the lead.", "warn");
  const res = await askUpdate(d.existing, d.changes ?? []);
  if (res.action === "open") { location.hash = `#/lead?id=${d.existing.id}`; return; }
  try {
    let lead = d.existing;
    if (res.action === "update") lead = await applyUpdate(d.existing, res.changes, d, { cc: d.cc ?? "" });
    await sync.updateItem(item.id, { status: "synced", last_error: null,
      data: { result: { status: res.action === "update" ? "updated" : "unchanged", lead: { id: lead.id, lead_code: lead.lead_code, full_name: lead.full_name, company_name: lead.company_name } } } });
    for (const f of d.files ?? []) await store.deleteFile(f.file_id);
    toast(res.action === "update" ? "Lead updated" : "Not changed — no duplicate was created", "success");
  } catch (e) { toast(e.message, "error", 6000); }
}

async function openFromQueue(item) {
  const d = item.data;
  const front = (d.files ?? []).find((f) => f.attachment_type === "card_front");
  let preview = null;
  if (front) { const blob = await store.getFile(front.file_id); if (blob) preview = URL.createObjectURL(blob); }
  openReview({
    ...d,
    consents: d.consent_flags ?? {},
    preview,
    info: item.last_error ?? d.info,
    allow_later: item.status === "awaiting_card_review",
  }, { queueItemId: item.id });
}

/** Upload + OCR a card captured offline, so staff only need to confirm. */
async function ocrItem(item, verbose = false) {
  const d = item.data;
  const f = (d.files ?? []).find((x) => x.attachment_type === "card_front");
  if (!f) return;
  try {
    const blob = await store.getFile(f.file_id);
    if (!blob) return;
    if (!f.uploaded) {
      const { error } = await supabase.storage.from("lead-files").upload(f.storage_path, blob, { contentType: "image/jpeg", upsert: false });
      if (error && !/exist|duplicate/i.test(error.message)) throw new Error("Upload failed");
      f.uploaded = true;
    }
    const r = await readCardFields(d.booth_id, f.storage_path, { ai: !!d.ai_card });
    const contact = { ...(d.contact ?? {}) }, confidence = { ...(d.confidence ?? {}) };
    for (const [k, v] of Object.entries(r.fields ?? {})) {
      if (v.value && !contact[k]) contact[k] = v.value;
      confidence[k] = v.confidence;
    }
    await sync.updateItem(item.id, { data: { contact, confidence, files: d.files, ocr_done: true, info: "Card read. Check the fields and save." } });
    if (verbose) toast("Card read — tap Review & save", "success");
    return true;
  } catch (e) {
    if (verbose) toast(e.message, "error");
    return false;
  }
}

/** Called when the device comes back online: read every card captured offline. */
export async function runPendingCardOcr() {
  if (!navigator.onLine || !state.booth) return;
  const items = await store.listItems((r) => r.status === "awaiting_card_review" && !r.data?.auto_ocr);
  let n = 0;
  for (const it of items) if (!it.data.ocr_done && (await ocrItem(it))) n++;
  if (n) toast(`${n} business card${n > 1 ? "s" : ""} read — review them in the Sync tab`, "info", 5000);
}
