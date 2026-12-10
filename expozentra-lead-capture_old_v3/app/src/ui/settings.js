import QRCode from "qrcode";
import { supabase } from "../lib/supabase.js";
import { platform, APP_VERSION } from "../lib/platform.js";
import { state, isAdmin, isOrganizer, signOut, refreshExhibitorConfig } from "../state.js";
import { openEventDashboard } from "./organizer.js";
import { DEFAULT_TEMPLATE, messageFor } from "./contact.js";
import { icon } from "./icons.js";
import * as sync from "../offline/sync.js";
import * as store from "../offline/store.js";
import { html, raw, $, toast, fmtDate } from "./dom.js";

const QTYPES = { single_choice: "Pick one", multi_choice: "Pick several", boolean: "Yes / No", rating: "Rating 1–5", text: "Free text" };

export async function renderSettings(root) {
  const b = state.booth;
  const cs = b.company_settings ?? {};
  const roleText = b.role === "organizer" ? "Organizer (capturing for this company)" : { exhibitor_admin: "Company admin", sales_manager: "Sales manager", booth_staff: "Booth staff" }[b.role] ?? b.role;
  const c = await sync.pendingCount();

  root.innerHTML = html`
  <section class="page">
    <header class="page-head"><div><h1>Settings</h1><p class="muted">${b.company_name} · Booth ${b.booth_number} · ${b.event_name}</p></div></header>
    <div class="settings">

    ${raw(isAdmin() ? html`<article class="panel wide"><h3>${raw(icon("settings", 18))} Booth setup</h3>
      <p class="muted">These choices appear on every phone and laptop at your booth.</p>
      <form id="setup-form" class="setup-grid">
        <label>Your products or services <span class="hint">one per line; staff tick these for each visitor</span>
          <textarea name="products" rows="6" placeholder="Solar panels&#10;Inverters&#10;Batteries">${(cs.products ?? []).join("\n")}</textarea></label>
        <div class="stack">
          <label>Daily lead goal for the team <span class="hint">shown as a progress bar on Home; 0 = no goal</span>
            <input name="daily_goal" type="number" min="0" max="5000" value="${cs.daily_goal ?? 0}"></label>
          <label class="check"><input type="checkbox" name="staff_see_own_only" ${cs.staff_see_own_only ? "checked" : ""}>
            Booth staff see only the leads they captured or were given</label>
          <p class="muted small">Admins and sales managers always see all of the company's leads.</p>
        </div>
        <label class="span-2">Thank-you message <span class="hint">filled into WhatsApp and email. You can use {first_name} {name} {visitor_company} {company} {event} {booth}</span>
          <textarea name="message_template" rows="3">${cs.message_template || DEFAULT_TEMPLATE}</textarea></label>
        <p class="span-2 preview" id="msg-preview"></p>
        <div class="span-2 row end"><button class="btn primary">Save setup</button></div>
      </form></article>

      <article class="panel wide"><h3>${raw(icon("target", 18))} Questions for each visitor</h3>
        <p class="muted">Shown on the capture screen after the contact details. Points are added to the lead score (80+ is Hot, 50+ is Warm).</p>
        <ul class="q-list" id="q-list"><li class="muted">Loading…</li></ul>
        <form id="q-form" class="q-form">
          <input name="question" placeholder="e.g. Project size" required>
          <select name="type" id="q-type">${raw(Object.entries(QTYPES).map(([k, t]) => `<option value="${k}">${t}</option>`).join(""))}</select>
          <input name="options" id="q-options" placeholder="Options with points: Small, Medium=5, Large=10">
          <input name="yes_points" id="q-yes" type="number" min="0" max="100" placeholder="Points if Yes" hidden>
          <button class="btn">${raw(icon("plus", 16))} Add question</button>
        </form></article>` : "")}

    ${raw(isAdmin() || isOrganizer() ? html`<article class="panel"><h3>${raw(icon("leads", 18))} Add staff to this booth</h3>
      <p class="muted">Staff sign in, tap “Scan booth QR” and start capturing on their own phone. The code works for 3 days, up to 50 people.</p>
      <button class="btn primary" id="make-code">Show booth QR</button><div id="code-out"></div></article>` : "")}

    <article class="panel"><h3>${raw(icon("sync", 18))} This device</h3>
      <dl><div><dt>Signed in</dt><dd>${state.user.email ?? ""}</dd></div>
      <div><dt>Your role</dt><dd>${roleText}</dd></div>
      <div><dt>Device</dt><dd>${platform} · app ${APP_VERSION}</dd></div>
      <div><dt>Not synced yet</dt><dd>${c.pending + c.attention ? `${c.pending} waiting, ${c.attention} need a decision` : "Everything is synced"}</dd></div></dl>
      <div class="row gap wrap">
        <a class="btn" href="#/queue">Open sync</a>
        <button class="btn" id="refresh-config">Reload products & questions</button>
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
  if (!isAdmin()) return;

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
      staff_see_own_only: fd.get("staff_see_own_only") === "on",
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

  // ---- questions ----
  const loadQs = async () => {
    const { data } = await supabase.from("lc_questions").select("*").eq("company_id", b.company_id).eq("active", true).order("sort_order");
    const describe = (q) => q.type === "boolean" ? `Yes = ${q.score_rules?.true ?? 0} points`
      : (q.options ?? []).map((o) => (q.score_rules?.[o] ? `${o} (${q.score_rules[o]})` : o)).join(", ");
    $("#q-list").innerHTML = (data ?? []).map((q) => html`<li><div><strong>${q.question}</strong>
      <span class="muted small">${QTYPES[q.type]}${describe(q) ? " · " + describe(q) : ""}</span></div>
      <button class="btn small danger" data-remove-q="${q.id}">Remove</button></li>`).join("")
      || '<li class="muted">No questions yet. Good first questions: “Project size”, “Wants a site visit”, “Current supplier”.</li>';
  };
  const typeSel = $("#q-type");
  const syncType = () => {
    const t = typeSel.value;
    $("#q-options").hidden = !["single_choice", "multi_choice"].includes(t);
    $("#q-yes").hidden = t !== "boolean";
  };
  typeSel.onchange = syncType; syncType();
  $("#q-form").onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const type = fd.get("type");
    const options = [], score_rules = {};
    if (["single_choice", "multi_choice"].includes(type)) {
      for (const part of fd.get("options").toString().split(",")) {
        const [name, pts] = part.split("=").map((s) => s.trim());
        if (!name) continue;
        options.push(name);
        if (Number(pts)) score_rules[name] = Number(pts);
      }
      if (options.length < 2) return toast("Add at least two options, separated by commas.", "warn");
    }
    if (type === "boolean" && Number(fd.get("yes_points"))) score_rules.true = Number(fd.get("yes_points"));
    const { error } = await supabase.from("lc_questions").insert({
      company_id: b.company_id, question: fd.get("question").toString().trim(), type, options, score_rules, sort_order: Date.now() % 1e6,
    });
    if (error) return toast(error.message, "error");
    e.target.reset(); syncType(); loadQs(); refreshExhibitorConfig();
    toast("Question added", "success");
  };
  $("#q-list").onclick = async (e) => {
    const id = e.target.closest("[data-remove-q]")?.dataset.removeQ;
    if (!id || !confirm("Remove this question? Answers already saved stay on the leads.")) return;
    const { error } = await supabase.from("lc_questions").update({ active: false }).eq("id", id);
    error ? toast(error.message, "error") : (loadQs(), refreshExhibitorConfig());
  };
  loadQs();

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
