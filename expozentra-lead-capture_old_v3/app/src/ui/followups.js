// Follow-ups: every promise made at the booth, grouped by when it is due.
import { supabase } from "../lib/supabase.js";
import { state, isManager } from "../state.js";
import { icon } from "./icons.js";
import { contactButtons, bindContactLogging, completeTask } from "./contact.js";
import { html, raw, $, toast, dueLabel, fmtDate } from "./dom.js";

const SEL = "id, task_title, due_date, status, completed_at, assigned_user_id, lead_id, " +
  "lc_leads!inner(id, full_name, company_name, job_title, phone, normalized_phone, email, priority, status, company_id, archived_at)";

export async function renderFollowUps(root) {
  let scope = isManager() ? "all" : "mine";
  let showDone = false;

  root.innerHTML = html`<section class="page">
    <header class="page-head">
      <div><h1>Follow-ups</h1><p class="muted">Every promise made at the booth, in the order it is due.</p></div>
      <div class="seg" role="tablist">
        <button class="seg-btn" data-scope="mine">Mine</button>
        <button class="seg-btn" data-scope="all">Everyone</button>
      </div>
    </header>
    <div id="fu-body"><div class="skeleton" style="height:200px"></div></div>
    <p><button class="btn small" id="toggle-done">Show completed</button></p>
    <div id="fu-done"></div>
  </section>`;

  const load = async () => {
    let q = supabase.from("lc_lead_tasks").select(SEL)
      .eq("lc_leads.company_id", state.booth.company_id).is("lc_leads.archived_at", null)
      .eq("status", "open").order("due_date", { ascending: true, nullsFirst: false }).limit(300);
    if (scope === "mine") q = q.eq("assigned_user_id", state.user.id);
    const { data, error } = await q;
    const body = $("#fu-body");
    if (!body) return;
    root.querySelectorAll("[data-scope]").forEach((b) => b.classList.toggle("active", b.dataset.scope === scope));
    if (error) { body.innerHTML = html`<p class="error">${error.message}</p>`; return; }
    body.innerHTML = grouped(data ?? []);
    if (showDone) loadDone();
  };

  const loadDone = async () => {
    let q = supabase.from("lc_lead_tasks").select(SEL).eq("lc_leads.company_id", state.booth.company_id)
      .eq("status", "done").order("completed_at", { ascending: false }).limit(20);
    if (scope === "mine") q = q.eq("assigned_user_id", state.user.id);
    const { data } = await q;
    $("#fu-done").innerHTML = (data ?? []).length
      ? html`<h3>Recently completed</h3><ul class="task-list done">${raw(data.map((k) => row(k, true)).join(""))}</ul>`
      : '<p class="muted">Nothing completed yet.</p>';
  };

  root.addEventListener("click", async (e) => {
    const s = e.target.closest("[data-scope]");
    if (s) { scope = s.dataset.scope; load(); return; }
    if (e.target.closest("#toggle-done")) {
      showDone = !showDone;
      e.target.closest("#toggle-done").textContent = showDone ? "Hide completed" : "Show completed";
      showDone ? loadDone() : ($("#fu-done").innerHTML = "");
      return;
    }
    const t = e.target.closest("[data-task-done]");
    if (t) {
      t.disabled = true;
      const reopen = t.dataset.reopen === "1";
      if (await completeTask(t.dataset.taskDone, !reopen)) { toast(reopen ? "Reopened" : "Done", "success"); load(); }
    }
  });
  const unbind = bindContactLogging(root, load);
  await load();
  return unbind;
}

function grouped(items) {
  if (!items.length) {
    return `<div class="empty-state">${icon("tasks", 36)}<h3>No open follow-ups</h3>
      <p class="muted">Open a lead and tap <strong>Follow-up</strong> to plan the next step, such as sending a quotation tomorrow at 10.</p></div>`;
  }
  const now = new Date();
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  const day = 864e5;
  const groups = [
    ["Overdue", (d) => d < now, "late"],
    ["Today", (d) => d < new Date(+start + day), ""],
    ["Tomorrow", (d) => d < new Date(+start + 2 * day), ""],
    ["This week", (d) => d < new Date(+start + 7 * day), ""],
    ["Later", () => true, ""],
  ];
  const buckets = groups.map(() => []);
  for (const k of items) {
    const d = k.due_date ? new Date(k.due_date) : null;
    const i = d ? groups.findIndex(([, test]) => test(d)) : groups.length - 1;
    buckets[i].push(k);
  }
  return groups.map(([label, , cls], i) => buckets[i].length ? html`
    <section class="fu-group ${cls}"><h3>${label} <span class="count">${buckets[i].length}</span></h3>
    <ul class="task-list">${raw(buckets[i].map((k) => row(k)).join(""))}</ul></section>` : "").join("");
}

function row(k, done = false) {
  const l = k.lc_leads ?? {};
  const late = !done && k.due_date && new Date(k.due_date) < new Date();
  return html`<li class="${late ? "overdue" : ""} ${done ? "is-done" : ""}">
    <button class="tick ${done ? "ticked" : ""}" data-task-done="${k.id}" data-reopen="${done ? "1" : "0"}"
      title="${done ? "Reopen" : "Mark done"}" aria-label="${done ? "Reopen" : "Mark done"}">${raw(icon("check", 14))}</button>
    <a class="task-main" href="#/lead?id=${k.lead_id}"><strong>${k.task_title}</strong>
      <span class="muted small">${l.full_name || "Lead"}${l.company_name ? " · " + l.company_name : ""}
        ${raw(l.priority === "hot" ? ' <span class="prio-tag prio-hot">hot</span>' : "")}</span></a>
    <span class="due ${late ? "late" : ""}">${done ? "done " + fmtDate(k.completed_at) : dueLabel(k.due_date)}</span>
    <span class="person-actions">${raw(done ? "" : contactButtons({ ...l, id: k.lead_id }))}</span>
  </li>`;
}
