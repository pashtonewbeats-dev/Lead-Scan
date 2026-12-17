// Leads list (quick views, search, bulk actions, CSV export) and the lead page.
// Access is enforced by the database: queries only return leads the user may see.
import { supabase, callFunction } from "../lib/supabase.js";
import { state, isManager, can } from "../state.js";
import { FB, answerRows, builtInCopies } from "../form.js";
import { readAnswers, applyShowIf, missingRequired, questionsHtml } from "./scanner.js";
import { t } from "../i18n.js";
import { bindMedia, showMediaAnswer } from "./media.js";
import { animateIn } from "./anim.js";
import { aiPanelHtml, bindAiPanel } from "./ai-panel.js";
import { icon } from "./icons.js";
import { contactButtons, bindContactLogging, openFollowUp, completeTask } from "./contact.js";
import {
  html, raw, esc, $, $$, toast, modal, fmtDate, timeAgo, dueLabel, debounce, initials,
  STATUS_LABELS, SOURCE_LABELS, PIPELINE,
} from "./dom.js";

const PAGE = 30;
const COLS = "id, lead_code, full_name, company_name, job_title, email, phone, normalized_phone, country, source, priority, status, " +
  "lead_score, assigned_user_id, created_by, booth_id, last_activity_at, next_follow_up_at, first_captured_at, created_at, qualification";

const VIEWS = ["all", "today", "hot", "details", "uncontacted", "due", "mine", "captured", "converted"].map((k) => [k, "view." + k]);
const SORTS = [
  ["newest", "Newest first", "first_captured_at", false],
  ["score", "Highest score", "lead_score", false],
  ["activity", "Recent activity", "last_activity_at", false],
  ["followup", "Follow-up soonest", "next_follow_up_at", true],
];

const f = { view: "all", q: "", status: "", priority: "", source: "", from: "", to: "", sort: "newest", page: 0 };
let membersCache = null;

async function members() {
  if (membersCache) return membersCache;
  if (state.booth.role === "organizer") return (membersCache = []);
  const { data } = await supabase.rpc("lc_company_team", { p_company: state.booth.company_id });
  membersCache = data ?? [];
  return membersCache;
}
const memberName = (list, id) => list.find((m) => m.user_id === id)?.display_name ?? (id ? "Team member" : "");

function endOfToday() { const d = new Date(); d.setHours(23, 59, 59, 999); return d.toISOString(); }
function startOfToday() { const d = new Date(); d.setHours(0, 0, 0, 0); return d.toISOString(); }

function buildQuery(select = COLS, { count = true } = {}) {
  let q = supabase.from("lc_leads").select(select, count ? { count: "exact" } : undefined)
    .eq("company_id", state.booth.company_id).eq("event_id", state.booth.event_id);
  if (f.status !== "archived") q = q.is("archived_at", null);
  switch (f.view) {
    case "today": q = q.gte("first_captured_at", startOfToday()); break;
    case "hot": q = q.eq("priority", "hot"); break;
    case "hot_new": q = q.eq("priority", "hot").eq("status", "new"); break;
    case "details": q = q.eq("qualification->>needs_details", "true"); break;
    case "uncontacted": q = q.eq("status", "new"); break;
    case "due": q = q.lte("next_follow_up_at", endOfToday()); break;
    case "mine": q = q.eq("assigned_user_id", state.user.id); break;
    case "captured": q = q.eq("created_by", state.user.id); break;
    case "converted": q = q.eq("status", "converted"); break;
  }
  if (f.status) q = q.eq("status", f.status);
  if (f.priority) q = q.eq("priority", f.priority);
  if (f.source) q = q.eq("source", f.source);
  if (f.from) q = q.gte("first_captured_at", new Date(f.from).toISOString());
  if (f.to) q = q.lte("first_captured_at", new Date(f.to + "T23:59:59").toISOString());
  const s = f.q.replace(/[,%()*\\]/g, " ").trim();
  if (s) q = q.or(["full_name", "company_name", "email", "phone", "lead_code", "job_title"].map((c) => `${c}.ilike.%${s}%`).join(","));
  return q;
}

export async function renderLeads(root, params = {}) {
  // links from Home (e.g. #/leads?view=hot or ?status=qualified) start a fresh view
  if (params.view || params.status || params.priority) {
    Object.assign(f, { view: params.view ?? "all", status: params.status ?? "", priority: params.priority ?? "", source: "", from: "", to: "", q: "", page: 0 });
  }
  const advanced = !!(f.status || f.priority || f.source || f.from || f.to);

  root.innerHTML = html`
  <section class="page leads">
    <header class="page-head">
      <div><h1>${t("nav.leads")}</h1><p class="muted" id="lead-count">${t("common.loading")}</p></div>
      <div class="row gap wrap">
        <a class="btn primary" href="#/scan">${raw(icon("scan", 18))} ${t("nav.scan")}</a>
        ${raw(can("export") ? html`<button class="btn" id="export">${raw(icon("download", 18))} ${t("leads.export")}</button>` : "")}
      </div>
    </header>

    <div class="views" role="tablist">
      ${raw(VIEWS.map(([k, label]) => html`<button class="view-chip ${f.view === k ? "active" : ""}" data-view="${k}">${t(label)}</button>`).join(""))}
    </div>

    <div class="toolbar">
      <label class="search">${raw(icon("search", 18))}<input type="search" id="f-q" placeholder="${t("leads.search")}" value="${f.q}"></label>
      <select id="f-sort" aria-label="Sort">${raw(SORTS.map(([k, t]) => html`<option value="${k}" ${f.sort === k ? "selected" : ""}>${t}</option>`).join(""))}</select>
      <button class="btn ${advanced ? "active" : ""}" id="more-filters">${raw(icon("filter", 18))} Filters</button>
    </div>
    <div class="filters-more" id="filters-more" ${advanced ? "" : "hidden"}>
      <select id="f-status"><option value="">Any stage</option>
        ${raw(Object.entries(STATUS_LABELS).map(([v, t]) => html`<option value="${v}" ${f.status === v ? "selected" : ""}>${t}</option>`).join(""))}</select>
      <select id="f-priority"><option value="">Any priority</option>
        ${raw(["hot", "warm", "cold"].map((p) => html`<option value="${p}" ${f.priority === p ? "selected" : ""}>${p[0].toUpperCase() + p.slice(1)}</option>`).join(""))}</select>
      <select id="f-source"><option value="">Any capture method</option>
        ${raw(Object.entries(SOURCE_LABELS).map(([v, t]) => html`<option value="${v}" ${f.source === v ? "selected" : ""}>${t}</option>`).join(""))}</select>
      <label class="inline">From<input type="date" id="f-from" value="${f.from}"></label>
      <label class="inline">To<input type="date" id="f-to" value="${f.to}"></label>
      <button class="btn small" id="clear-filters">Clear</button>
    </div>

    <div class="bulk" id="bulk" hidden>
      <strong id="bulk-count"></strong>
      <select id="bulk-status"><option value="">Move to stage…</option>
        ${raw(Object.entries(STATUS_LABELS).map(([v, t]) => html`<option value="${v}">${t}</option>`).join(""))}</select>
      <select id="bulk-priority"><option value="">Set priority…</option><option value="hot">Hot</option><option value="warm">Warm</option><option value="cold">Cold</option></select>
      ${raw(isManager() ? '<select id="bulk-assign"><option value="">Assign to…</option></select>' : "")}
      ${raw(can("delete_leads") ? '<button class="btn small danger" id="bulk-delete">Delete</button>' : "")}
      <button class="btn small" id="bulk-clear">Cancel</button>
    </div>

    <div class="lead-list-head"><label class="check"><input type="checkbox" id="sel-all"> Select page</label></div>
    <ul class="lead-list" id="rows" aria-busy="true">${raw([0,1,2,3,4].map((i) => `<li class="skel" style="height:72px;--si:${i}"></li>`).join(""))}</ul>
    <div class="pager"><button class="btn" id="prev">Previous</button><span id="page-info"></span><button class="btn" id="next">Next</button></div>
  </section>`;

  const team = await members().catch(() => []);
  const assignSel = $("#bulk-assign");
  if (assignSel) assignSel.insertAdjacentHTML("beforeend", team.map((m) => html`<option value="${m.user_id}">${m.display_name ?? m.email}</option>`).join(""));

  const selected = new Set();

  const load = async () => {
    const [, , col, asc] = SORTS.find(([k]) => k === f.sort) ?? SORTS[0];
    const { data, count, error } = await buildQuery().order(col, { ascending: asc, nullsFirst: false })
      .range(f.page * PAGE, f.page * PAGE + PAGE - 1);
    const ul = $("#rows");
    if (!ul) return;
    if (error) { ul.innerHTML = html`<li class="error">${error.message}</li>`; return; }
    const total = count ?? 0;
    $("#lead-count").textContent = `${total} lead${total === 1 ? "" : "s"}${f.view !== "all" ? " in this view" : ""}`;
    $("#page-info").textContent = total > PAGE ? `${f.page * PAGE + 1}–${Math.min(total, (f.page + 1) * PAGE)} of ${total}` : "";
    $("#prev").hidden = $("#next").hidden = total <= PAGE;
    $("#prev").disabled = f.page === 0;
    $("#next").disabled = (f.page + 1) * PAGE >= total;
    ul.innerHTML = (data ?? []).map((l) => leadRow(l, team, selected.has(l.id))).join("") || emptyList();
    ul.setAttribute("aria-busy", "false");
    animateIn(ul);
  };

  const refresh = () => { f.page = 0; selected.clear(); syncBulk(); load(); };
  const syncBulk = () => { $("#bulk").hidden = selected.size === 0; $("#bulk-count").textContent = `${selected.size} selected`; };

  root.addEventListener("click", (e) => {
    const v = e.target.closest("[data-view]");
    if (v) {
      f.view = v.dataset.view;
      $$(".view-chip").forEach((c) => c.classList.toggle("active", c === v));
      refresh();
    }
  });
  $("#f-q").addEventListener("input", debounce((e) => { f.q = e.target.value; refresh(); }));
  $("#f-sort").onchange = (e) => { f.sort = e.target.value; refresh(); };
  $("#more-filters").onclick = () => { $("#filters-more").hidden = !$("#filters-more").hidden; };
  for (const [id, key] of [["f-status", "status"], ["f-priority", "priority"], ["f-source", "source"], ["f-from", "from"], ["f-to", "to"]]) {
    $("#" + id).onchange = (e) => { f[key] = e.target.value; refresh(); };
  }
  $("#clear-filters").onclick = () => {
    Object.assign(f, { status: "", priority: "", source: "", from: "", to: "" });
    for (const id of ["f-status", "f-priority", "f-source", "f-from", "f-to"]) $("#" + id).value = "";
    refresh();
  };
  $("#prev").onclick = () => { f.page--; load(); };
  $("#next").onclick = () => { f.page++; load(); };
  $("#rows").addEventListener("change", (e) => {
    if (!e.target.classList.contains("sel")) return;
    e.target.checked ? selected.add(e.target.value) : selected.delete(e.target.value);
    syncBulk();
  });
  $("#sel-all").onchange = (e) => {
    $$(".sel").forEach((c) => { c.checked = e.target.checked; e.target.checked ? selected.add(c.value) : selected.delete(c.value); });
    syncBulk();
  };
  $("#bulk-clear").onclick = () => { selected.clear(); $$(".sel").forEach((c) => (c.checked = false)); $("#sel-all").checked = false; syncBulk(); };
  const bulk = (field, msg) => async (e) => {
    if (!e.target.value) return;
    const { error } = await supabase.from("lc_leads").update({ [field]: e.target.value }).in("id", [...selected]);
    e.target.value = "";
    error ? toast(error.message, "error") : toast(msg, "success");
    refresh();
  };
  $("#bulk-status").onchange = bulk("status", "Stage updated");
  $("#bulk-priority").onchange = bulk("priority", "Priority updated");
  if (assignSel) assignSel.onchange = bulk("assigned_user_id", "Leads assigned");
  $("#export")?.addEventListener("click", exportCsv);
  $("#bulk-delete")?.addEventListener("click", async () => {
    if (!(await deleteLeads([...selected]))) return;
    refresh();
  });

  const unbind = bindContactLogging(root, load);
  await load();
  return unbind;
}

function leadRow(l, team, checked) {
  const interest = (l.qualification?.product_interest ?? []).slice(0, 3);
  const owner = memberName(team, l.assigned_user_id);
  return html`<li class="lead-row prio-row-${l.priority}" data-reveal>
    <input type="checkbox" class="sel" value="${l.id}" ${checked ? "checked" : ""} aria-label="Select ${l.full_name ?? "lead"}">
    <a class="avatar ${l.priority}" href="#/lead?id=${l.id}">${initials(l.full_name)}</a>
    <a class="lr-main" href="#/lead?id=${l.id}">
      <strong>${l.full_name || "Unnamed lead"}</strong>
      <span class="muted small">${[l.job_title, l.company_name, l.country].filter(Boolean).join(" · ")}</span>
      ${raw(interest.length || l.qualification?.needs_details ? `<span class="tags">${l.qualification?.needs_details ? `<span class="tag warn">${esc(t("view.details"))}</span>` : ""}${interest.map((p) => `<span class="tag">${esc(p)}</span>`).join("")}</span>` : "")}
    </a>
    <span class="lr-prio"><span class="prio-tag prio-${l.priority}">${l.priority}</span><span class="score" title="Lead score">${l.lead_score}</span></span>
    <span class="lr-stage"><span class="stage-pill st-${l.status}">${STATUS_LABELS[l.status] ?? l.status}</span>
      ${raw(owner ? html`<span class="muted small">${raw(icon("user", 12))} ${owner}</span>` : "")}</span>
    <span class="lr-when">
      ${raw(l.next_follow_up_at ? html`<span class="due ${new Date(l.next_follow_up_at) < new Date() ? "late" : ""}">${raw(icon("clock", 12))} ${dueLabel(l.next_follow_up_at)}</span>` : "")}
      <span class="muted small">${SOURCE_LABELS[l.source] ?? l.source} · ${timeAgo(l.first_captured_at)}</span></span>
    <span class="person-actions">${raw(contactButtons(l))}</span>
  </li>`;
}

function emptyList() {
  const msg = {
    today: "No leads captured today yet.", hot: "No hot leads yet. Mark visitors who are ready to buy as Hot.",
    uncontacted: "Every lead has been contacted. Well done.", due: "No follow-ups due today.",
    mine: "No leads are assigned to you.", details: "Every lead has its details. Leads saved in Quick mode show up here.", captured: "You have not captured any leads yet.", converted: "No won deals yet.",
  }[f.view] ?? (f.q ? `Nothing matches “${f.q}”.` : "No leads yet. Start by scanning a visitor.");
  return html`<li class="empty-state">${raw(icon("leads", 36))}<h3>${msg}</h3><a class="btn primary" href="#/scan">Scan a lead</a></li>`;
}

async function exportCsv() {
  toast("Preparing export…", "info");
  const rows = [];
  for (let from = 0; from < 20000; from += 1000) {
    const { data, error } = await buildQuery(COLS + ", website, address", { count: false })
      .order("first_captured_at", { ascending: false }).range(from, from + 999);
    if (error) return toast(error.message, "error");
    rows.push(...data);
    if (data.length < 1000) break;
  }
  if (!rows.length) return toast("Nothing to export in this view.", "warn");
  const team = await members().catch(() => []);
  // one column per question of the form (+ questions of older form versions that have answers), readable answers
  const qs = (state.form?.fields ?? []).filter((x) => x.kind !== "standard");
  const extra = new Map();
  for (const r of rows) for (const [k, lab] of Object.entries(r.qualification?.answer_labels ?? {})) if (!qs.some((x) => x.id === k) && !extra.has(k)) extra.set(k, lab);
  const cols = [...qs.map((x) => [x.id, x.label, x]), ...[...extra].map(([k, lab]) => [k, lab, null])];
  const headers = ["Lead ID", "Name", "Company", "Job title", "Email", "Phone", "Country", "Website", "Address", "Captured by",
    "Source", "Priority", "Score", "Stage", "Assigned to", ...cols.map((c) => c[1]), "Needs details", "Next follow-up", "Last activity", "Captured at"];
  const cell = (v) => {
    let s = Array.isArray(v) ? v.join("; ") : String(v ?? "");
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;              // block spreadsheet formula injection
    return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [headers.join(",")].concat(rows.map((l) => {
    const q = l.qualification ?? {};
    return [
      l.lead_code, l.full_name, l.company_name, l.job_title, l.email, l.phone, l.country, l.website, l.address,
      memberName(team, l.created_by), SOURCE_LABELS[l.source] ?? l.source, l.priority, l.lead_score,
      STATUS_LABELS[l.status] ?? l.status, memberName(team, l.assigned_user_id),
      ...cols.map(([k, , fld]) => {
        const v = q.answers?.[k] ?? (k === "product_interest" ? q.product_interest : q[k]);
        return FB.answerText(fld, v === true ? "yes" : v === false ? "no" : v);
      }),
      q.needs_details ? "Yes" : "", l.next_follow_up_at, l.last_activity_at, l.first_captured_at,
    ].map(cell).join(",");
  }));
  const blob = new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
  await supabase.rpc("lc_log_lead_access", { p_action: "export_leads", p_lead_ids: rows.map((r) => r.id), p_metadata: { rows: rows.length, format: "csv", view: f.view } });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `leads-${state.booth.company_name}-${f.view}-${new Date().toISOString().slice(0, 10)}.csv`.replace(/[^\w.-]+/g, "_");
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast(`Exported ${rows.length} leads`, "success");
}

// =====================================================================
// Lead page
// =====================================================================
const ACT_ICON = { capture: "scan", rescan: "scan", call: "phone", email: "mail", whatsapp: "whatsapp", meeting: "user",
  quotation: "card", status_change: "arrow", assignment: "user", note: "pen", other: "plus" };

export async function renderLeadDetail(root, params) {
  const id = params.id;
  root.innerHTML = '<div class="page"><div class="skeleton" style="height:180px"></div></div>';
  const { data: l, error } = await supabase.from("lc_leads").select("*, lc_booths(booth_number)").eq("id", id).maybeSingle();
  if (error || !l) { root.innerHTML = html`<div class="page"><a href="#/leads" class="back">${raw(icon("back", 16))} Leads</a><p class="error">Lead not found, or you do not have access to it.</p></div>`; return; }
  supabase.rpc("lc_log_lead_access", { p_action: "view_lead", p_lead_ids: [id] });

  const [team, notes, acts, tasks, atts, consents] = await Promise.all([
    members().catch(() => []),
    supabase.from("lc_lead_notes").select("*").eq("lead_id", id).order("created_at", { ascending: false }),
    supabase.from("lc_lead_activities").select("*").eq("lead_id", id).order("activity_date", { ascending: false }).limit(60),
    supabase.from("lc_lead_tasks").select("*").eq("lead_id", id).order("due_date"),
    supabase.from("lc_lead_attachments").select("*").eq("lead_id", id),
    supabase.from("lc_lead_consents").select("*").eq("lead_id", id).order("recorded_at", { ascending: false }),
  ]);
  const q = l.qualification ?? {};
  const openTasks = (tasks.data ?? []).filter((t) => t.status === "open");
  const doneTasks = (tasks.data ?? []).filter((t) => t.status !== "open");
  const info = (label, v) => (v ? html`<div><dt>${label}</dt><dd>${raw(v.__raw ? v.value : esc(v))}</dd></div>` : "");
  const idx = PIPELINE.indexOf(l.status);
  // answers in the form's order (the built-in questions keep their old places for leads captured before forms)
  const shown = answerRows(q, state.form).filter(([, , fid]) => fid !== "product_interest");
  const mediaType = (fid) => (state.form?.fields ?? []).find((x) => x.id === fid && ["photo", "voice", "signature"].includes(x.type))?.type ?? q.answer_media?.[fid];
  const answers = shown.map(([label, text, fid]) => mediaType(fid) && typeof q.answers?.[fid] === "string"
    ? html`<div><dt>${label}</dt><dd><span class="media-ans" data-mpath="${q.answers[fid]}" data-mtype="${mediaType(fid)}">${t("common.loading")}</span></dd></div>`
    : info(label, text)).join("");
  const timeline = [
    ...(notes.data ?? []).map((n) => ({ t: n.created_at, kind: "note", text: n.note, who: n.author_user_id })),
    ...(acts.data ?? []).map((a) => ({ t: a.activity_date, kind: a.activity_type, text: a.description, who: a.performed_by })),
  ].sort((a, b) => (a.t < b.t ? 1 : -1));
  const consentLabel = { data_collection: "Agreed to share details", email_marketing: "Marketing emails", whatsapp: "WhatsApp contact",
    promotional: "Promotions", data_sharing: "Shared via badge registration" };

  root.innerHTML = html`
  <section class="page lead-page">
    <a href="#/leads" class="back">${raw(icon("back", 16))} Leads</a>

    <header class="lead-hero">
      <div class="avatar xl ${l.priority}">${initials(l.full_name)}</div>
      <div class="lh-main">
        <h1>${l.full_name || "Unnamed lead"}</h1>
        <p class="muted">${[l.job_title, l.company_name, l.country].filter(Boolean).join(" · ")}</p>
        <p class="muted small">${l.lead_code} · ${SOURCE_LABELS[l.source] ?? l.source} · captured ${timeAgo(l.first_captured_at)}${raw(memberName(team, l.created_by) ? ` by ${esc(memberName(team, l.created_by))}` : "")}</p>
      </div>
      <div class="lh-side">
        <div class="seg prio-seg" role="radiogroup" aria-label="Priority">
          ${raw(["hot", "warm", "cold"].map((p) => html`<button class="seg-btn p-${p} ${l.priority === p ? "active" : ""}" data-priority="${p}">${p[0].toUpperCase() + p.slice(1)}</button>`).join(""))}
        </div>
        <span class="score big" title="Lead score out of 100">${l.lead_score}<small>/100</small></span>
      </div>
    </header>

    <div class="action-bar">
      ${raw(contactButtons(l, { labels: true }))}
      <button class="act-btn labeled" id="add-fu">${raw(icon("tasks", 18))}<span>Follow-up</span></button>
      <button class="act-btn labeled" id="add-note">${raw(icon("pen", 18))}<span>Note</span></button>
      <button class="act-btn labeled" id="d-edit">${raw(icon("user", 18))}<span>Edit details</span></button>
    </div>

    <nav class="stepper" aria-label="Sales stage">
      ${raw(PIPELINE.map((s, i) => html`<button class="step ${i < idx ? "past" : ""} ${i === idx ? "current" : ""} ${s === "converted" ? "won" : ""}" data-status="${s}">
        <span class="step-dot">${raw(i < idx ? icon("check", 12) : String(i + 1))}</span><span class="step-l">${STATUS_LABELS[s]}</span></button>`).join(""))}
    </nav>
    <div class="row gap wrap stage-extra">
      ${raw(l.status === "lost" ? '<span class="stage-pill st-lost">Lost</span>' : '<button class="btn small" data-status="lost">Mark as lost</button>')}
      ${raw(l.status === "archived" ? '<button class="btn small" data-status="new">Restore lead</button>' : '<button class="btn small danger" data-status="archived">Archive</button>')}
      ${raw(can("delete_leads") ? `<button class="btn small danger" id="d-delete">${esc(t("lead.delete"))}</button>` : "")}
      ${raw(isManager() ? html`<label class="inline">Owner <select id="d-assign"><option value="">Unassigned</option>
        ${raw(team.map((m) => html`<option value="${m.user_id}" ${l.assigned_user_id === m.user_id ? "selected" : ""}>${m.display_name ?? m.email}</option>`).join(""))}</select></label>` : "")}
    </div>

    <div class="lead-grid">
      <div class="lead-col">
        <article class="panel"><h3>${raw(icon("target", 18))} What they need
            <button class="btn small" id="d-answers">${q.needs_details ? t("lead.complete") : t("lead.edit_answers")}</button></h3>
          ${raw(q.needs_details ? `<p class="notice warn">${esc(t("lead.needs_notice"))}</p>` : "")}
          ${raw((q.product_interest ?? []).length ? `<div class="tags lg">${q.product_interest.map((p) => `<span class="tag">${esc(p)}</span>`).join("")}</div>` : '<p class="muted">No product interest recorded.</p>')}
          <dl>
            ${raw(answers || ([
              info("Buying intention", { immediate: "Ready to buy now", planned: "Planned purchase", researching: "Just researching" }[q.purchase_intention] ?? q.purchase_intention),
              info("Timeline", { within_30_days: "Within 30 days", within_90_days: "Within 3 months", within_6_months: "Within 6 months", later: "Later" }[q.timeline] ?? q.timeline),
              info("Budget", q.budget ? q.budget + (q.budget_confirmed ? " (confirmed)" : "") : ""),
              info("Decision maker", q.decision_maker ? "Yes" : "")].join("")))}
            ${raw(info("Competitors", q.competitors))}
          </dl></article>

        <article class="panel"><h3>${raw(icon("pen", 18))} Notes and history</h3>
          <form id="note-form" class="composer">
            <textarea name="note" rows="2" placeholder="What did you discuss? What did you promise?" required></textarea>
            <div class="row gap end">
              <select name="type" aria-label="Type"><option value="note">Note</option><option value="call">Call</option><option value="meeting">Meeting</option>
                <option value="quotation">Quotation sent</option><option value="email">Email</option><option value="whatsapp">WhatsApp</option></select>
              <button class="btn primary small">Save</button>
            </div>
          </form>
          <ul class="timeline">
            ${raw(timeline.map((e) => html`<li><span class="tl-ic">${raw(icon(ACT_ICON[e.kind] ?? "plus", 14))}</span>
              <div><span class="tl-kind">${e.kind.replace(/_/g, " ")}</span>${raw(memberName(team, e.who) ? ` <span class="muted small">by ${esc(memberName(team, e.who))}</span>` : "")}
              <p>${e.text ?? ""}</p></div><span class="muted small" title="${fmtDate(e.t)}">${timeAgo(e.t)}</span></li>`).join("") || '<li class="muted">No history yet.</li>')}
          </ul></article>
      </div>

      <div class="lead-col side">
        ${raw(aiPanelHtml())}
        <article class="panel"><h3>${raw(icon("tasks", 18))} Follow-ups</h3>
          <ul class="task-list compact">${raw(openTasks.map((t) => html`<li class="${new Date(t.due_date) < new Date() ? "overdue" : ""}">
            <button class="tick" data-task-done="${t.id}" aria-label="Mark done">${raw(icon("check", 14))}</button>
            <span class="task-main"><strong>${t.task_title}</strong></span>
            <span class="due ${new Date(t.due_date) < new Date() ? "late" : ""}">${dueLabel(t.due_date)}</span></li>`).join("")
            || '<li class="muted">No follow-up planned. Leads with a planned next step convert far more often.</li>')}</ul>
          ${raw(doneTasks.length ? `<p class="muted small">${doneTasks.length} completed</p>` : "")}
          <button class="btn small" id="add-fu-2">${raw(icon("plus", 14))} Plan a follow-up</button></article>

        <article class="panel"><h3>${raw(icon("user", 18))} Contact</h3><dl>
          ${raw(info("Email", l.email ? raw(html`<a href="mailto:${l.email}">${l.email}</a>`) : ""))}
          ${raw(info("Phone", l.phone ? raw(html`<a href="tel:${l.normalized_phone ?? l.phone}">${l.phone}</a>`) : ""))}
          ${raw(info("Website", l.website))}${raw(info("Address", l.address))}
          ${raw(info("Booth", l.lc_booths?.booth_number))}${raw(info("Captured offline", l.captured_offline ? "Yes, synced later" : ""))}
        </dl></article>

        ${raw((atts.data ?? []).length ? html`<article class="panel"><h3>${raw(icon("card", 18))} Business card and files</h3>
          <div id="att-view" class="att-view"></div>
          <div class="atts">${raw(atts.data.map((a) => html`<button class="btn small" data-path="${a.storage_path}">${a.attachment_type.replace("_", " ")}</button>`).join(""))}</div></article>` : "")}

        <article class="panel" id="crm-panel" hidden><h3>${raw(icon("sync", 18))} CRM</h3><ul class="plain" id="crm-status"></ul>
          <button class="btn small" id="crm-send">Send to CRM now</button></article>

        <article class="panel"><h3>${raw(icon("check", 18))} Consent</h3><ul class="plain">
          ${raw((consents.data ?? []).map((c) => html`<li><span class="consent-tag ${c.consent_status}">${c.consent_status === "granted" ? "Yes" : "No"}</span>
            ${consentLabel[c.consent_type] ?? c.consent_type}<span class="muted small"> · ${fmtDate(c.recorded_at)}</span></li>`).join("") || '<li class="muted">No consent recorded.</li>')}
        </ul><p class="muted small">Only send marketing messages when “Marketing emails” or “WhatsApp contact” says Yes.</p></article>
      </div>
    </div>
  </section>`;

  const reload = () => renderLeadDetail(root, { id });
  bindAiPanel(root, l, reload);
  // opened from the scan list ("Details"): go straight to the questions
  if (params.details) { history.replaceState(null, "", `#/lead?id=${id}`); setTimeout(() => root.querySelector("#d-answers")?.click(), 50); }
  const update = async (patch, msg) => {
    const { error } = await supabase.from("lc_leads").update(patch).eq("id", id);
    error ? toast(error.message, "error") : toast(msg, "success");
    return !error;
  };
  root.onclick = async (e) => {
    const p = e.target.closest("[data-priority]");
    if (p && p.dataset.priority !== l.priority) { if (await update({ priority: p.dataset.priority }, "Priority updated")) reload(); return; }
    const s = e.target.closest("[data-status]");
    if (s && s.dataset.status !== l.status) {
      if (s.dataset.status === "archived" && !confirm("Archive this lead? It disappears from lists but can be restored.")) return;
      if (await update({ status: s.dataset.status }, `Moved to ${STATUS_LABELS[s.dataset.status]}`)) reload();
      return;
    }
    const t = e.target.closest("[data-task-done]");
    if (t) { t.disabled = true; if (await completeTask(t.dataset.taskDone)) reload(); return; }
    const att = e.target.closest("[data-path]");
    if (att) showAttachment(att.dataset.path, id);
  };
  $("#d-assign")?.addEventListener("change", async (e) => { if (await update({ assigned_user_id: e.target.value || null }, "Owner updated")) reload(); });
  $("#add-fu").onclick = $("#add-fu-2").onclick = () => openFollowUp(l, reload);
  $("#add-note").onclick = () => { const ta = root.querySelector("#note-form textarea"); ta.scrollIntoView({ behavior: "smooth", block: "center" }); ta.focus(); };
  $("#d-edit").onclick = () => editLead(l, reload);
  $("#d-answers").onclick = () => editAnswers(l, reload);
  $("#d-delete")?.addEventListener("click", async () => { if (await deleteLeads([l.id])) location.hash = "#/leads"; });
  $("#note-form").onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const text = fd.get("note").toString().trim(), type = fd.get("type");
    const { error } = type === "note"
      ? await supabase.from("lc_lead_notes").insert({ lead_id: id, note: text, author_user_id: state.user.id })
      : await supabase.from("lc_lead_activities").insert({ lead_id: id, activity_type: type, description: text, performed_by: state.user.id });
    if (error) return toast(error.message, "error");
    if (type !== "note" && l.status === "new") await update({ status: "contacted" }, "Saved and marked contacted");
    reload();
  };
  root.querySelectorAll("[data-mpath]").forEach((x) => showMediaAnswer(x, x.dataset.mpath, x.dataset.mtype));
  // CRM / Google Sheets status of this lead (database/140, function lead-crm)
  supabase.rpc("lc_crm_list", { p_company: l.company_id }).then(async ({ data }) => {
    if (!data?.connections?.length) return;
    const { data: st } = await supabase.rpc("lc_crm_lead_status", { p_lead: id });
    const NAMES = { google_sheets: "Google Sheets", zoho: "Zoho CRM", hubspot: "HubSpot", salesforce: "Salesforce" };
    $("#crm-panel").hidden = false;
    $("#crm-status").innerHTML = data.connections.map((c) => { const x = (st ?? []).find((y) => y.provider === c.provider);
      return html`<li><strong>${NAMES[c.provider]}</strong> · ${x ? (x.status === "sent" ? "sent " + timeAgo(x.synced_at) : x.status === "failed" ? "failed: " + (x.error ?? "") : "waiting") : "waiting"}</li>`; }).join("");
    $("#crm-send").onclick = async (e) => {
      e.target.disabled = true;
      try { await callFunction("lead-crm", { action: "push", lead_id: id }, { timeoutMs: 60000 }); toast("Sent", "success"); reload(); }
      catch (err) { toast(err.message, "error", 7000); e.target.disabled = false; }
    };
  });
  const front = (atts.data ?? []).find((a) => a.attachment_type === "card_front");
  if (front) showAttachment(front.storage_path, id, true);
  return bindContactLogging(root, reload);
}

async function showAttachment(path, leadId, quiet = false) {
  const { data, error } = await supabase.storage.from("lead-files").createSignedUrl(path, 300);
  const box = $("#att-view");
  if (!box) return;
  if (error) { if (!quiet) toast("You do not have access to this file.", "error"); return; }
  supabase.rpc("lc_log_lead_access", { p_action: "download_attachment", p_lead_ids: [leadId], p_metadata: { path } });
  box.innerHTML = /\.(jpe?g|png|webp)$/i.test(path)
    ? html`<img class="card-preview" src="${data.signedUrl}" alt="Business card photo">`
    : html`<a class="btn small" href="${data.signedUrl}" target="_blank" rel="noopener">Open file</a>`;
}

function editLead(l, onDone) {
  const fields = [["full_name", "Full name"], ["company_name", "Company"], ["job_title", "Job title"], ["email", "Email"],
    ["phone", "Phone"], ["website", "Website"], ["country", "Country"], ["address", "Address"]];
  const m = modal(html`<form id="edit-form" class="stack"><h2>Edit contact details</h2><div class="grid2">
    ${raw(fields.map(([k, label]) => html`<label>${label}<input name="${k}" value="${l[k] ?? ""}"></label>`).join(""))}</div>
    <div class="row gap end"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Save</button></div></form>`);
  m.el.querySelector("#edit-form").onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const patch = Object.fromEntries(fields.map(([k]) => [k, (fd.get(k) ?? "").toString().trim() || null]));
    const { error } = await supabase.from("lc_leads").update(patch).eq("id", l.id);
    if (error) return toast(error.message, "error");
    m.close(); toast("Details saved", "success"); onDone();
  };
}

/** Delete leads: they go to the bin for 30 days (Settings › Deleted leads) and are not counted anywhere meanwhile. */
export async function deleteLeads(ids) {
  if (!ids.length) return false;
  if (!confirm(`Delete ${ids.length === 1 ? "this lead" : ids.length + " leads"}? ${ids.length === 1 ? "It goes" : "They go"} to Settings › Deleted leads for 30 days and can be restored there.`)) return false;
  const { data, error } = await supabase.rpc("lc_delete_leads", { p_ids: ids, p_reason: null });
  if (error) { toast(/lc_delete_leads|could not find/i.test(error.message) ? "Deleting needs the latest database update (140). Archive the lead instead." : error.message, "error", 6000); return false; }
  toast(`${data} lead${data === 1 ? "" : "s"} deleted. Restore from Settings › Deleted leads within 30 days.`, "success", 5000);
  return true;
}

/** Answer (or change) the form's questions for a lead, e.g. one saved in Quick mode. */
function editAnswers(l, onDone) {
  const q = l.qualification ?? {};
  const form = state.form ?? { fields: [], settings: {} };
  const questions = (form.fields ?? []).filter((x) => x.kind !== "standard" && !x.hidden);
  if (!questions.length) return toast("Your lead form has no questions.", "info");
  const val = (fid) => q.answers?.[fid] ?? (fid === "product_interest" ? q.product_interest : fid === "decision_maker" && q.decision_maker != null ? (q.decision_maker ? "yes" : "no") : q[fid]);
  const draftLike = { qualification: { ...q, answers: Object.fromEntries(questions.map((x) => [x.id, val(x.id)]).filter(([, v]) => v != null)) } };
  const m = modal(html`<form id="ans-form" class="review stack" novalidate><header class="review-head"><h2>${q.needs_details ? t("lead.complete") : t("lead.edit_answers")}</h2>
      <button type="button" class="icon-btn" data-close aria-label="Close">✕</button></header>
    <p class="muted small">${l.full_name || "Unnamed lead"}${l.company_name ? " · " + l.company_name : ""}</p>
    <div class="review-qual" id="ans-area"></div>
    <div class="row gap end"><span class="muted small" id="ans-score"></span><button type="button" class="btn" data-close>${t("common.cancel")}</button><button class="btn primary">${t("lead.save_answers")}</button></div></form>`, { wide: true });
  const el = m.el.querySelector("#ans-form");
  m.el.querySelector("#ans-area").innerHTML = questionsHtml(questions, draftLike.qualification.answers);
  bindMedia(el, async (fid, blob, ext, type) => {
    if (!navigator.onLine) throw new Error(t("media.online_needed"));
    const path = `${l.company_id}/${l.submission_id ?? l.id}/answer_${fid}-${Date.now().toString(36)}.${ext}`;
    const { error } = await supabase.storage.from("lead-files").upload(path, blob, { contentType: type, upsert: false });
    if (error) throw new Error(error.message);
    return path;
  });
  const upd = () => { const a = applyShowIf(el, questions); const s = FB.score(form.fields, a, form.settings); m.el.querySelector("#ans-score").textContent = `score ${s.score} → ${s.priority}`; };
  el.addEventListener("input", upd); el.addEventListener("change", upd); upd();
  el.onsubmit = async (e) => {
    e.preventDefault();
    const answers = readAnswers(el, questions);
    for (const k of Object.keys(answers)) if (answers[k] == null || answers[k] === "" || (Array.isArray(answers[k]) && !answers[k].length)) delete answers[k];
    const miss = missingRequired(questions, answers);
    const sc = FB.score(form.fields, answers, form.settings);
    const labels = Object.fromEntries(questions.filter((x) => x.id in answers).map((x) => [x.id, x.label]));
    const media = Object.fromEntries(questions.filter((x) => x.id in answers && ["photo", "voice", "signature"].includes(x.type)).map((x) => [x.id, x.type]));
    const { error } = await supabase.rpc("lc_save_answers", { p_lead: l.id, p_answers: answers, p_labels: labels,
      p_priority: sc.priority, p_score: sc.score, p_needs_details: miss.length > 0,
      p_extra: { ...builtInCopies(answers), form_score: sc.score, answer_media: { ...(q.answer_media ?? {}), ...media } } });
    if (error) return toast(/lc_save_answers|could not find/i.test(error.message) ? "Saving answers needs the latest database update (140)." : error.message, "error", 6000);
    m.close();
    toast(miss.length ? `Saved. Still to answer: ${miss.map((x) => x.label).join(", ")}` : "Details complete", miss.length ? "info" : "success", 5000);
    onDone();
  };
}
