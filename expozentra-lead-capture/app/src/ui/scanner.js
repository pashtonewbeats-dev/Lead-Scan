// Lead Scanner screen + capture review form.
// Same code on desktop, Android and iOS; capture modules pick the right hardware.
import { state } from "../state.js";
import { callFunction, ApiError } from "../lib/supabase.js";
import { isNative, platform, feedback } from "../lib/platform.js";
import { scanNative, startWebcamScanner, scanImageFile } from "../capture/qr.js";
import { listenForWedge } from "../capture/wedge.js";
import { takeCardPhotoNative, startWebcamCard, compress } from "../capture/card.js";
import { readOnce, nfcSupported } from "../capture/nfc.js";
import * as sync from "../offline/sync.js";
import * as store from "../offline/store.js";
import { supabase } from "../lib/supabase.js";
import { parseContactPayload, BOOTH_JOIN_PREFIX, uuidv4, isValidEmail, normalizePhone } from "@shared/lead-core.js";
import { FB, builtInCopies } from "../form.js";
import { html, raw, esc, $, $$, toast, modal, fmtDate } from "./dom.js";
import { icon } from "./icons.js";

const RAPID_KEY = "rapid_mode";

export async function renderScanner(root, params = {}) {
  const b = state.booth;
  const rapid = (await store.getMeta(RAPID_KEY)) === true;
  const nfcOk = await nfcSupported();

  root.innerHTML = html`
  <section class="scanner">
    <div class="ctx-card" role="note">
      <div><span class="label">Saving leads to</span>
        <strong>${b.company_name}</strong> Â· Booth ${b.booth_number}${b.booth_name ? " (" + b.booth_name + ")" : ""}</div>
      <div class="muted">${b.event_name} Â· ${state.user.email}</div>
    </div>

    <div class="capture-grid">
      <button class="capture-btn primary" id="cap-qr">${raw(icon("scan", 30))}<span>Scan badge QR / barcode</span>
        <small>${isNative ? "Phone camera" : "Webcam or USB scanner"}</small></button>
      <button class="capture-btn" id="cap-card">${raw(icon("card", 30))}<span>Scan business card</span>
        <small>${isNative ? "Take a photo" : "Webcam or upload"}</small></button>
      <button class="capture-btn" id="cap-nfc" ${nfcOk ? "" : "disabled"}>${raw(icon("nfc", 30))}<span>NFC tap</span>
        <small>${nfcOk ? (platform === "ios" ? "Hold card to top of iPhone" : "Hold card to the reader") : "No NFC reader on this device"}</small></button>
      <button class="capture-btn" id="cap-manual">${raw(icon("pen", 30))}<span>Add manually</span>
        <small>Works without camera or network</small></button>
    </div>

    <div id="webcam-area" class="webcam-area" hidden>
      <div class="scan-box" id="qr-cam"></div>
      <div class="row between">
        <span class="muted" id="cam-status">Hold the badge QR or barcode in the frame, along the red line</span>
        <button class="btn" id="cam-stop">Stop camera</button>
      </div>
    </div>

    <div class="scanner-status">
      <label class="switch"><input type="checkbox" id="rapid" ${rapid ? "checked" : ""}>
        <span>Rapid scan mode</span></label>
      <span class="muted small">${raw(rapid
        ? "Badges are saved instantly; qualify them later from Leads. Ask each visitor for consent before scanning."
        : "Each scan opens the review form.")}</span>
      ${raw(isNative ? "" : '<span class="chip ok" id="wedge-chip" title="USB and Bluetooth scanners type into this screen">USB scanner ready</span>')}
      <label class="btn small file-btn">Badge from image<input type="file" accept="image/*" id="qr-file" hidden></label>
    </div>

    <h3 class="recent-h">Recent captures on this device</h3>
    <ul class="recent" id="recent"></ul>
  </section>`;

  let stopCam = null;
  const stopWebcam = () => { stopCam?.(); stopCam = null; $("#webcam-area").hidden = true; };

  const handleCode = async (text) => {
    if (!text) return;
    if (text.startsWith(BOOTH_JOIN_PREFIX)) { toast("That is a booth login code, not a visitor badge.", "warn"); return; }
    feedback("success");
    const isRapid = $("#rapid").checked;
    await onBadge(text, { rapid: isRapid });
  };

  $("#cap-qr").onclick = async () => {
    if (isNative) {
      try {
        // keep scanning in rapid mode until the user cancels
        do {
          const text = await scanNative();
          if (!text) break;
          await handleCode(text);
        } while ($("#rapid")?.checked);
      } catch (e) { toast(e.message, "error"); }
      return;
    }
    if (stopCam) return;
    $("#webcam-area").hidden = false;
    stopCam = await startWebcamScanner($("#qr-cam"), (t) => {
      if (!$("#rapid").checked) stopWebcam();
      handleCode(t);
    }, { continuous: true, onError: (m) => { toast(m, "error"); stopWebcam(); } });
  };
  $("#cam-stop").onclick = stopWebcam;

  $("#qr-file").onchange = async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const t = await scanImageFile(f).catch(() => null);
    e.target.value = "";
    t ? handleCode(t) : toast("No QR code or barcode found in that image.", "warn");
  };

  $("#cap-card").onclick = () => { stopWebcam(); captureCard(); };
  $("#cap-manual").onclick = () => { stopWebcam(); openReview(newDraft("manual")); };
  $("#cap-nfc").onclick = () => { stopWebcam(); captureNfc(); };
  $("#rapid").onchange = async (e) => { await store.setMeta(RAPID_KEY, e.target.checked); renderScanner(root); };

  const stopWedge = isNative ? null : listenForWedge(handleCode);
  // Bluetooth scanners on phones also type like a keyboard
  const stopWedgeNative = isNative ? listenForWedge(handleCode) : null;

  if (params.action === "manual") {
    history.replaceState(null, "", "#/scan");
    setTimeout(() => openReview(newDraft("manual")), 0);
  }

  const refreshRecent = () => renderRecent($("#recent"));
  refreshRecent();
  sync.events.addEventListener("changed", refreshRecent);

  return () => {
    stopWebcam();
    stopWedge?.(); stopWedgeNative?.();
    sync.events.removeEventListener("changed", refreshRecent);
  };
}

async function renderRecent(ul) {
  if (!ul) return;
  const items = (await store.listItems()).slice(0, 8);
  if (!items.length) { ul.innerHTML = '<li class="muted">Nothing captured yet on this device.</li>'; return; }
  const label = {
    pending: ["Waiting to sync", "pending"], syncing: ["Syncingâ€¦", "pending"], synced: ["Saved", "ok"],
    needs_review: ["Check duplicate", "warn"], failed: ["Needs attention", "error"], awaiting_card_review: ["Card to review", "warn"],
  };
  ul.innerHTML = items.map((it) => {
    const d = it.data;
    const name = d.result?.lead?.full_name || d.contact?.full_name || (d.badge_payload ? "Badge scan" : "Unnamed lead");
    const [txt, cls] = label[it.status] ?? [it.status, ""];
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
  const t = String(text).trim();
  const shown = t.length > 120 ? t.slice(0, 120) + "â€¦" : t;
  if (/^https?:\/\/\S+$/i.test(t)) {
    if (!draft.contact.website) draft.contact.website = t;
    return "Link from the QR added as Website. Add the visitor's name, email or phone.";
  }
  if (!draft.note.includes(shown)) draft.note = draft.note ? `${draft.note}\nBadge: ${shown}` : `Badge: ${shown}`;
  draft.info_warn = true;
  return "Not a registered badge for this event, so no visitor details were found. The code is kept on the lead; add the visitor's name, email or phone.";
}

async function onBadge(text, { rapid }) {
  const draft = newDraft("qr");
  draft.badge_payload = text;

  const card = parseContactPayload(text);
  if (card) { draft.contact = card; draft.info = "Contact read from the badge QR. Check the details before saving."; }

  if (navigator.onLine && !card) {
    try {
      const r = await callFunction("resolve-badge", { booth_id: state.booth.booth_id, payload: text }, { timeoutMs: 6000 });
      if (r.contact) draft.contact = r.contact;
      draft.info = r.message;
      draft.existing_lead = r.existing_lead;
      draft.visitor_found = r.kind === "visitor";
      if (r.kind === "unknown") draft.info = keepAnyQr(draft, text);
      if (r.kind === "invalid_signature") { feedback("warn"); toast(r.message, "error"); return; }
    } catch (e) {
      if (!(e instanceof ApiError) || !e.retryable) { toast(e.message, "error"); }
      keepAnyQr(draft, text);
      draft.info = "Badge saved. Registered visitor details will be added when the device is back online.";
    }
  } else if (!card) {
    keepAnyQr(draft, text);
    draft.info = "Offline: badge saved. Registered visitor details will be added when the device is back online.";
  }

  if (draft.existing_lead) {
    toast(`${draft.existing_lead.full_name ?? "This visitor"} is already your lead (${draft.existing_lead.lead_code}). Scan will be added.`, "info", 4000);
  }

  if (rapid) {
    draft.consents = { data_collection: true };
    draft.consent_method = "verbal_at_booth_rapid";
    const qs = (state.form?.fields ?? []).filter((f) => f.kind !== "standard" && !f.hidden);
    draft.qualification = { ...draft.qualification, needs_details: qs.length > 0, capture_mode: "rapid" };
    await saveDraft(draft);
    toast(`Saved ${draft.contact.full_name ?? "badge"} Â· Booth ${state.booth.booth_number}`, "success", 1800);
    return;
  }
  openReview(draft);
}

async function captureCard() {
  let blob = null;
  if (isNative) {
    try { blob = await takeCardPhotoNative(); } catch (e) { toast(e.message, "error"); }
    if (blob) await processCard(blob);
    return;
  }
  let cam = null;
  const m = modal(`
    <h2>Scan business card</h2>
    <div class="scan-box card" id="card-cam"><p class="muted">Starting cameraâ€¦</p></div>
    <div class="row between wrap gap">
      <label class="btn file-btn">Upload photo<input type="file" accept="image/*" id="card-file" hidden></label>
      <div class="row gap"><button class="btn" data-close>Cancel</button>
      <button class="btn primary" id="card-shot">Capture</button></div>
    </div>`, { onClose: () => cam?.stop() });
  cam = await startWebcamCard(m.el.querySelector("#card-cam"), {
    onError: (msg) => { m.el.querySelector("#card-cam").innerHTML = `<p class="muted">${esc(msg)}</p>`; },
  });
  m.el.querySelector("#card-shot").onclick = async () => {
    if (!cam) return toast("Camera not available â€” upload a photo.", "warn");
    const b = await cam.capture(); m.close(); processCard(b);
  };
  m.el.querySelector("#card-file").onchange = async (e) => {
    const f = e.target.files?.[0]; if (!f) return;
    m.close(); processCard(await compress(f));
  };
}

async function processCard(blob) {
  const draft = newDraft("card");
  const fileId = `${draft.submission_id}-front`;
  await store.putFile(fileId, blob);
  draft.files.push({
    file_id: fileId, attachment_type: "card_front", content_type: "image/jpeg", size: blob.size,
    storage_path: `${state.booth.exhibitor_id}/${draft.submission_id}/card_front.jpg`, uploaded: false,
  });
  draft.preview = URL.createObjectURL(blob);

  if (!navigator.onLine) {
    draft.info = "Offline: the card photo is saved. Type the details now, or save it and review when online.";
    draft.allow_later = true;
    return openReview(draft);
  }
  const busy = modal(`<div class="center"><div class="spinner"></div><p>Reading the cardâ€¦</p></div>`);
  try {
    await readCardOnline(draft, blob);
  } catch (e) {
    draft.info = `${e.message} You can type the details instead.`;
    draft.allow_later = true;
  } finally { busy.close(); }
  openReview(draft);
}

/** Upload the card image and run server OCR. Fills draft.contact + draft.confidence. */
export async function readCardOnline(draft, blob) {
  const f = draft.files.find((x) => x.attachment_type === "card_front");
  if (!f.uploaded) {
    const { error } = await supabase.storage.from("lead-files").upload(f.storage_path, blob, { contentType: "image/jpeg", upsert: false });
    if (error && !/exist|duplicate/i.test(error.message)) throw new Error("Could not upload the card photo.");
    f.uploaded = true;
  }
  const r = await callFunction("ocr-card", { booth_id: state.booth.booth_id, storage_path: f.storage_path }, { timeoutMs: 30000 });
  for (const [k, v] of Object.entries(r.fields ?? {})) {
    if (v.value) draft.contact[k] = v.value;
    draft.confidence[k] = v.confidence;
  }
  draft.ocr_text = r.text;
  draft.info = "Check every field before saving. Yellow fields need a second look.";
}

async function captureNfc() {
  const r = readOnce();
  const m = modal(`<div class="center"><div class="nfc-pulse"></div><h2>Tap the NFC card</h2>
    <p class="muted">${platform === "ios" ? "Hold the card near the top of the iPhone." : "Hold the card on the reader or the back of the phone."}</p>
    <button class="btn" data-close>Cancel</button></div>`, { onClose: () => r.cancel() });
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
// Review + qualify form â€” built from the company's lead form (form.js, database/140)
// =====================================================================

const STD = {   // input type + autocomplete of the standard contact fields
  full_name: ["text", "name"], company_name: ["text", "organization"], job_title: ["text", "organization-title"],
  email: ["email", "email"], phone: ["tel", "tel"], website: ["url", "url"], country: ["text", "country-name"], address: ["text", "street-address"],
};
const MODE_KEY = "capture_mode";
const opts = (f) => (f.type === "yes_no" ? [{ value: "yes", label: "Yes" }, { value: "no", label: "No" }] : f.options ?? []);

function questionHtml(f, v, products) {
  const name = `qa_${f.id}`, req = f.required ? '<i class="req">*</i>' : "", help = f.help ? html`<small class="muted">${f.help}</small>` : "";
  const cond = f.show_if?.field ? `data-showif="${esc(f.show_if.field)}" data-showin="${esc(JSON.stringify(f.show_if.in ?? []))}"` : "";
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
      return wrap(html`<legend>${f.label}${raw(req)}</legend>${raw(help)}<div class="seg-choices">
        ${raw([1, 2, 3, 4, 5].map((n) => html`<label class="chip-check"><input type="radio" name="${name}" value="${n}" ${Number(v) === n ? "checked" : ""}><span>${"â˜…".repeat(n)}</span></label>`).join(""))}</div>`, "fieldset");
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
    else if (f.type === "number") { const t = (fd.get(name) ?? "").toString().trim(); answers[f.id] = t === "" ? null : Number(t); }
    else { const t = (fd.get(name) ?? "").toString().trim(); answers[f.id] = t || null; }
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

/**
 * openReview(draft, { queueItemId }) â€” confirm, qualify and save a capture.
 * queueItemId: editing an item already on this device (from the Sync tab).
 */
export async function openReview(draft, { queueItemId = null, onSaved } = {}) {
  const b = state.booth, form = state.form ?? { fields: [], settings: {} };
  const fields = form.fields ?? [], settings = form.settings ?? {};
  const q = draft.qualification ?? {};
  const saved = await store.getMeta(MODE_KEY);
  let mode = draft.mode ?? saved ?? settings.mode ?? "full";
  const stdFields = fields.filter((f) => f.kind === "standard" && !f.hidden);
  const questions = fields.filter((f) => f.kind !== "standard" && !f.hidden);
  const requireConsent = form.require_consent ?? true;

  const stdHtml = (f) => {
    const [type, ac] = STD[f.key] ?? ["text", "off"];
    const conf = draft.confidence?.[f.key];
    const cls = conf === "high" ? "conf-high" : conf === "review" ? "conf-review" : conf === "missing" ? "conf-missing" : "";
    return html`<label class="${cls}"><span>${f.label}${raw(f.required ? '<i class="req">*</i>' : "")}</span>${raw(conf ? `<em class="conf-tag">${conf === "high" ? "looks right" : conf === "review" ? "check" : "not found"}</em>` : "")}
      <input name="${f.key}" type="${type}" autocomplete="${ac}" value="${draft.contact?.[f.key] ?? ""}"></label>`;
  };

  const m = modal(html`
  <form class="review" id="review-form" novalidate>
    <header class="review-head">
      <h2>${raw({ qr: "Badge scan", card: "Business card", nfc: "NFC card", manual: "New lead", kiosk: "Kiosk" }[draft.source] ?? "Lead")}</h2>
      ${raw(questions.length ? html`<div class="seg mode-seg" role="radiogroup" aria-label="Capture mode">
        <button type="button" data-mode="quick" class="${mode === "quick" ? "on" : ""}" aria-pressed="${mode === "quick"}">Quick</button>
        <button type="button" data-mode="full" class="${mode !== "quick" ? "on" : ""}" aria-pressed="${mode !== "quick"}">Full</button></div>` : "")}
      <button type="button" class="icon-btn" data-close aria-label="Close">âœ•</button>
    </header>
    ${raw(draft.info ? html`<p class="notice ${draft.info_warn ? "warn" : ""}">${draft.info}</p>` : "")}
    ${raw(!queueItemId && (draft.source === "qr" || draft.source === "card") ? html`<div class="rescan-bar">
      ${raw(draft.badge_payload ? html`<span class="scanned-code"><span class="muted small">Scanned code</span> <code>${draft.badge_payload.length > 120 ? draft.badge_payload.slice(0, 120) + "â€¦" : draft.badge_payload}</code></span>` : `<span class="muted small">Not the right result?</span>`)}
      <button type="button" class="btn small" id="rescan">${raw(icon("scan", 16))} ${draft.source === "card" ? "Retake card" : "Re-scan"}</button>
    </div>` : "")}
    ${raw(draft.existing_lead ? html`<p class="notice warn">Already your lead: <strong>${draft.existing_lead.full_name ?? ""}</strong> (${draft.existing_lead.lead_code}). Saving adds this scan and fills any empty fields.</p>` : "")}

    <div class="review-body">
      <section class="review-contact">
        ${raw(draft.preview ? html`<img class="card-preview" src="${draft.preview}" alt="Business card photo">` : "")}
        <div class="grid2">${raw(stdFields.map(stdHtml).join(""))}</div>
      </section>

      <section class="review-qual">
        <fieldset class="priority-field"><legend>Priority <span class="muted small" id="score-hint"></span></legend>
          ${raw(["hot", "warm", "cold"].map((p) => html`<label class="prio prio-${p}"><input type="radio" name="priority" value="${p}" ${draft.priority === p ? "checked" : ""}><span>${p[0].toUpperCase() + p.slice(1)}</span></label>`).join(""))}
          <label class="prio prio-auto"><input type="radio" name="priority" value="" ${!draft.priority ? "checked" : ""}><span>Auto</span></label>
        </fieldset>

        <div id="q-area" ${mode === "quick" ? "hidden" : ""}>
          ${raw(questions.map((f) => questionHtml(f, q.answers?.[f.id] ?? (f.id === "product_interest" ? q.product_interest : undefined), state.products)).join(""))}
        </div>
        ${raw(questions.length ? html`<p class="muted small" id="quick-hint" ${mode === "quick" ? "" : "hidden"}>Quick mode: the questions can be answered later from the lead (Leads â€º Needs details).</p>` : "")}

        <label>Notes<textarea name="note" rows="3" placeholder="What did you discuss?">${draft.note ?? ""}</textarea></label>

        <fieldset class="consent"><legend>Visitor consent</legend>
          <label class="check"><input type="checkbox" name="c_data_collection" ${draft.consents?.data_collection ? "checked" : ""}>
            <strong>${form.consent_text || `Visitor agreed to share these details with ${b.company_name}`}</strong>${raw(requireConsent ? '<i class="req">*</i>' : "")}</label>
          <label class="check"><input type="checkbox" name="c_email_marketing" ${draft.consents?.email_marketing ? "checked" : ""}> OK to send marketing emails</label>
          <label class="check"><input type="checkbox" name="c_whatsapp" ${draft.consents?.whatsapp ? "checked" : ""}> OK to contact on WhatsApp</label>
        </fieldset>
      </section>
    </div>

    <footer class="review-foot">
      <p class="dest">Saving to <strong>${b.company_name}</strong> Â· Booth <strong>${b.booth_number}</strong> Â· ${b.event_name}</p>
      <div class="row gap wrap">
        ${raw(draft.allow_later ? '<button type="button" class="btn" id="save-later">Save card, review later</button>' : "")}
        <button type="submit" class="btn primary" name="action" value="save">Save lead</button>
      </div>
    </footer>
  </form>`, { wide: true });

  const el = m.el.querySelector("#review-form");
  const read = () => readForm(el, draft, mode);
  const update = () => {
    applyShowIf(el, questions);
    const d = read();
    m.el.querySelector("#score-hint").textContent = `score ${d.qualification.form_score} â†’ ${d.auto_priority}`;
  };
  el.addEventListener("input", update);
  el.addEventListener("change", update);
  update();
  m.el.querySelectorAll("[data-mode]").forEach((btn) => btn.addEventListener("click", async () => {
    mode = btn.dataset.mode;
    await store.setMeta(MODE_KEY, mode);
    m.el.querySelector("#q-area").hidden = mode === "quick";
    const qh = m.el.querySelector("#quick-hint"); if (qh) qh.hidden = mode !== "quick";
    m.el.querySelectorAll("[data-mode]").forEach((x) => { x.classList.toggle("on", x === btn); x.setAttribute("aria-pressed", String(x === btn)); });
    update();
  }));
  setTimeout(() => el.querySelector("input")?.focus(), 50);

  // Re-scan: drop this capture and start the same capture again
  m.el.querySelector("#rescan")?.addEventListener("click", () => {
    m.close();
    setTimeout(() => document.getElementById(draft.source === "card" ? "cap-card" : "cap-qr")?.click(), 0);
  });

  m.el.querySelector("#save-later")?.addEventListener("click", async () => {
    const d = read();
    await saveDraft(d, { status: "awaiting_card_review", queueItemId });
    m.close();
    toast("Card saved on this device. Review it in the Sync tab when online.", "info");
  });

  el.addEventListener("submit", async (e) => {
    e.preventDefault();
    const d = read();
    const err = validate(d, { mode, stdFields, questions, requireConsent });
    if (err) { toast(err, "error"); return; }
    el.querySelector('[type="submit"]').disabled = true;
    await saveDraft(d, { queueItemId });
    m.close();
    feedback("success");
    toast(`Saved to Booth ${b.booth_number}${d.qualification.needs_details ? " Â· details to complete later" : ""}${navigator.onLine ? "" : " â€” will sync when online"}`, "success");
    onSaved?.();
  });
  return m;
}

function readForm(el, draft, mode) {
  const f = new FormData(el);
  const form = state.form ?? { fields: [], settings: {} };
  const fields = form.fields ?? [];
  const questions = fields.filter((x) => x.kind !== "standard" && !x.hidden);
  const contact = { ...(draft.contact ?? {}) };
  for (const x of fields.filter((x) => x.kind === "standard" && !x.hidden)) contact[x.key] = (f.get(x.key) ?? "").toString().trim();
  const prior = draft.qualification?.answers ?? {};
  // Quick mode hides the questions but keeps whatever was already answered
  const answers = { ...prior, ...readAnswers(el, questions) };
  for (const k of Object.keys(answers)) if (isEmpty(answers[k])) delete answers[k];
  const labels = Object.fromEntries(questions.filter((x) => x.id in answers).map((x) => [x.id, x.label]));
  const sc = FB.score(fields, answers, form.settings);
  const answeredAny = questions.some((x) => x.id in answers);
  const needs = questions.length > 0 && (missingRequired(questions, answers).length > 0 || (mode === "quick" && !answeredAny));
  const chosen = f.get("priority") || null;
  return {
    ...draft,
    mode,
    contact,
    priority: chosen || sc.priority,
    priority_chosen: !!chosen,
    auto_priority: sc.priority,
    qualification: {
      ...(draft.qualification ?? {}),
      ...builtInCopies(answers),
      answers,
      answer_labels: { ...(draft.qualification?.answer_labels ?? {}), ...labels },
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
  const c = d.contact;
  if (!d.badge_payload && !c.full_name && !c.email && !c.phone) return "Add at least a name, email or phone.";
  for (const f of stdFields) if (f.required && !c[f.key]) return `${f.label} is required.`;
  if (c.email && !isValidEmail(c.email)) return "That email address looks wrong.";
  if (c.phone && !normalizePhone(c.phone, state.booth.event_settings?.default_country_code ?? "")) return "That phone number looks wrong. Include the country code.";
  if (mode !== "quick") {
    const miss = missingRequired(questions, d.qualification.answers);
    if (miss.length) return `Answer â€œ${miss[0].label}â€, or switch to Quick and complete it later.`;
  }
  if (requireConsent && !d.consents.data_collection) return "Tick the consent box after asking the visitor.";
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
    captured_offline: !navigator.onLine,
    badge_payload: d.badge_payload ?? null,
    contact: d.contact,
    confidence: d.confidence,
    qualification: d.qualification,
    priority: d.priority,
    lead_score: d.qualification?.form_score ?? null,
    note: d.note || null,
    consents,
    consent_flags: d.consents,
    files: d.files ?? [],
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
