// Lead Scanner screen + capture form.
// Same code on desktop, Android and iOS; capture modules pick the right hardware.
//
// Two ways of working:
//  * Auto-save ON  (default): the camera stays open, every badge is saved at once and the visitor's details are looked up
//                             in the background. A live list shows each scan; tap one to add rating, answers and notes.
//  * Auto-save OFF:           every scan opens the capture form straight away; the details fill in while you look at it.
// Business cards: the photo is kept, the card is read in the background (also later, when the device comes back online).
import { state } from "../state.js";
import { callFunction, ApiError, supabase } from "../lib/supabase.js";
import { isNative, platform, feedback } from "../lib/platform.js";
import { scanNative, startWebcamScanner, scanImageFile, startNativeLive } from "../capture/qr.js";
import { listenForWedge } from "../capture/wedge.js";
import { takeCardPhotoNative, startWebcamCard, compress } from "../capture/card.js";
import { readOnce, nfcSupported } from "../capture/nfc.js";
import * as sync from "../offline/sync.js";
import * as store from "../offline/store.js";
import { parseContactPayload, BOOTH_JOIN_PREFIX, uuidv4, isValidEmail, normalizePhone } from "@shared/lead-core.js";
import { FB, builtInCopies } from "../form.js";
import { t, fieldLabel, fieldHelp, optionLabel, consentText } from "../i18n.js";
import { isMedia, mediaFieldHtml, bindMedia } from "./media.js";
import { html, raw, esc, $, toast, modal, fmtDate } from "./dom.js";
import { lookupExisting, findQueued, queuedAsLead, diffLead, applyUpdate, mergeIntoQueued } from "../offline/dupe.js";
import { askUpdate } from "./update-dialog.js";
import { aiOffered, readCardFields } from "../lib/ai.js";
import { readCard as readCardOnDevice } from "../capture/ocr.js";
import { icon } from "./icons.js";

const AUTO_KEY = "rapid_mode";            // stored under the old name, so the choice of earlier versions is kept
const REPEAT_MS = 90_000;                 // the same badge again within 90 s is a double scan, not a new visitor
const online = () => state.online ?? navigator.onLine;
const cc = () => state.booth?.event_settings?.default_country_code ?? "";
const fieldLabels = () => Object.fromEntries((state.form?.fields ?? []).filter((f) => f.kind !== "standard").map((f) => [f.id, f.label]));

// the scan session: what was scanned since the camera was opened (shown live, with the details as they arrive)
const session = { items: [], seen: new Map(), started: 0, paused: false };

export async function renderScanner(root, params = {}) {
  const b = state.booth;
  const saved = await store.getMeta(AUTO_KEY);
  const auto = saved !== false;                       // on unless switched off on this device
  const nfcOk = await nfcSupported();

  root.innerHTML = html`
  <section class="scanner">
    <div class="ctx-card" role="note">
      <div><span class="label">${t("scan.saving_to")}</span>
        <strong>${b.company_name}</strong> · ${t("common.booth")} ${b.booth_number}${b.booth_name ? " (" + b.booth_name + ")" : ""}</div>
      <div class="muted">${b.event_name} · ${state.user.email}</div>
    </div>

    <div class="auto-bar ${auto ? "on" : ""}">
      <label class="switch big"><input type="checkbox" id="auto" ${auto ? "checked" : ""}><span>${t("scan.auto")}</span></label>
      <p class="muted small">${auto ? t("scan.auto_on") : t("scan.auto_off")}</p>
    </div>

    <div class="capture-grid">
      <button class="capture-btn primary" id="cap-qr">${raw(icon("scan", 30))}<span>${t("scan.badge")}</span>
        <small>${isNative ? t("scan.badge_native") : t("scan.badge_web")}</small></button>
      <button class="capture-btn" id="cap-card">${raw(icon("card", 30))}<span>${t("scan.card")}</span>
        <small>${isNative ? t("scan.card_native") : t("scan.card_web")}</small></button>
      <button class="capture-btn" id="cap-nfc" ${nfcOk ? "" : "disabled"}>${raw(icon("nfc", 30))}<span>${t("scan.nfc")}</span>
        <small>${nfcOk ? (platform === "ios" ? t("scan.nfc_ios") : t("scan.nfc_hold")) : t("scan.nfc_none")}</small></button>
      <button class="capture-btn" id="cap-manual">${raw(icon("pen", 30))}<span>${t("scan.manual")}</span>
        <small>${t("scan.manual_sub")}</small></button>
    </div>

    <div id="webcam-area" class="webcam-area" hidden>
      <div class="scan-box" id="qr-cam"><div class="scan-flash" id="scan-flash"></div></div>
      <div class="row between wrap gap">
        <span class="muted" id="cam-status">${t("scan.hold")}</span>
        <div class="row gap"><button class="btn small" id="cam-torch" hidden>${t("scan.torch")}</button>
          <button class="btn" id="cam-stop">${t("scan.stop")}</button></div>
      </div>
    </div>

    <section class="session" id="session" hidden>
      <header class="row between"><h3 id="session-h"></h3><button class="btn small" id="session-clear">${t("scan.session_clear")}</button></header>
      <ul class="session-list" id="session-list"></ul>
    </section>

    <div class="scanner-status">
      ${raw(isNative ? "" : `<span class="chip ok" id="wedge-chip" title="USB and Bluetooth scanners type into this screen">${esc(t("scan.usb"))}</span>`)}
      <label class="btn small file-btn">${t("scan.from_image")}<input type="file" accept="image/*" id="qr-file" hidden></label>
    </div>

    <h3 class="recent-h">${t("scan.recent")}</h3>
    <ul class="recent" id="recent"></ul>
  </section>`;

  const isAuto = () => $("#auto")?.checked ?? auto;
  let cam = null;         // { stop(), torch?(), native? }
  let alive = true;

  const stopCamera = async () => {
    const c = cam; cam = null;
    if (!c) return;
    await c.stop?.();
    $("#webcam-area") && ($("#webcam-area").hidden = true);
    document.querySelector(".live-scan")?.remove();
    if (session.items.length) summary();
  };

  // one code from any reader (camera, USB / Bluetooth scanner, image)
  const handleCode = async (text) => {
    if (!text || !alive || session.paused) return;      // paused: the "update this lead?" question is open
    if (state.booth?.blocked) { toast(state.booth.blocked, "error", 6000); return; }
    text = String(text).trim();
    if (text.startsWith(BOOTH_JOIN_PREFIX)) { toast(t("scan.booth_code"), "warn"); return; }
    const last = session.seen.get(text) ?? 0;
    if (Date.now() - last < REPEAT_MS) { flash("dup"); feedback("warn"); return; }
    session.seen.set(text, Date.now());
    feedback("success");
    flash("ok");
    if (isAuto()) return autoBadge(text);
    await stopCamera();
    reviewBadge(text, { next: () => $("#cap-qr")?.click() });
  };

  const openCamera = async () => {
    if (cam) return;
    if (!session.started) session.started = Date.now();
    if (isNative) {
      // Android / iOS: camera stays open behind the app while scanning (only in auto-save; one-shot otherwise)
      if (isAuto()) {
        const overlay = liveOverlay(() => stopCamera());
        const live = await startNativeLive(handleCode, { onError: (m) => toast(m, "error", 6000) });
        if (live) {
          cam = { ...live, native: true };
          overlay.querySelector("[data-torch]").onclick = async (e) => { e.currentTarget.classList.toggle("on", await live.torch()); };
          drawSession();
          return;
        }
        overlay.remove();
      }
      // one badge at a time with the system scanner
      try {
        const text = await scanNative();
        if (text) await handleCode(text);
      } catch (e) { toast(e.message, "error"); }
      return;
    }
    $("#webcam-area").hidden = false;
    const stop = await startWebcamScanner($("#qr-cam"), handleCode,
      { continuous: true, onError: (m) => { toast(m, "error"); stopCamera(); } });
    cam = { stop };
    if (stop.hasTorch) { $("#cam-torch").hidden = false; $("#cam-torch").onclick = async (e) => e.target.classList.toggle("on", await stop.torch()); }
    $("#qr-cam").append(Object.assign(document.createElement("div"), { className: "scan-flash", id: "scan-flash" }));
  };

  $("#cap-qr").onclick = openCamera;
  $("#cam-stop").onclick = stopCamera;
  $("#qr-file").onchange = async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const code = await scanImageFile(f).catch(() => null);
    e.target.value = "";
    code ? handleCode(code) : toast(t("scan.no_code"), "warn");
  };
  $("#cap-card").onclick = async () => { await stopCamera(); captureCard({ auto: isAuto() }); };
  $("#cap-manual").onclick = async () => { await stopCamera(); openReview(newDraft("manual")); };
  $("#cap-nfc").onclick = async () => { await stopCamera(); captureNfc(); };
  // switching does not re-draw the screen (that used to leave the camera running and the USB scanner listening twice)
  $("#auto").onchange = async (e) => {
    await store.setMeta(AUTO_KEY, e.target.checked);
    $(".auto-bar").classList.toggle("on", e.target.checked);
    $(".auto-bar p").textContent = e.target.checked ? t("scan.auto_on") : t("scan.auto_off");
    if (cam && !e.target.checked && cam.native) stopCamera();
  };
  $("#session-clear").onclick = () => { session.items = []; session.seen.clear(); session.started = 0; drawSession(); };
  $("#session-list").addEventListener("click", onSessionClick);

  // USB and Bluetooth scanners type the code like a keyboard (also on phones)
  const stopWedge = listenForWedge(handleCode);

  if (params.action === "manual") {
    history.replaceState(null, "", "#/scan");
    setTimeout(() => openReview(newDraft("manual")), 0);
  }
  if (params.action === "scan") { history.replaceState(null, "", "#/scan"); setTimeout(openCamera, 0); }

  const refresh = () => { renderRecent($("#recent")); drawSession(); };
  refresh();
  sync.events.addEventListener("changed", refresh);

  return () => {
    alive = false;
    stopCamera();
    stopWedge?.();
    sync.events.removeEventListener("changed", refresh);
  };
}

// ---------------------------------------------------------------- the scan session (live list)
function flash(kind) {
  const f = document.getElementById("scan-flash") ?? document.querySelector(".live-scan .scan-flash");
  if (!f) return;
  f.className = `scan-flash ${kind}`;
  void f.offsetWidth;                                  // restart the animation
  f.classList.add("go");
  const tip = document.querySelector(".live-tip");
  if (tip && kind === "dup") { tip.textContent = t("scan.already"); setTimeout(() => { tip.textContent = t("scan.hold"); }, 1500); }
}

function liveOverlay(onStop) {
  document.querySelector(".live-scan")?.remove();
  const el = document.createElement("div");
  el.className = "live-scan";
  el.innerHTML = html`
    <div class="live-top"><button type="button" class="live-btn" data-stop aria-label="${t("scan.stop")}">✕</button>
      <strong id="live-count">${t("scan.session_n", { n: session.items.length })}</strong>
      <button type="button" class="live-btn" data-torch aria-label="${t("scan.torch")}">💡</button></div>
    <div class="live-frame"><div class="scan-flash"></div></div>
    <p class="live-tip">${t("scan.hold")}</p>
    <ul class="session-list live" id="live-list"></ul>`;
  document.body.append(el);
  el.querySelector("[data-stop]").onclick = onStop;
  el.querySelector("#live-list").addEventListener("click", async (e) => {
    if (e.target.closest("[data-act]")) { await onStop(); onSessionClick(e); }
  });
  return el;
}

function summary() {
  const n = session.items.length, hot = session.items.filter((x) => x.priority === "hot").length;
  const later = session.items.filter((x) => x.needs).length;
  toast(t("scan.summary", { n, hot, later }), "info", 5000);
}

async function drawSession() {
  const box = document.getElementById("session"), ul = document.getElementById("session-list"), live = document.getElementById("live-list");
  if (!box && !live) return;
  const items = await Promise.all(session.items.slice(0, 30).map(async (x) => ({ x, q: await store.getItem(x.id) })));
  const rows = items.map(({ x, q }) => {
    const d = q?.data ?? {};
    const name = d.result?.lead?.full_name || d.contact?.full_name || x.name;
    const co = d.result?.lead?.company_name || d.contact?.company_name || x.company || "";
    const st = x.state === "same" ? ["=", t("dup.st_same"), "warn"]
      : x.state === "updated" ? ["✓", t("dup.st_updated"), "ok"]
      : x.state === "kept" ? ["=", t("dup.st_kept"), "warn"]
      : x.state === "looking" ? ["…", t("scan.looking"), "pending"]
      : x.state === "reading" || (q?.status === "awaiting_card_review" && d.auto_ocr && !d.ocr_tried) ? ["…", t("scan.reading"), "pending"]
      : q?.status === "synced" ? (d.result?.status === "unchanged" ? ["=", t("dup.st_same"), "warn"] : d.result?.status === "updated" ? ["↺", t("scan.st_again"), "warn"] : ["✓", t("scan.st_saved"), "ok"])
      : q?.status === "update_review" ? ["!", t("dup.st_review"), "warn"]
      : q?.status === "needs_review" ? ["!", t("scan.st_dup"), "warn"]
      : q?.status === "failed" ? ["!", t("scan.st_failed"), "error"]
      : q?.status === "awaiting_card_review" ? ["!", t("scan.st_card"), "warn"]
      : online() ? ["…", t("scan.st_sending"), "pending"] : ["⏸", t("scan.st_offline"), "pending"];
    return html`<li class="sess-row" data-id="${x.id}">
      <span class="avatar ${x.priority ?? ""}">${initials(name || "?")}</span>
      <div class="sess-main"><strong>${name || t("scan.unknown_visitor")}</strong><span class="muted small">${x.code ? x.code + " · " : ""}${co}${co ? " · " : ""}${fmtDate(x.at)}</span></div>
      <span class="chip ${st[2]}" title="${st[1]}">${st[0]} ${st[1]}</span>
      <div class="sess-acts">
        <button type="button" class="icon-btn ${x.priority === "hot" ? "hot" : ""}" data-act="hot" aria-label="${t("prio.hot")}" title="${t("prio.hot")}">🔥</button>
        <button type="button" class="btn small" data-act="details">${t("scan.add_details")}</button>
        ${raw(Date.now() - x.at < 15000 && !["same", "updated", "kept"].includes(x.state) ? `<button type="button" class="btn small ghost" data-act="undo">${esc(t("scan.undo"))}</button>` : "")}
      </div></li>`;
  }).join("");
  if (box) { box.hidden = !session.items.length; ul.innerHTML = rows; document.getElementById("session-h").textContent = t("scan.session_n", { n: session.items.length }); }
  if (live) { live.innerHTML = rows.split("</li>").slice(0, 3).join("</li>") + (rows ? "</li>" : ""); }
  const lc = document.getElementById("live-count"); if (lc) lc.textContent = t("scan.session_n", { n: session.items.length });
}
const initials = (n) => String(n).trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase();

async function onSessionClick(e) {
  const btn = e.target.closest("[data-act]"); if (!btn) return;
  const id = btn.closest("[data-id]").dataset.id;
  const x = session.items.find((s) => s.id === id);
  const q = await store.getItem(x?.queueId ?? id);
  const leadId = q?.data?.result?.lead?.id ?? q?.data?.result?.lead_id ?? x?.leadId;
  if (btn.dataset.act === "hot") {
    x.priority = x.priority === "hot" ? null : "hot";
    if (q && q.status !== "synced") await sync.updateItem(q.id, { data: { priority: x.priority ?? q.data.priority, priority_chosen: true } });
    else if (leadId) {
      const { error } = await supabase.from("lc_leads").update({ priority: x.priority ?? "warm" }).eq("id", leadId);
      if (error) toast(error.message, "error");
    }
    feedback("success"); drawSession(); return;
  }
  if (btn.dataset.act === "undo") {
    if (q && !["synced", "syncing"].includes(q.status)) { await sync.discard(id); }
    else if (leadId) {
      const { error } = await supabase.rpc("lc_delete_leads", { p_ids: [leadId], p_reason: "undo scan" });
      if (error) return toast(t("scan.undo_failed"), "warn", 5000);
    }
    session.items = session.items.filter((s) => s.id !== id);
    toast(t("scan.undone"), "info"); drawSession(); return;
  }
  if (btn.dataset.act === "details") {
    if (q?.status === "update_review") { location.hash = "#/queue"; return; }
    if (q && !["synced", "syncing"].includes(q.status)) {
      const draft = { ...q.data, contact: { ...(q.data.contact ?? {}) }, consents: Object.fromEntries((q.data.consents ?? []).map((c) => [c.consent_type, c.consent_status === "granted"])) };
      return openReview(draft, { queueItemId: q.id, onSaved: () => { x.needs = false; drawSession(); } });
    }
    if (leadId) location.hash = `#/lead?id=${leadId}&details=1`;
  }
}

async function renderRecent(ul) {
  if (!ul) return;
  const items = (await store.listItems()).slice(0, 8);
  if (!items.length) { ul.innerHTML = `<li class="muted">${esc(t("scan.nothing_yet"))}</li>`; return; }
  const label = {
    pending: [t("scan.st_waiting"), "pending"], syncing: [t("scan.st_sending"), "pending"], synced: [t("scan.st_saved"), "ok"],
    needs_review: [t("scan.st_dup"), "warn"], failed: [t("scan.st_failed"), "error"], awaiting_card_review: [t("scan.st_card"), "warn"],
    update_review: [t("dup.st_review"), "warn"],
  };
  ul.innerHTML = items.map((it) => {
    const d = it.data;
    const name = d.result?.lead?.full_name || d.contact?.full_name || (d.badge_payload ? t("review.qr") : t("scan.unknown_visitor"));
    let [txt, cls] = label[it.status] ?? [it.status, ""];
    if (it.status === "synced" && d.result?.status === "unchanged") [txt, cls] = [t("dup.st_same"), "warn"];
    return html`<li><div><strong>${name}</strong> <span class="muted">${d.contact?.company_name ?? ""}</span></div>
      <div class="row gap"><span class="muted small">${fmtDate(d.captured_at)}</span><span class="chip ${cls}">${txt}</span></div></li>`;
  }).join("");
}

// =====================================================================
// Capture flows
// =====================================================================

export function newDraft(source) {
  return {
    submission_id: uuidv4(),
    source,
    device_id: state.deviceId ?? null,
    captured_at: new Date().toISOString(),
    contact: {},
    confidence: {},
    files: [],
    qualification: { product_interest: [], answers: {} },
    consents: {},
    priority: null,
    note: "",
    info: null,
    existing_lead: null,
  };
}

/** Accept any QR: keep whatever it holds on the lead so nothing is lost.
 *  A link goes into Website; any other code is noted as the badge code. */
function keepAnyQr(draft, text) {
  const s = String(text).trim();
  const shown = s.length > 120 ? s.slice(0, 120) + "…" : s;
  if (/^https?:\/\/\S+$/i.test(s)) {
    if (!draft.contact.website) draft.contact.website = s;
    return "Link from the QR added as Website. Add the visitor's name, email or phone.";
  }
  if (!draft.note.includes(shown)) draft.note = draft.note ? `${draft.note}\nBadge: ${shown}` : `Badge: ${shown}`;
  draft.info_warn = true;
  return "Not a registered badge for this event, so no visitor details were found. The code is kept on the lead; add the visitor's name, email or phone.";
}

/** The visitor behind a badge: vCard / MeCard in the QR itself, else the event's registration (resolve-badge). */
async function lookupBadge(text, timeoutMs = 6000) {
  const card = parseContactPayload(text);
  if (card) return { contact: card, kind: "card", message: "Contact read from the badge QR. Check the details before saving." };
  if (!online()) return { kind: "offline" };
  try {
    return await callFunction("resolve-badge", { booth_id: state.booth.booth_id, payload: text }, { timeoutMs });
  } catch (e) {
    return { kind: "error", retryable: e instanceof ApiError && e.retryable, message: e.message };
  }
}

/** Auto-save: save the badge at once (with whatever is known after a short look-up); the camera keeps scanning. */
async function autoBadge(text) {
  const draft = newDraft("qr");
  draft.badge_payload = text;
  draft.consents = { data_collection: true };
  draft.consent_method = "verbal_at_booth_rapid";
  const entry = { id: draft.submission_id, at: Date.now(), state: "looking", name: "", priority: null, needs: true };
  session.items.unshift(entry);
  drawSession();

  const r = await lookupBadge(text, 4000);
  if (r.kind === "invalid_signature") {
    session.items = session.items.filter((s) => s !== entry);
    feedback("warn"); toast(r.message, "error"); drawSession(); return;
  }
  if (r.contact) draft.contact = r.contact;
  if (r.visitor_id) draft.visitor_id = r.visitor_id;

  // already a lead of this company? nothing new -> nothing is created; something new -> ask
  const handled = await handleExisting(draft, entry);
  if (handled) return;
  if (r.kind === "unknown" || (!r.contact && !["visitor", "offline", "error"].includes(r.kind))) keepAnyQr(draft, text);
  if (r.kind === "offline" || r.kind === "error") draft.lookup_later = true;      // sync looks the visitor up when back online
  const qs = (state.form?.fields ?? []).filter((f) => f.kind !== "standard" && !f.hidden);
  draft.qualification = { ...draft.qualification, needs_details: qs.length > 0, capture_mode: "rapid" };
  entry.name = draft.contact.full_name ?? ""; entry.company = draft.contact.company_name ?? ""; entry.state = "saved";
  await saveDraft(draft);
  drawSession();
}

/**
 * Auto-save: is this badge already a lead (on the server, or waiting on this device)?
 * Returns true when it was dealt with here (nothing new, updated, or not updated); false = save it as a new capture.
 */
async function handleExisting(draft, entry) {
  let ex;
  try {
    ex = await lookupExisting({ boothId: state.booth.booth_id, payload: draft.badge_payload, visitorId: draft.visitor_id,
      email: draft.contact.email, phone: draft.contact.phone, cc: cc() });
  } catch (e) {
    session.items = session.items.filter((s) => s !== entry); drawSession();
    toast(accessText(e), "error", 6000); return true;
  }
  if (ex === null) { draft.dupe_checked = true; return false; }
  let queued = null;
  if (ex === undefined) {                       // offline: compare with what is waiting on this device
    queued = await findQueued(draft, { cc: cc() });
    if (!queued) return false;                  // checked again when it is sent
    ex = queuedAsLead(queued);
  }
  Object.assign(entry, { name: ex.full_name || draft.contact.full_name || "", company: ex.company_name || draft.contact.company_name || "",
    leadId: ex.id, code: ex.lead_code, queueId: queued?.id ?? null });
  const changes = diffLead(ex, draft, { cc: cc(), labels: fieldLabels() });
  if (!changes.length) {
    entry.state = "same"; feedback("warn"); drawSession();
    toast(ex.can_update === false ? t("dup.colleague", { code: ex.lead_code }) : t("dup.same", { name: entry.name || t("scan.unknown_visitor"), code: ex.lead_code || t("dup.on_device") }), "info", 3500);
    return true;
  }
  session.paused = true;
  const res = await askUpdate(ex, changes);
  session.paused = false;
  if (res.action === "update") {
    try {
      if (queued) await sync.updateItem(queued.id, { data: mergeIntoQueued(queued.data, res.changes, draft) });
      else await applyUpdate(ex, res.changes, draft, { cc: cc() });
      entry.state = "updated"; toast(t("dup.updated"), "success");
      for (const c of res.changes) { if (c.key === "full_name") entry.name = c.value; if (c.key === "company_name") entry.company = c.value; }
    } catch (e) { entry.state = "kept"; toast(accessText(e), "error", 6000); }
  } else {
    entry.state = "kept";
    if (res.action === "open" && ex.id) location.hash = `#/lead?id=${ex.id}`;
  }
  drawSession();
  return true;
}
const accessText = (e) => { const m = String(e?.message ?? e); const na = m.match(/no_access:[a-z_]+:\s*(.+)$/s); return na ? na[1] : m; };

/** Auto-save off: the form opens at once; the visitor's details fill in as soon as they are found. */
function reviewBadge(text, { next } = {}) {
  const draft = newDraft("qr");
  draft.badge_payload = text;
  const card = parseContactPayload(text);
  if (card) { draft.contact = card; draft.info = "Contact read from the badge QR. Check the details before saving."; }
  const pending = card ? null : lookupBadge(text).then(async (r) => {
    if (r.kind === "invalid_signature") return { error: r.message };
    if (r.kind === "offline" || r.kind === "error") { draft.lookup_later = true; return { info: t("scan.offline_badge"), warn: true }; }
    if (r.visitor_id) draft.visitor_id = r.visitor_id;
    const out = (r.kind === "unknown" || !r.contact) ? { info: keepAnyQr(draft, text), warn: true, note: draft.note } : { contact: r.contact, info: r.message };
    // already a lead? say so now; on Save only what is new is offered as an update
    const ex = await lookupExisting({ boothId: state.booth.booth_id, payload: text, visitorId: r.visitor_id, email: r.contact?.email, phone: r.contact?.phone, cc: cc() }).catch(() => undefined);
    if (ex) out.existing = ex;
    return out;
  });
  openReview(draft, { pending, pendingText: t("scan.looking"), next });
}

async function captureCard({ auto = false } = {}) {
  let blob = null;
  if (isNative) {
    try { blob = await takeCardPhotoNative(); } catch (e) { toast(e.message, "error"); }
    if (blob) await processCard(blob, { auto });
    return;
  }
  let cam = null;
  const m = modal(`
    <h2>${esc(t("scan.card"))}</h2>
    <div class="scan-box card" id="card-cam"><p class="muted">Starting camera…</p></div>
    <div class="row between wrap gap">
      <label class="btn file-btn">Upload photo<input type="file" accept="image/*" id="card-file" hidden></label>
      <div class="row gap"><button class="btn" data-close>${esc(t("common.cancel"))}</button>
      <button class="btn primary" id="card-shot">${esc(t("scan.capture"))}</button></div>
    </div>`, { onClose: () => cam?.stop() });
  cam = await startWebcamCard(m.el.querySelector("#card-cam"), {
    onError: (msg) => { m.el.querySelector("#card-cam").innerHTML = `<p class="muted">${esc(msg)}</p>`; },
  });
  m.el.querySelector("#card-shot").onclick = async () => {
    if (!cam) return toast("Camera not available — upload a photo.", "warn");
    const b = await cam.capture(); m.close(); processCard(b, { auto });
  };
  m.el.querySelector("#card-file").onchange = async (e) => {
    const f = e.target.files?.[0]; if (!f) return;
    m.close(); processCard(await compress(f), { auto });
  };
}

async function processCard(blob, { auto = false } = {}) {
  const draft = newDraft("card");
  const fileId = `${draft.submission_id}-front`;
  await store.putFile(fileId, blob);
  draft.files.push({
    file_id: fileId, attachment_type: "card_front", content_type: "image/jpeg", size: blob.size,
    storage_path: `${state.booth.exhibitor_id}/${draft.submission_id}/card_front.jpg`, uploaded: false,
  });
  feedback("success");

  if (auto) {
    // saved at once; the card is read in the background (now, or when the device is back online)
    draft.consents = { data_collection: true };
    draft.consent_method = "verbal_at_booth_rapid";
    draft.auto_ocr = true;
    draft.ai_card = aiOffered(state.booth);
    draft.qualification = { ...draft.qualification, needs_details: true, capture_mode: "rapid" };
    session.items.unshift({ id: draft.submission_id, at: Date.now(), state: "reading", name: "", priority: null, needs: true });
    await saveDraft(draft, { status: "awaiting_card_review" });
    session.items[0].state = "saved";
    drawSession();
    toast(online() ? t("scan.card_bg") : t("scan.card_offline"), "success", 3000);
    sync.processQueue();
    return;
  }
  draft.preview = URL.createObjectURL(blob);
  if (!online()) {
    draft.info = "Offline: the card photo is saved. Type the details now, or save it and it is read when you are back online.";
    draft.allow_later = true;
    return openReview(draft);
  }
  draft.allow_later = true;
  const pending = readCardOnline(draft, blob).then(() => ({ contact: draft.contact, confidence: draft.confidence, info: draft.info }))
    .catch((e) => ({ info: `${e.message} You can type the details instead.`, warn: true }));
  openReview(draft, { pending, pendingText: t("scan.reading") });
}

/** Upload the card image and run server OCR. Fills draft.contact + draft.confidence. */
export async function readCardOnline(draft, blob) {
  // free on-device reading (Tesseract) first; AI or the server reader is used only if it finds nothing or the AI is on
  if (!aiOffered(state.booth)) {
    try {
      const r = await readCardOnDevice(blob, cc());
      const found = Object.entries(r.fields ?? {}).filter(([, v]) => v.value);
      if (found.length) {
        for (const [k, v] of found) { if (!draft.contact[k]) draft.contact[k] = v.value; draft.confidence[k] = v.confidence; }
        draft.ocr_text = r.text;
        draft.info = "Card read on this device. Yellow fields need a second look.";
        return;
      }
    } catch (e) { console.warn("on-device card reading failed, using the server reader", e); }
  }
  const f = draft.files.find((x) => x.attachment_type === "card_front");
  if (!f.uploaded) {
    const { error } = await supabase.storage.from("lead-files").upload(f.storage_path, blob, { contentType: "image/jpeg", upsert: false });
    if (error && !/exist|duplicate/i.test(error.message)) throw new Error("Could not upload the card photo.");
    f.uploaded = true;
  }
  const r = await readCardFields(state.booth.booth_id, f.storage_path, { ai: aiOffered(state.booth) });
  for (const [k, v] of Object.entries(r.fields ?? {})) {
    if (v.value && !draft.contact[k]) draft.contact[k] = v.value;
    draft.confidence[k] = v.confidence;
  }
  draft.ocr_text = r.text;
  draft.info = r.source === "ai" ? "Card read with AI. Yellow fields need a second look." : "Card read. Yellow fields need a second look.";
}

async function captureNfc() {
  const r = readOnce();
  const m = modal(`<div class="center"><div class="nfc-pulse"></div><h2>${esc(t("scan.nfc"))}</h2>
    <p class="muted">${esc(platform === "ios" ? t("scan.nfc_ios") : t("scan.nfc_hold"))}</p>
    <button class="btn" data-close>${esc(t("common.cancel"))}</button></div>`, { onClose: () => r.cancel() });
  try {
    const res = await r.promise;
    m.close();
    feedback("success");
    const draft = newDraft("nfc");
    if (res.contact) { draft.contact = res.contact; draft.info = "Contact read from the NFC card."; }
    else if (res.url) { draft.contact.website = res.url; draft.info = "The card holds a link. Open it with the visitor and fill the details."; }
    else draft.info = "The card has no contact data. Please type the details.";
    openReview(draft);
  } catch (e) {
    m.close();
    toast(e.message, "warn");
  }
}

// =====================================================================
// The capture form: simple first (who, how hot, notes), the questions underneath.
// Built from the company's lead form (form.js, database/140).
// =====================================================================

const STD = {   // input type + autocomplete of the standard contact fields
  full_name: ["text", "name"], company_name: ["text", "organization"], job_title: ["text", "organization-title"],
  email: ["email", "email"], phone: ["tel", "tel"], website: ["url", "url"], country: ["text", "country-name"], address: ["text", "street-address"],
};
const MAIN_STD = ["full_name", "company_name", "email", "phone"];        // always in view; the others under "More details"
const MODE_KEY = "capture_mode";
const QUICK_NOTES = ["note.brochure", "note.price", "note.demo", "note.quote", "note.call", "note.meeting", "note.sample"];
const opts = (f) => (f.type === "yes_no" ? [{ value: "yes", label: t("common.yes") }, { value: "no", label: t("common.no") }] : f.options ?? []);

function questionHtml(f0, v, products) {
  // the field in the chosen language (labels, help, choices)
  const f = { ...f0, label: fieldLabel(f0), help: fieldHelp(f0), options: (f0.options ?? []).map((o, i) => ({ ...o, label: optionLabel(f0, i, o) })) };
  const name = `qa_${f.id}`, req = f.required ? '<i class="req">*</i>' : "", help = f.help ? html`<small class="muted">${f.help}</small>` : "";
  const cond = f.show_if?.field ? `data-showif="${esc(f.show_if.field)}" data-showin="${esc(JSON.stringify(f.show_if.in ?? []))}"` : "";
  if (isMedia(f)) return mediaFieldHtml(f, v, req, help, cond);
  const wrap = (inner, tag = "label") => `<${tag} class="qf ${tag === "fieldset" ? "chips-field" : ""}" data-field="${esc(f.id)}" ${cond}>${inner}</${tag}>`;
  const list = (vals) => (Array.isArray(vals) ? vals.map(String) : vals == null || vals === "" ? [] : [String(vals)]);
  switch (f.type) {
    case "single": case "yes_no": {
      const cur = v === true ? "yes" : v === false ? "no" : v;
      return wrap(html`<legend>${f.label}${raw(req)}</legend>${raw(help)}<div class="seg-choices">
        ${raw(opts(f).map((o) => html`<label class="chip-check"><input type="radio" name="${name}" value="${o.value}" ${String(cur) === String(o.value) ? "checked" : ""}><span>${o.label}</span></label>`).join(""))}</div>`, "fieldset");
    }
    case "multi": case "product": {
      const items = f.type === "product" ? [...new Set([...(products ?? []), ...list(v)])].map((p) => ({ value: p, label: p })) : opts(f);
      if (f.type === "product" && !items.length) return wrap(html`<span>${f.label}${raw(req)}</span>${raw(help)}<input name="${name}_text" placeholder="e.g. Solar inverters, 10 kW" value="${list(v).join(", ")}">`);
      return wrap(html`<legend>${f.label}${raw(req)}</legend>${raw(help)}
        ${raw(items.map((o) => html`<label class="chip-check"><input type="checkbox" name="${name}" value="${o.value}" ${list(v).includes(String(o.value)) ? "checked" : ""}><span>${o.label}</span></label>`).join(""))}`, "fieldset");
    }
    case "dropdown":
      return wrap(html`<span>${f.label}${raw(req)}</span>${raw(help)}<select name="${name}"><option value=""></option>
        ${raw(opts(f).map((o) => html`<option value="${o.value}" ${String(v) === String(o.value) ? "selected" : ""}>${o.label}</option>`).join(""))}</select>`);
    case "rating":
      return wrap(html`<legend>${f.label}${raw(req)}</legend>${raw(help)}<div class="seg-choices stars">
        ${raw([1, 2, 3, 4, 5].map((n) => html`<label class="chip-check"><input type="radio" name="${name}" value="${n}" ${Number(v) === n ? "checked" : ""}><span>${"★".repeat(n)}</span></label>`).join(""))}</div>`, "fieldset");
    case "long_text":
      return wrap(html`<span>${f.label}${raw(req)}</span>${raw(help)}<textarea name="${name}" rows="3">${v ?? ""}</textarea>`);
    case "number":
      return wrap(html`<span>${f.label}${raw(req)}</span>${raw(help)}<input name="${name}" type="number" inputmode="decimal" value="${v ?? ""}">`);
    case "date":
      return wrap(html`<span>${f.label}${raw(req)}</span>${raw(help)}<input name="${name}" type="date" value="${v ?? ""}">`);
    default:
      return wrap(html`<span>${f.label}${raw(req)}</span>${raw(help)}<input name="${name}" value="${v ?? ""}">`);
  }
}

/** The questions of a form as HTML (the capture form and "Complete details" use the same). */
export function questionsHtml(questions, answers) {
  return questions.map((f) => questionHtml(f, answers?.[f.id], state.products)).join("");
}

/** Read the answers of the questions in a form element. */
export function readAnswers(form, fields) {
  const fd = new FormData(form), answers = {};
  for (const f of fields) {
    if (f.kind === "standard" || f.hidden) continue;
    const name = `qa_${f.id}`;
    if (f.type === "multi" || f.type === "product") {
      const vals = fd.getAll(name).map(String);
      const txt = (fd.get(`${name}_text`) ?? "").toString();
      answers[f.id] = vals.length ? vals : txt.split(",").map((s) => s.trim()).filter(Boolean);
    } else if (f.type === "rating") { const n = Number(fd.get(name)); answers[f.id] = n || null; }
    else if (f.type === "number") { const x = (fd.get(name) ?? "").toString().trim(); answers[f.id] = x === "" ? null : Number(x); }
    else { const x = (fd.get(name) ?? "").toString().trim(); answers[f.id] = x || null; }
  }
  return answers;
}
const isEmpty = (v) => v == null || v === "" || (Array.isArray(v) && !v.length);

/** Show / hide the questions with a show-if rule, for the answers now in the form. */
export function applyShowIf(form, fields) {
  const answers = readAnswers(form, fields);
  for (const el of form.querySelectorAll("[data-showif]")) {
    const f = fields.find((x) => x.id === el.dataset.field);
    el.hidden = !FB.visible(f, answers);
  }
  return answers;
}

/** Questions of the form that are required, visible and still empty. */
export function missingRequired(fields, answers) {
  return fields.filter((f) => f.kind !== "standard" && f.required && FB.visible(f, answers) && isEmpty(answers[f.id]));
}

/** When a follow-up chip means (local time). */
function followUpAt(kind) {
  const d = new Date();
  if (kind === "today") { d.setHours(Math.max(d.getHours() + 2, 17), 0, 0, 0); if (d.getDate() !== new Date().getDate()) d.setHours(23, 0, 0, 0); }
  else if (kind === "tomorrow") { d.setDate(d.getDate() + 1); d.setHours(10, 0, 0, 0); }
  else if (kind === "week") { d.setDate(d.getDate() + 7); d.setHours(10, 0, 0, 0); }
  else return null;
  return d.toISOString();
}

/**
 * openReview(draft, opts) — the capture form.
 *   queueItemId  editing a capture still on this device (session list, Sync tab)
 *   pending      a Promise that brings the visitor's details (badge look-up, card reading); fields fill in when it resolves
 *   next         "Save & scan next": called after saving (opens the camera again)
 */
export async function openReview(draft, { queueItemId = null, onSaved, pending = null, pendingText = "", next = null } = {}) {
  const b = state.booth, form = state.form ?? { fields: [], settings: {} };
  const fields = form.fields ?? [], settings = form.settings ?? {};
  const q = draft.qualification ?? {};
  const saved = await store.getMeta(MODE_KEY);
  let mode = draft.mode ?? saved ?? settings.mode ?? "full";
  const stdFields = fields.filter((f) => f.kind === "standard" && !f.hidden);
  const questions = fields.filter((f) => f.kind !== "standard" && !f.hidden);
  const requireConsent = form.require_consent ?? true;
  const c0 = draft.contact ?? {};
  const inMain = (f) => MAIN_STD.includes(f.key) || f.required || !!c0[f.key];
  const mainStd = stdFields.filter((f) => f.key !== "full_name" && f.key !== "company_name" && inMain(f));
  const moreStd = stdFields.filter((f) => !inMain(f));
  const nameF = stdFields.find((f) => f.key === "full_name"), coF = stdFields.find((f) => f.key === "company_name");

  const stdHtml = (f) => {
    const [type, ac] = STD[f.key] ?? ["text", "off"];
    const conf = draft.confidence?.[f.key];
    const cls = conf === "high" ? "conf-high" : conf === "review" ? "conf-review" : conf === "missing" ? "conf-missing" : "";
    return html`<label class="${cls}"><span>${fieldLabel(f)}${raw(f.required ? '<i class="req">*</i>' : "")}</span>
      <input name="${f.key}" type="${type}" autocomplete="${ac}" ${f.key === "email" ? 'inputmode="email"' : ""} value="${c0[f.key] ?? ""}"></label>`;
  };
  const fu = draft.follow_up?.kind ?? "";

  const m = modal(html`
  <form class="review cap" id="review-form" novalidate>
    <header class="review-head">
      <h2>${t({ qr: "review.qr", card: "review.card", nfc: "review.nfc", manual: "review.manual", kiosk: "review.manual" }[draft.source] ?? "review.manual")}</h2>
      ${raw(questions.length ? html`<div class="seg mode-seg" role="radiogroup" aria-label="Capture mode">
        <button type="button" data-mode="quick" class="${mode === "quick" ? "on" : ""}" aria-pressed="${mode === "quick"}">${t("review.quick")}</button>
        <button type="button" data-mode="full" class="${mode !== "quick" ? "on" : ""}" aria-pressed="${mode !== "quick"}">${t("review.full")}</button></div>` : "")}
      <button type="button" class="icon-btn" data-close aria-label="Close">✕</button>
    </header>

    <div class="cap-body">
      <p class="lookup" id="lookup" ${pending ? "" : "hidden"}><span class="spinner sm"></span> ${pendingText}</p>
      <p class="notice ${draft.info_warn ? "warn" : ""}" id="info" ${draft.info ? "" : "hidden"}>${draft.info ?? ""}</p>
      <p class="notice warn" id="dup-note" hidden></p>
      ${raw(!queueItemId && (draft.source === "qr" || draft.source === "card") ? html`<div class="rescan-bar">
        ${raw(draft.badge_payload ? html`<span class="scanned-code"><span class="muted small">Scanned code</span> <code>${draft.badge_payload.length > 120 ? draft.badge_payload.slice(0, 120) + "…" : draft.badge_payload}</code></span>` : `<span class="muted small">Not the right result?</span>`)}
        <button type="button" class="btn small" id="rescan">${raw(icon("scan", 16))} ${draft.source === "card" ? "Retake card" : "Re-scan"}</button>
      </div>` : "")}

      <section class="who">
        <div class="who-top">
          <span class="avatar big" id="who-av">${initials(c0.full_name || "?")}</span>
          <div class="who-main">
            ${raw(nameF ? html`<input name="full_name" class="in-name" autocomplete="name" placeholder="${fieldLabel(nameF)}${nameF.required ? " *" : ""}" aria-label="${fieldLabel(nameF)}" value="${c0.full_name ?? ""}">` : "")}
            ${raw(coF ? html`<input name="company_name" class="in-sub" autocomplete="organization" placeholder="${fieldLabel(coF)}${coF.required ? " *" : ""}" aria-label="${fieldLabel(coF)}" value="${c0.company_name ?? ""}">` : "")}
          </div>
          ${raw(draft.preview ? html`<img class="card-thumb" src="${draft.preview}" alt="Business card">` : "")}
        </div>
        <div class="grid2">${raw(mainStd.map(stdHtml).join(""))}</div>
        ${raw(moreStd.length ? html`<details class="more"><summary>${t("review.more")}</summary><div class="grid2">${raw(moreStd.map(stdHtml).join(""))}</div></details>` : "")}
      </section>

      <section class="rate">
        <div class="rate-h"><strong>${t("review.how_hot")}</strong> <span class="muted small" id="score-hint"></span></div>
        <div class="rate-btns" role="radiogroup" aria-label="${t("review.priority")}">
          ${raw([["hot", "🔥"], ["warm", "☀️"], ["cold", "❄️"]].map(([p, e]) => html`<label class="rate-btn r-${p}"><input type="radio" name="priority" value="${p}" ${draft.priority === p ? "checked" : ""}><span><b>${e}</b>${t("prio." + p)}</span></label>`).join(""))}
        </div>
      </section>

      ${raw(questions.length ? html`<section class="qs" id="q-area" ${mode === "quick" ? "hidden" : ""}>
        <div class="qs-h"><strong>${t("review.questions")}</strong><span class="muted small" id="q-progress"></span></div>
        <div class="qs-bar"><span id="q-bar"></span></div>
        ${raw(questions.map((f) => questionHtml(f, q.answers?.[f.id] ?? (f.id === "product_interest" ? q.product_interest : undefined), state.products)).join(""))}
      </section>
      <p class="muted small" id="quick-hint" ${mode === "quick" ? "" : "hidden"}>${t("review.quick_hint")}</p>` : "")}

      <section class="notes">
        <strong>${t("review.notes")}</strong>
        <div class="note-chips">${raw(QUICK_NOTES.map((k) => html`<button type="button" class="note-chip" data-note="${t(k)}">${t(k)}</button>`).join(""))}</div>
        <textarea name="note" rows="2" placeholder="${t("review.notes_ph")}">${draft.note ?? ""}</textarea>
      </section>

      <section class="fu">
        <strong>${t("review.follow_up")}</strong>
        <div class="seg-choices">${raw([["", "review.fu_none"], ["today", "review.fu_today"], ["tomorrow", "review.fu_tomorrow"], ["week", "review.fu_week"]]
          .map(([v, k]) => html`<label class="chip-check"><input type="radio" name="fu" value="${v}" ${fu === v ? "checked" : ""}><span>${t(k)}</span></label>`).join(""))}</div>
      </section>

      <section class="consent-box">
        <label class="switch big"><input type="checkbox" name="c_data_collection" ${draft.consents?.data_collection ? "checked" : ""}>
          <span>${consentText(form, t("review.consent_default", { company: b.company_name }))}${raw(requireConsent ? '<i class="req">*</i>' : "")}</span></label>
        <details><summary class="muted small">${t("review.more_consent")}</summary>
          <label class="check"><input type="checkbox" name="c_email_marketing" ${draft.consents?.email_marketing ? "checked" : ""}> ${t("review.marketing")}</label>
          <label class="check"><input type="checkbox" name="c_whatsapp" ${draft.consents?.whatsapp ? "checked" : ""}> ${t("review.whatsapp")}</label>
        </details>
      </section>
    </div>

    <footer class="review-foot">
      <p class="dest">${t("review.saving_to")} <strong>${b.company_name}</strong> · ${t("common.booth")} <strong>${b.booth_number}</strong></p>
      <div class="row gap wrap">
        ${raw(draft.allow_later ? `<button type="button" class="btn" id="save-later">${esc(t("review.save_later"))}</button>` : "")}
        <button type="submit" class="btn ${next ? "" : "primary"}" name="action" value="save">${t("review.save")}</button>
        ${raw(next ? `<button type="submit" class="btn primary" name="action" value="next">${esc(t("review.save_next"))}</button>` : "")}
      </div>
    </footer>
  </form>`, { wide: true, sheet: true });

  const el = m.el.querySelector("#review-form");
  const read = () => readForm(el, draft, mode);
  const update = () => {
    applyShowIf(el, questions);
    const d = read();
    const hint = m.el.querySelector("#score-hint");
    hint.textContent = d.priority_chosen ? "" : t("review.suggested", { p: t("prio." + d.auto_priority), s: d.qualification.form_score });
    el.querySelectorAll(".rate-btn").forEach((x) => x.classList.toggle("suggest", !d.priority_chosen && x.classList.contains("r-" + d.auto_priority)));
    const vis = questions.filter((f) => FB.visible(f, d.qualification.answers));
    const done = vis.filter((f) => !isEmpty(d.qualification.answers[f.id])).length;
    const p = m.el.querySelector("#q-progress"); if (p) p.textContent = t("review.answered", { a: done, n: vis.length });
    const bar = m.el.querySelector("#q-bar"); if (bar) bar.style.width = `${vis.length ? Math.round((done / vis.length) * 100) : 0}%`;
    m.el.querySelector("#who-av").textContent = initials(d.contact.full_name || "?");
  };
  // what the person typed is never overwritten by a look-up that arrives later
  el.addEventListener("input", (e) => { if (e.target.name && STD[e.target.name]) e.target.dataset.touched = "1"; update(); });
  el.addEventListener("change", update);
  // tap a rating again to go back to the suggested one
  el.querySelectorAll(".rate-btn input").forEach((r) => r.addEventListener("click", () => {
    if (r.dataset.was === "1") { r.checked = false; r.dataset.was = ""; update(); return; }
    el.querySelectorAll(".rate-btn input").forEach((x) => { x.dataset.was = ""; });
    r.dataset.was = "1"; feedback("success");
  }));
  el.querySelectorAll(".rate-btn input:checked").forEach((r) => { r.dataset.was = "1"; });
  // quick notes: one tap adds (or removes) the line
  el.querySelector(".note-chips").addEventListener("click", (e) => {
    const c = e.target.closest("[data-note]"); if (!c) return;
    const ta = el.querySelector('[name="note"]'), line = c.dataset.note;
    const lines = ta.value.split("\n").filter(Boolean);
    const has = lines.includes(line);
    ta.value = (has ? lines.filter((x) => x !== line) : [...lines, line]).join("\n");
    c.classList.toggle("on", !has);
  });
  { const ta = el.querySelector('[name="note"]'); el.querySelectorAll("[data-note]").forEach((c) => c.classList.toggle("on", ta.value.split("\n").includes(c.dataset.note))); }

  // photo / voice / signature answers: kept on the device with the capture, uploaded when it syncs
  bindMedia(el, async (fid, blob, ext, type) => {
    const fileId = `${draft.submission_id}-answer-${fid}`;
    await store.putFile(fileId, blob);
    const path = `${b.exhibitor_id ?? b.company_id}/${draft.submission_id}/answer_${fid}.${ext}`;
    draft.files = (draft.files ?? []).filter((x) => x.attachment_type !== `answer_${fid}`);
    draft.files.push({ file_id: fileId, attachment_type: `answer_${fid}`, content_type: type, size: blob.size, storage_path: path, uploaded: false });
    return path;
  });
  update();

  // details arriving in the background (badge look-up, card reading)
  if (pending) {
    pending.then((r) => {
      if (!document.body.contains(el) || !r) return;
      el.querySelector("#lookup").hidden = true;
      if (r?.error) { toast(r.error, "error"); m.close(); return; }
      const info = el.querySelector("#info");
      if (r?.info) { info.hidden = false; info.textContent = r.info; info.classList.toggle("warn", !!r.warn); }
      if (r?.existing) {
        const dn = el.querySelector("#dup-note");
        dn.hidden = false;
        dn.textContent = t("dup.banner", { name: r.existing.full_name || r.existing.company_name || t("scan.unknown_visitor"), code: r.existing.lead_code ?? "" });
        if (!r.contact && r.existing.can_update !== false) r = { ...r, contact: Object.fromEntries(["full_name", "company_name", "email", "phone", "job_title"].map((k) => [k, r.existing[k]]).filter(([, v]) => v)) };
      }
      if (r?.note) { const ta = el.querySelector('[name="note"]'); if (!ta.value.includes(r.note)) ta.value = ta.value ? `${ta.value}\n${r.note}` : r.note; }
      let filled = 0;
      for (const [k, v] of Object.entries(r?.contact ?? {})) {
        if (!v) continue;
        draft.contact[k] = draft.contact[k] || v;
        let inp = el.querySelector(`[name="${k}"]`);
        if (!inp && STD[k]) {   // a field under "More details": open it so the value can be seen
          continue;
        }
        if (inp && !inp.dataset.touched && !inp.value) {
          inp.value = v; filled++;
          inp.classList.add("filled");
          const conf = r.confidence?.[k];
          inp.closest("label")?.classList.toggle("conf-review", conf === "review");
          inp.closest("details")?.setAttribute("open", "");
        }
      }
      if (filled) feedback("success");
      update();
    });
  }

  m.el.querySelectorAll("[data-mode]").forEach((btn) => btn.addEventListener("click", async () => {
    mode = btn.dataset.mode;
    await store.setMeta(MODE_KEY, mode);
    const qa = m.el.querySelector("#q-area"); if (qa) qa.hidden = mode === "quick";
    const qh = m.el.querySelector("#quick-hint"); if (qh) qh.hidden = mode !== "quick";
    m.el.querySelectorAll("[data-mode]").forEach((x) => { x.classList.toggle("on", x === btn); x.setAttribute("aria-pressed", String(x === btn)); });
    update();
  }));
  setTimeout(() => (el.querySelector(".in-name:placeholder-shown") ?? el.querySelector("input"))?.focus({ preventScroll: true }), 60);

  m.el.querySelector("#rescan")?.addEventListener("click", () => {
    m.close();
    setTimeout(() => document.getElementById(draft.source === "card" ? "cap-card" : "cap-qr")?.click(), 0);
  });
  m.el.querySelector("#save-later")?.addEventListener("click", async () => {
    const d = read();
    d.auto_ocr = d.source === "card";
    await saveDraft(d, { status: "awaiting_card_review", queueItemId });
    m.close();
    toast(online() ? t("scan.card_bg") : t("scan.card_offline"), "info");
    sync.processQueue();
  });

  el.addEventListener("submit", async (e) => {
    e.preventDefault();
    const goNext = e.submitter?.value === "next";
    const d = read();
    const err = validate(d, { mode, stdFields, questions, requireConsent });
    if (err) {
      toast(err, "error");
      const bad = el.querySelector(".invalid"); bad?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    el.querySelectorAll('[type="submit"]').forEach((x) => { x.disabled = true; });
    // already a lead? nothing new -> nothing saved; something new -> ask before updating it
    const dup = await checkExisting(d, queueItemId);
    if (dup === "blocked") { el.querySelectorAll('[type="submit"]').forEach((x) => { x.disabled = false; }); return; }
    if (dup === "done") {
      if (queueItemId) await sync.discard(queueItemId);
      m.close();
      onSaved?.(d);
      if (goNext) setTimeout(next, 150);
      return;
    }
    await saveDraft(d, { queueItemId });
    m.close();
    feedback("success");
    toast(t("toast.saved", { booth: b.booth_number }) + (d.qualification.needs_details ? t("toast.later") : "") + (online() ? "" : t("toast.offline")), "success");
    onSaved?.(d);
    if (goNext) setTimeout(next, 150);
  });
  return m;
}

/** The capture form's Save: "new" = save as a new capture, "done" = the existing lead was handled, "blocked" = stay in the form. */
async function checkExisting(d, queueItemId) {
  let ex;
  try {
    ex = await lookupExisting({ boothId: state.booth.booth_id, payload: d.badge_payload, visitorId: d.visitor_id,
      email: d.contact.email, phone: d.contact.phone, cc: cc() });
  } catch (e) { toast(accessText(e), "error", 7000); return "blocked"; }
  if (ex === null) { d.dupe_checked = true; return "new"; }
  let queued = null;
  if (ex === undefined) {
    queued = await findQueued(d, { exceptId: queueItemId, cc: cc() });
    if (!queued) return "new";
    ex = queuedAsLead(queued);
  }
  const changes = diffLead(ex, d, { cc: cc(), labels: fieldLabels() });
  const who = ex.full_name || d.contact.full_name || t("scan.unknown_visitor");
  if (!changes.length) {
    feedback("warn");
    toast(ex.can_update === false ? t("dup.colleague", { code: ex.lead_code }) : t("dup.same", { name: who, code: ex.lead_code || t("dup.on_device") }), "info", 5000);
    return "done";
  }
  const res = await askUpdate(ex, changes);
  if (res.action === "update") {
    try {
      if (queued) await sync.updateItem(queued.id, { data: mergeIntoQueued(queued.data, res.changes, d) });
      else await applyUpdate(ex, res.changes, d, { cc: cc() });
    } catch (e) { toast(accessText(e), "error", 7000); return "blocked"; }
    feedback("success");
    toast(t("dup.updated"), "success");
  } else if (res.action === "open" && ex.id) {
    location.hash = `#/lead?id=${ex.id}`;
  } else {
    toast(t("dup.not_saved"), "info");
  }
  return "done";
}

function readForm(el, draft, mode) {
  const f = new FormData(el);
  const form = state.form ?? { fields: [], settings: {} };
  const fields = form.fields ?? [];
  const questions = fields.filter((x) => x.kind !== "standard" && !x.hidden);
  const contact = { ...(draft.contact ?? {}) };
  for (const x of fields.filter((x) => x.kind === "standard" && !x.hidden)) {
    if (f.has(x.key)) contact[x.key] = (f.get(x.key) ?? "").toString().trim();
  }
  const prior = draft.qualification?.answers ?? {};
  // Quick mode hides the questions but keeps whatever was already answered
  const answers = { ...prior, ...readAnswers(el, questions) };
  for (const k of Object.keys(answers)) if (isEmpty(answers[k])) delete answers[k];
  const labels = Object.fromEntries(questions.filter((x) => x.id in answers).map((x) => [x.id, x.label]));
  const kinds = Object.fromEntries(questions.filter((x) => x.id in answers && isMedia(x)).map((x) => [x.id, x.type]));
  const sc = FB.score(fields, answers, form.settings);
  const answeredAny = questions.some((x) => x.id in answers);
  const needs = questions.length > 0 && (missingRequired(questions, answers).length > 0 || (mode === "quick" && !answeredAny));
  const chosen = f.get("priority") || null;
  const fuKind = (f.get("fu") ?? "").toString();
  const due = followUpAt(fuKind);
  return {
    ...draft,
    mode,
    contact,
    priority: chosen || sc.priority,
    priority_chosen: !!chosen,
    auto_priority: sc.priority,
    follow_up: due ? { kind: fuKind, due_at: due, title: t("review.fu_title", { name: contact.full_name || contact.company_name || t("scan.unknown_visitor") }) } : null,
    qualification: {
      ...(draft.qualification ?? {}),
      ...builtInCopies(answers),
      answers,
      answer_labels: { ...(draft.qualification?.answer_labels ?? {}), ...labels },
      answer_media: { ...(draft.qualification?.answer_media ?? {}), ...kinds },
      form: { org_version: form.org_version ?? null, company_version: form.company_version ?? null },
      form_score: sc.score,
      needs_details: needs,
      capture_mode: mode,
    },
    note: (f.get("note") ?? "").toString().trim(),
    consents: {
      data_collection: f.get("c_data_collection") === "on",
      email_marketing: f.get("c_email_marketing") === "on",
      whatsapp: f.get("c_whatsapp") === "on",
    },
  };
}

function validate(d, { mode, stdFields, questions, requireConsent }) {
  const el = document.getElementById("review-form");
  el?.querySelectorAll(".invalid").forEach((x) => x.classList.remove("invalid"));
  const mark = (sel) => { const x = el?.querySelector(sel); (x?.closest("label, fieldset, .consent-box, .who") ?? x)?.classList.add("invalid"); };
  const c = d.contact;
  if (!d.badge_payload && !c.full_name && !c.email && !c.phone) { mark('[name="full_name"]'); return t("val.contact"); }
  for (const f of stdFields) if (f.required && !c[f.key]) { el?.querySelector("details.more")?.setAttribute("open", ""); mark(`[name="${f.key}"]`); return t("val.required", { label: fieldLabel(f) }); }
  if (c.email && !isValidEmail(c.email)) { mark('[name="email"]'); return t("val.email"); }
  if (c.phone && !normalizePhone(c.phone, state.booth.event_settings?.default_country_code ?? "")) { mark('[name="phone"]'); return t("val.phone"); }
  if (mode !== "quick") {
    const miss = missingRequired(questions, d.qualification.answers);
    if (miss.length) { mark(`[data-field="${miss[0].id}"]`); return t("val.answer", { label: fieldLabel(miss[0]) }); }
  }
  if (requireConsent && !d.consents.data_collection) { mark('[name="c_data_collection"]'); return t("val.consent"); }
  return null;
}

/** Turn a draft into a queue item (or update an existing one) and sync. */
export async function saveDraft(d, { status = "pending", queueItemId = null } = {}) {
  const version = state.booth.event_settings?.consent_text_version ?? null;
  const method = d.consent_method ?? "verbal_at_booth";
  const consents = Object.entries(d.consents ?? {})
    .filter(([k, v]) => v || k === "data_collection")
    .map(([k, v]) => ({ consent_type: k, consent_status: v ? "granted" : "denied", collection_method: method, consent_text_version: version }));

  const data = {
    submission_id: d.submission_id,
    booth_id: state.booth.booth_id,
    exhibitor_id: state.booth.exhibitor_id,
    device_id: state.deviceId,
    platform,
    source: d.source,
    captured_at: d.captured_at,
    captured_offline: !online(),
    badge_payload: d.badge_payload ?? null,
    visitor_id: d.visitor_id ?? null,
    lookup_later: !!d.lookup_later,
    dupe_checked: !!d.dupe_checked,          // already checked against the company's leads (database/142)
    priority_chosen: !!d.priority_chosen,
    cc: state.booth.event_settings?.default_country_code ?? "",
    contact: d.contact,
    confidence: d.confidence,
    qualification: d.qualification,
    priority: d.priority,
    lead_score: d.qualification?.form_score ?? null,
    note: d.note || null,
    consents,
    consent_flags: d.consents,
    files: d.files ?? [],
    follow_up: d.follow_up ?? null,
    auto_ocr: !!d.auto_ocr,
    ai_card: d.ai_card ?? aiOffered(state.booth),
    duplicate_decision: d.duplicate_decision ?? null,
    info: d.info ?? null,
  };
  if (queueItemId) {
    await sync.updateItem(queueItemId, { data, status });
    if (status === "pending") sync.retry(queueItemId);
  } else {
    await sync.enqueue(data, { status });
  }
}
