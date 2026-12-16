import QRCode from "qrcode";
import { supabase, callFunction } from "../lib/supabase.js";
import { platform, APP_VERSION } from "../lib/platform.js";
import { state, isAdmin, isOrganizer, signOut, refreshExhibitorConfig, can } from "../state.js";
import { FB } from "../form.js";
import { t, LANGS, currentLang, setLang } from "../i18n.js";
import { openEventDashboard } from "./organizer.js";
import { DEFAULT_TEMPLATE, messageFor } from "./contact.js";
import { icon } from "./icons.js";
import * as sync from "../offline/sync.js";
import * as store from "../offline/store.js";
import { html, raw, $, toast, fmtDate } from "./dom.js";

const FEATURE_LABEL = { custom_form: "Your own lead form", form_logic: "Show/hide rules", nfc: "NFC cards", voice_notes: "Voice notes", ai: "AI summaries",
  google_sheets: "Google Sheets", crm: "CRM sync", kiosk: "Kiosk mode", roi: "ROI card", eod_email: "End-of-day email", team_reports: "Team reports" };

const CRM = [["google_sheets", "Google Sheets", "Every lead as a row in a Google Sheet that ExpoZentra creates in your Google Drive.", "google_sheets"],
  ["zoho", "Zoho CRM", "Every lead as a Lead in Zoho CRM (matched by email).", "crm"],
  ["hubspot", "HubSpot", "Every lead as a Contact in HubSpot, with the conversation as a note.", "crm"],
  ["salesforce", "Salesforce", "Every lead as a Lead in Salesforce (matched by email).", "crm"]];
const MODES = { all: "Every lead, straight away", hot_warm: "Only Hot and Warm leads", manual: "Only when sent from the lead page" };

export async function renderSettings(root, params = {}) {
  const b = state.booth;
  const cs = b.company_settings ?? {};
  const roleText = b.role === "organizer" ? "Organizer (capturing for this company)" : { exhibitor_admin: "Company admin", sales_manager: "Sales manager", booth_staff: "Booth staff" }[b.role] ?? b.role;
  const c = await sync.pendingCount();

  root.innerHTML = html`
  <section class="page">
    <header class="page-head"><div><h1>${t("nav.settings")}</h1><p class="muted">${b.company_name} · Booth ${b.booth_number} · ${b.event_name}</p></div></header>
    <div class="settings">

    ${raw(isAdmin() ? html`<article class="panel wide"><h3>${raw(icon("settings", 18))} Booth setup</h3>
      <p class="muted">These choices appear on every phone and laptop at your booth.</p>
      <form id="setup-form" class="setup-grid">
        <label>Your products or services <span class="hint">one per line; staff tick these for each visitor</span>
          <textarea name="products" rows="6" placeholder="Solar panels&#10;Inverters&#10;Batteries">${(cs.products ?? []).join("\n")}</textarea></label>
        <div class="stack">
          <label>Daily lead goal for the team <span class="hint">shown as a progress bar on Home; 0 = no goal</span>
            <input name="daily_goal" type="number" min="0" max="5000" value="${cs.daily_goal ?? 0}"></label>
          <label class="check"><input type="checkbox" name="staff_see_own_only" ${cs.staff_see_own_only ? "checked" : ""} ${b.controls?.staff_own_only_locked ? "disabled" : ""}>
            Booth staff see only the leads they captured or were given</label>
          ${raw(b.controls?.staff_own_only_locked ? '<p class="muted small">The organizer has set this for every company at this event.</p>' : "")}
          <p class="muted small">Admins and sales managers always see all of the company's leads.</p>
        </div>
        <label class="span-2">Thank-you message <span class="hint">filled into WhatsApp and email. You can use {first_name} {name} {visitor_company} {company} {event} {booth}</span>
          <textarea name="message_template" rows="3">${cs.message_template || DEFAULT_TEMPLATE}</textarea></label>
        <p class="span-2 preview" id="msg-preview"></p>
        <div class="span-2 row end"><button class="btn primary">Save setup</button></div>
      </form></article>

      <article class="panel wide"><h3>${raw(icon("target", 18))} ${t("settings.lead_form")}</h3>
        <p class="muted">What staff fill in after each scan. Points add up to the lead score; the organizer's questions are marked.</p>
        <div id="lead-form-box"></div></article>` : "")}

    ${raw(b.plan && b.role !== "organizer" ? html`<article class="panel"><h3>${raw(icon("card", 18))} Your plan</h3>
      <p><strong>${b.plan.label ?? "—"}</strong>${raw(b.plan.mode === "paid" && b.plan.source ? html` <span class="muted small">(${{ organizer: "given by the organizer", purchase: "bought", free: "free plan", standalone: "bought from ExpoZentra" }[b.plan.source] ?? b.plan.source})</span>` : "")}</p>
      <p class="muted small">${Number(b.plan.devices) > 0 ? `Up to ${b.plan.devices} scanner devices` : Number(b.plan.devices) === 0 ? "Unlimited scanner devices" : ""}</p>
      <ul class="plain feats">${raw(Object.entries(FEATURE_LABEL).map(([k, t]) => `<li class="${b.plan.features?.[k] ? "" : "muted"}">${b.plan.features?.[k] ? "✓" : "–"} ${t}</li>`).join(""))}</ul>
      ${raw(b.plan.mode === "paid" && b.plan.plan_key !== "enterprise" ? '<p class="muted small">Upgrade in the exhibitor portal › Lead Scanning (your company admin).</p>' : "")}
    </article>` : "")}

    ${raw(b.role !== "organizer" ? html`<article class="panel wide"><h3>${raw(icon("sync", 18))} Connections: CRM and Google Sheets</h3>
      <p class="muted">Leads are sent automatically every few minutes; changes to a lead are sent again. Deleted leads are never sent.</p>
      <div id="crm"><p class="muted">${t("common.loading")}</p></div></article>` : "")}

    ${raw(can("delete_leads") ? html`<article class="panel wide"><h3>${raw(icon("leads", 18))} ${t("settings.deleted")}</h3>
      <p class="muted">Deleted leads stay here for 30 days and can be restored. They are not counted anywhere meanwhile.</p>
      <div id="bin"><p class="muted">Loading…</p></div></article>` : "")}

    ${raw(isAdmin() || isOrganizer() ? html`<article class="panel"><h3>${raw(icon("leads", 18))} Add staff to this booth</h3>
      <p class="muted">Staff sign in, tap “Scan booth QR” and start capturing on their own phone. The code works for 3 days, up to 50 people.</p>
      <button class="btn primary" id="make-code">Show booth QR</button><div id="code-out"></div></article>` : "")}

    <article class="panel"><h3>${raw(icon("settings", 18))} ${t("settings.language")}</h3>
      <p class="muted">${t("settings.language_hint")}</p>
      <select id="lang-sel" aria-label="${t("settings.language")}">${raw(LANGS.map(([c, n]) => `<option value="${c}" ${c === currentLang() ? "selected" : ""}>${n}</option>`).join(""))}</select>
    </article>

    <article class="panel"><h3>${raw(icon("sync", 18))} This device</h3>
      <dl><div><dt>Signed in</dt><dd>${state.user.email ?? ""}</dd></div>
      <div><dt>Your role</dt><dd>${roleText}</dd></div>
      <div><dt>Device</dt><dd>${platform} · app ${APP_VERSION}</dd></div>
      <div><dt>Not synced yet</dt><dd>${c.pending + c.attention ? `${c.pending} waiting, ${c.attention} need a decision` : "Everything is synced"}</dd></div></dl>
      <div class="row gap wrap">
        <a class="btn" href="#/queue">Open sync</a>
        <button class="btn" id="refresh-config">Reload plan, form & products</button>
        <button class="btn" id="switch-booth">Switch company / booth</button>
        ${raw(isOrganizer() ? '<button class="btn" id="event-totals">Event totals</button>' : "")}
      </div>
      <button class="btn danger" id="logout">Sign out and clear this device</button>
    </article>

    ${raw(isAdmin() ? html`<article class="panel wide"><h3>${raw(icon("phone", 18))} Devices used at your booth</h3>
      <p class="muted">Lost a phone? Sign it out here. It deletes its saved leads the next time it connects.</p>
      <div id="devices"><p class="muted">Loading…</p></div></article>` : "")}
    </div>
  </section>`;

  $("#lang-sel").onchange = (e) => { setLang(e.target.value); location.reload(); };
  $("#switch-booth").onclick = async () => { await store.setMeta("booth", null); state.booth = null; location.hash = "#/home"; location.reload(); };
  $("#refresh-config").onclick = async () => { await refreshExhibitorConfig(); toast("Updated", "success"); };
  $("#logout").onclick = async () => {
    const n = (await sync.pendingCount());
    if (n.pending + n.attention > 0 && !confirm(`${n.pending + n.attention} captures are not synced yet and will be lost. Sign out anyway?`)) return;
    await signOut(); location.reload();
  };
  $("#event-totals")?.addEventListener("click", () => openEventDashboard(b.event_id, b.event_name));

  if (isAdmin() || isOrganizer()) {
    $("#make-code").onclick = async () => {
      const { data, error } = await supabase.rpc("lc_create_join_code", { p_booth: b.booth_id, p_valid_hours: 72, p_max_uses: 50 });
      if (error) return toast(error.message, "error");
      const url = await QRCode.toDataURL(data.qr_payload, { width: 320, margin: 1 });
      $("#code-out").innerHTML = html`<div class="join-qr"><img src="${url}" alt="Booth join QR"><p class="mono">${data.code}</p>
        <p class="muted small">Works until ${fmtDate(data.expires_at)}</p></div>`;
    };
  }
  // ---- connections (function lead-crm) ----
  if (params.crm) {
    toast(params.crm_status === "ok" ? `${(CRM.find((c) => c[0] === params.crm) ?? [, params.crm])[1]} is connected. Your leads are on their way.` : `Could not connect: ${params.crm_msg ?? "try again"}`, params.crm_status === "ok" ? "success" : "error", 7000);
    history.replaceState(null, "", "#/settings");
  }
  const loadCrm = async () => {
    const box = $("#crm"); if (!box) return;
    const { data, error } = await supabase.rpc("lc_crm_list", { p_company: b.company_id });
    if (error) { box.innerHTML = html`<p class="muted">${/lc_crm_list|could not find/i.test(error.message) ? "Needs the latest database update (140)." : error.message}</p>`; return; }
    const may = data?.may ?? {}, conns = data?.connections ?? [];
    const qs = (state.form?.fields ?? []).filter((f) => f.kind !== "standard" && !f.hidden);
    box.innerHTML = html`<div class="crm-grid">${raw(CRM.map(([key, name, text, feat]) => {
      const c = conns.find((x) => x.provider === key), planOk = !!may.features?.[feat];
      const status = c ? (c.status === "error" ? html`<span class="chip error">Needs attention</span>` : html`<span class="chip ok">Connected</span>`) : "";
      return html`<div class="crm-card" data-crm="${key}"><div class="row between"><strong>${name}</strong>${raw(status)}</div>
        <p class="muted small">${text}</p>
        ${raw(c ? html`<p class="small">${c.account ?? ""}${c.settings?.sheet_url ? raw(html` · <a href="${c.settings.sheet_url}" target="_blank" rel="noopener">Open the sheet</a>`) : ""}</p>
          <p class="small muted">${c.sent} sent · ${c.waiting} waiting${c.failed ? ` · ${c.failed} failed` : ""}${c.last_sync_at ? " · last " + fmtDate(c.last_sync_at) : ""}</p>
          ${raw(c.last_error ? html`<p class="notice warn small">${c.last_error}</p>` : "")}
          ${raw(may.may_connect ? html`<label class="small">Send<select data-mode>${raw(Object.entries(MODES).map(([v, l]) => `<option value="${v}" ${(c.settings?.mode ?? "all") === v ? "selected" : ""}>${l}</option>`).join(""))}</select></label>
            ${raw(key !== "google_sheets" && qs.length ? html`<details class="small"><summary>Map questions to ${name} fields (optional)</summary>
              ${raw(qs.map((f) => html`<label class="row gap"><span style="flex:1">${f.label}</span><input data-map="${f.id}" placeholder="API field name" value="${c.settings?.map?.[f.id] ?? ""}" style="max-width:12rem"></label>`).join(""))}
              <p class="muted small">Every answer is also in the description / note. A field name must exist in ${name} (e.g. a custom field's API name).</p>
              <button type="button" class="btn small" data-savemap>Save mapping</button></details>` : "")}
            <div class="row gap wrap"><button type="button" class="btn small" data-sync>Send now</button><button type="button" class="btn small" data-connect>Reconnect</button><button type="button" class="btn small danger" data-disconnect>Disconnect</button></div>` : "")}`
        : !planOk ? html`<p class="muted small">${feat === "crm" ? "Part of the Enterprise plan." : "Part of the Pro and Enterprise plans."} Upgrade in the exhibitor portal › Lead Scanning.</p>`
        : !may.may_connect ? html`<p class="muted small">Your company admin can connect it.</p>`
        : html`${raw(key === "zoho" ? html`<label class="small">Your Zoho data centre<select data-dc><option value="com">zoho.com (US / global)</option><option value="eu">zoho.eu (Europe)</option><option value="in">zoho.in (India)</option><option value="com.au">zoho.com.au</option><option value="jp">zoho.jp</option><option value="ca">zohocloud.ca</option><option value="sa">zoho.sa (Saudi Arabia)</option><option value="com.cn">zoho.com.cn</option></select></label>` : "")}
            ${raw(key === "salesforce" ? '<label class="check small"><input type="checkbox" data-sandbox> Sandbox (test.salesforce.com)</label>' : "")}
            <button type="button" class="btn primary small" data-connect>Connect ${name}</button>`)}
      </div>`;
    }).join(""))}</div>`;
  };
  $("#crm")?.addEventListener("click", async (e) => {
    const card = e.target.closest("[data-crm]"); if (!card) return;
    const provider = card.dataset.crm, btn = e.target.closest("button"); if (!btn) return;
    try {
      if (btn.hasAttribute("data-connect")) {
        btn.disabled = true;
        const r = await callFunction("lead-crm", { action: "start", company_id: b.company_id, provider, return_url: location.origin + location.pathname + "#/settings",
          options: { zoho_dc: card.querySelector("[data-dc]")?.value, salesforce_sandbox: !!card.querySelector("[data-sandbox]")?.checked } });
        location.href = r.url; return;
      }
      if (btn.hasAttribute("data-sync")) {
        btn.disabled = true;
        const r = await callFunction("lead-crm", { action: "sync", company_id: b.company_id }, { timeoutMs: 120000 });
        const x = r.results?.[provider] ?? {};
        toast(`${x.sent ?? 0} sent${x.failed ? `, ${x.failed} failed: ${x.errors?.[0] ?? ""}` : ""}`, x.failed ? "warn" : "success", 6000);
      }
      if (btn.hasAttribute("data-disconnect")) {
        if (!confirm("Disconnect? Leads already sent stay where they are.")) return;
        await callFunction("lead-crm", { action: "disconnect", company_id: b.company_id, provider });
      }
      if (btn.hasAttribute("data-savemap")) {
        const map = {}; card.querySelectorAll("[data-map]").forEach((i) => { if (i.value.trim()) map[i.dataset.map] = i.value.trim(); });
        await callFunction("lead-crm", { action: "settings", company_id: b.company_id, provider, settings: { mode: card.querySelector("[data-mode]")?.value, map } });
        toast("Mapping saved", "success");
      }
    } catch (err) { toast(err.message, "error", 7000); btn.disabled = false; }
    loadCrm();
  });
  $("#crm")?.addEventListener("change", async (e) => {
    const sel = e.target.closest("[data-mode]"); if (!sel) return;
    const card = e.target.closest("[data-crm]");
    const map = {}; card.querySelectorAll("[data-map]").forEach((i) => { if (i.value.trim()) map[i.dataset.map] = i.value.trim(); });
    try { await callFunction("lead-crm", { action: "settings", company_id: b.company_id, provider: card.dataset.crm, settings: { mode: sel.value, map } }); toast("Saved", "success"); }
    catch (err) { toast(err.message, "error"); }
  });
  loadCrm();

  // ---- deleted leads ----
  const loadBin = async () => {
    const box = $("#bin"); if (!box) return;
    const { data, error } = await supabase.rpc("lc_bin_list", { p_company: b.company_id });
    if (error) { box.innerHTML = html`<p class="muted">${/lc_bin_list|could not find/i.test(error.message) ? "Needs the latest database update (140)." : error.message}</p>`; return; }
    box.innerHTML = (data ?? []).length ? html`<ul class="q-list">${raw(data.map((r) => html`<li><div><strong>${r.full_name || "Unnamed lead"}</strong>
        <span class="muted small">${r.lead_code} · ${r.company_name ?? ""} · deleted ${fmtDate(r.deleted_at)}${r.deleted_by ? " by " + r.deleted_by : ""} · removed for good ${fmtDate(r.purge_after, false)}</span></div>
        <button class="btn small" data-restore="${r.lead_id}">Restore</button></li>`).join(""))}</ul>` : '<p class="muted">Nothing deleted.</p>';
  };
  $("#bin")?.addEventListener("click", async (e) => {
    const id = e.target.closest("[data-restore]")?.dataset.restore; if (!id) return;
    const { error } = await supabase.rpc("lc_restore_lead", { p_lead: id });
    error ? toast(error.message, "error", 6000) : (toast("Lead restored", "success"), loadBin());
  });
  loadBin();

  if (!isAdmin()) return;

  // ---- lead form ----
  const mountForm = () => {
    const box = $("#lead-form-box"), form = state.form ?? {};
    if (!box) return;
    if (form.legacy) { box.innerHTML = '<p class="muted">The lead form editor needs the latest database update (database/140-lead-scanning-pro.sql). Ask the organizer or ExpoZentra.</p>'; return; }
    if (!form.can_edit) {
      box.innerHTML = html`<p class="notice">Your plan uses the organizer's lead form. Upgrade to Pro in the exhibitor portal › Lead Scanning to add your own questions.</p>
        <ul class="q-list">${raw((form.fields ?? []).filter((f) => !f.hidden).map((f) => html`<li><div><strong>${f.label}</strong><span class="muted small">${f.kind === "standard" ? "Contact" : (FB.TYPES.find((t) => t[0] === f.type) ?? [, f.type])[1]}${f.required ? " · required" : ""}</span></div></li>`).join(""))}</ul>`;
      return;
    }
    const orgFields = (form.fields ?? []).filter((f) => f.source === "organizer");
    FB.mount(box, { mode: "company", fields: form.fields ?? [], settings: form.settings ?? {}, orgFields, controls: form.controls ?? {}, features: form.features ?? {},
      products: state.products,
      onSave: async (fields, settings) => {
        const clean = fields.map(({ source, legacy_id, ...f }) => f);
        const { error } = await supabase.rpc("lc_form_save", { p_event_key: null, p_company: b.company_id, p_fields: clean, p_settings: settings });
        if (error) throw new Error(error.message);
        await refreshExhibitorConfig();
      } });
  };
  mountForm();

  // ---- booth setup ----
  const form = $("#setup-form");
  const tplInput = form.querySelector('[name="message_template"]');
  const preview = () => {
    const sample = { full_name: "Sara Ahmed", company_name: "Beta Energy" };
    const saved = b.company_settings;
    b.company_settings = { ...(saved ?? {}), message_template: tplInput.value };
    $("#msg-preview").textContent = "Preview: " + messageFor(sample);
    b.company_settings = saved;
  };
  tplInput.addEventListener("input", preview);
  preview();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const { data: cur } = await supabase.from("lc_company_settings").select("settings").eq("company_id", b.company_id).maybeSingle();
    const settings = {
      ...(cur?.settings ?? {}),
      products: fd.get("products").toString().split(/[\n,]/).map((s) => s.trim()).filter(Boolean).slice(0, 60),
      daily_goal: Math.max(0, Number(fd.get("daily_goal")) || 0),
      staff_see_own_only: b.controls?.staff_own_only_locked ? !!cs.staff_see_own_only : fd.get("staff_see_own_only") === "on",
      message_template: fd.get("message_template").toString().trim(),
    };
    const { error } = await supabase.from("lc_company_settings")
      .upsert({ company_id: b.company_id, settings, updated_at: new Date().toISOString() }, { onConflict: "company_id" });
    if (error) return toast(error.message, "error");
    b.company_settings = settings;
    await store.setMeta("booth", b);
    await refreshExhibitorConfig();
    toast("Setup saved. Other devices pick it up the next time they open the app.", "success", 5000);
  };

  // ---- devices ----
  const loadDevices = async () => {
    const { data } = await supabase.from("lc_devices").select("id, platform, device_name, app_version, status, last_sync_at, user_id, created_at")
      .eq("company_id", b.company_id).order("last_sync_at", { ascending: false, nullsFirst: false });
    const { data: mem } = await supabase.rpc("lc_company_team", { p_company: b.company_id });
    const who = (id) => mem?.find((m) => m.user_id === id)?.display_name ?? "Team member";
    $("#devices").innerHTML = (data ?? []).length ? html`<div class="table-wrap"><table class="leads-table"><thead><tr><th>Device</th><th>Person</th><th>Last sync</th><th>Status</th><th></th></tr></thead><tbody>
      ${raw(data.map((d) => html`<tr><td>${d.device_name ?? d.platform}<div class="muted small">${d.platform} · ${d.app_version ?? ""}</div></td>
        <td>${who(d.user_id)}</td><td>${fmtDate(d.last_sync_at)}</td><td>${d.status === "active" ? "Active" : "Signed out"}</td>
        <td>${raw(d.status === "active" ? html`<button class="btn small danger" data-revoke="${d.id}">Sign out</button>` : "")}</td></tr>`).join(""))}
      </tbody></table></div>` : '<p class="muted">No devices yet.</p>';
  };
  $("#devices").onclick = async (e) => {
    const id = e.target.closest("[data-revoke]")?.dataset.revoke;
    if (!id || !confirm("Sign this device out? Its saved leads are wiped the next time it connects.")) return;
    const { error } = await supabase.rpc("lc_revoke_device", { p_device: id });
    error ? toast(error.message, "error") : (toast("Device signed out", "success"), loadDevices());
  };
  loadDevices();
}
