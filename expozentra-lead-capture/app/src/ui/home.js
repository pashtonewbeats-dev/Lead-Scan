// Home: the exhibitor's dashboard. One screen that answers
// "How is our booth doing today, and who should we talk to next?"
import { supabase } from "../lib/supabase.js";
import { state, isAdmin, isManager } from "../state.js";
import * as sync from "../offline/sync.js";
import * as store from "../offline/store.js";
import { icon } from "./icons.js";
import { contactButtons, bindContactLogging, openFollowUp, completeTask } from "./contact.js";
import { html, raw, esc, $, toast, timeAgo, dueLabel, fmtDate, initials, PIPELINE, STATUS_LABELS, SOURCE_LABELS } from "./dom.js";
import { animateIn } from "./anim.js";

const greeting = () => { const h = new Date().getHours(); return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening"; };
// The exhibitor's first name from the portal (company_users / team_members via
// lc_booth_context), then sign-in metadata. Never the email address.
const firstName = () => {
  const m = state.user?.user_metadata ?? {};
  const n = state.booth?.user_first_name || m.first_name || m.given_name || m.full_name || m.name || "";
  const f = String(n).trim().split(/\s+/)[0];
  return f ? f.replace(/^./, (c) => c.toUpperCase()) : "";
};

export async function renderHome(root, _params, { go }) {
  root.innerHTML = html`<div class="home" aria-busy="true">
    <div class="skel" style="height:120px;border-radius:14px"></div>
    <section class="stat-row" aria-hidden="true">
      <div class="skel" style="height:96px;--si:0"></div>
      <div class="skel" style="height:96px;--si:1"></div>
      <div class="skel" style="height:96px;--si:2"></div>
      <div class="skel" style="height:96px;--si:3"></div>
    </section>
    <div class="dash-grid" aria-hidden="true">
      <div class="skel span-2" style="height:200px;--si:1"></div>
      <div class="skel" style="height:200px;--si:2"></div>
    </div>
  </div>`;

  let data = null, offlineNote = null;
  const load = async () => {
    const { data: d, error } = await supabase.rpc("lc_company_home", { p_company: state.booth.company_id });
    if (error || !d) {
      const cached = await store.getMeta("home_cache");
      if (cached?.company_id === state.booth.company_id) { data = cached.data; offlineNote = `Offline — figures from ${timeAgo(cached.at)}`; }
      else { data = null; offlineNote = error?.message ?? "Could not load the dashboard."; }
    } else {
      data = d; offlineNote = null;
      store.setMeta("home_cache", { company_id: state.booth.company_id, at: new Date().toISOString(), data: d });
    }
    const local = await sync.pendingCount();
    if (!root.isConnected) return;
    root.innerHTML = view(data, local, offlineNote);
    animateIn(root);
  };

  await load();
  const unbindContact = bindContactLogging(root, load);

  root.addEventListener("click", async (e) => {
    const t = e.target.closest("[data-go]");
    if (t) { e.preventDefault(); const [r, q] = t.dataset.go.split("?"); go(r, Object.fromEntries(new URLSearchParams(q ?? ""))); return; }
    const fu = e.target.closest("[data-followup]");
    if (fu) { openFollowUp({ id: fu.dataset.followup, full_name: fu.dataset.name }, load); return; }
    const task = e.target.closest("[data-task-done]");
    if (task) { task.disabled = true; if (await completeTask(task.dataset.taskDone)) { toast("Done", "success"); load(); } }
  });

  const onSync = () => load();
  sync.events.addEventListener("synced", onSync);
  const timer = setInterval(load, 60_000);
  return () => { unbindContact(); clearInterval(timer); sync.events.removeEventListener("synced", onSync); };
}

// ---------------------------------------------------------------------
function view(d, local, note) {
  const b = state.booth;
  const hero = html`
  <section class="hero" data-reveal>
    <div class="hero-text">
      <p class="eyebrow">${b.event_name}</p>
      <h1>${greeting()}${firstName() ? ", " + firstName() : ""}</h1>
      <p class="muted">${b.company_name} · Booth ${b.booth_number}${raw(d?.last_capture_at ? ` · last lead ${esc(timeAgo(d.last_capture_at))}` : "")}</p>
    </div>
    <div class="hero-actions">
      <a class="btn primary big" href="#/scan">${raw(icon("scan"))} Scan a lead</a>
      <a class="btn big" href="#/scan?action=manual">${raw(icon("pen"))} Add manually</a>
    </div>
    ${raw(local.pending + local.attention > 0 ? html`<a class="hero-sync" href="#/queue">${raw(icon("sync", 16))}
      ${local.pending} waiting to sync${local.attention ? html` · <strong>${local.attention} need a decision</strong>` : ""}</a>` : "")}
  </section>`;

  if (!d) return html`<div class="home">${raw(hero)}<p class="notice warn">${note}</p></div>`;

  const t = d.today, tot = d.totals, fu = d.follow_ups;
  const empty = tot.leads === 0 && local.pending === 0;
  const delta = t.leads - (d.yesterday?.leads ?? 0);
  const deltaText = d.yesterday?.leads ? `${delta >= 0 ? "+" : ""}${delta} vs yesterday` : "first leads of the show";
  const due = (fu.overdue ?? 0) + (fu.today ?? 0);

  const tiles = html`
  <section class="stat-row">
    <a class="stat" href="#/leads?view=today" data-reveal>
      <span class="stat-label">${raw(icon("leads", 16))} Leads today</span>
      <strong class="stat-num"><span data-count="${t.leads}">${t.leads}</span></strong>
      <span class="stat-sub ${delta < 0 ? "down" : "up"}">${d.daily_goal ? `${Math.min(100, Math.round((t.leads / d.daily_goal) * 100))}% of today's goal · ` : ""}${deltaText}</span>
    </a>
    <a class="stat stat-hot" href="#/leads?view=hot" data-reveal>
      <span class="stat-label">${raw(icon("flame", 16))} Hot leads</span>
      <strong class="stat-num"><span data-count="${t.hot}">${t.hot}</span><small> today</small></strong>
      <span class="stat-sub">${tot.hot} hot in total</span>
    </a>
    <a class="stat ${tot.hot_not_contacted ? "stat-warn" : ""}" href="#/leads?view=uncontacted" data-reveal>
      <span class="stat-label">${raw(icon("clock", 16))} Not contacted yet</span>
      <strong class="stat-num"><span data-count="${tot.not_contacted}">${tot.not_contacted}</span></strong>
      <span class="stat-sub">${tot.hot_not_contacted ? `${tot.hot_not_contacted} of them are hot` : "no hot leads waiting"}</span>
    </a>
    <a class="stat ${fu.overdue ? "stat-danger" : ""}" href="#/followups" data-reveal>
      <span class="stat-label">${raw(icon("tasks", 16))} Follow-ups due</span>
      <strong class="stat-num"><span data-count="${due}">${due}</span></strong>
      <span class="stat-sub">${fu.overdue ? `${fu.overdue} overdue` : `${fu.next_7_days} more this week`}</span>
    </a>
  </section>`;

  if (empty) return html`<div class="home">${raw(hero)}${raw(note ? html`<p class="notice warn">${note}</p>` : "")}${raw(gettingStarted())}</div>`;

  return html`<div class="home">
    ${raw(hero)}
    ${raw(note ? html`<p class="notice warn">${note}</p>` : "")}
    ${raw(tiles)}
    <div class="dash-grid">
      ${raw(card("Today, hour by hour", "", hourChart(d) + goalBar(d), "span-2"))}
      ${raw(card("Lead quality", "", quality(tot) + sources(d.by_source)))}
      ${raw(card("Hot leads waiting for you", `<a href="#/leads?view=hot" class="link">All hot leads ${icon("arrow", 14)}</a>`, hotQueue(d.hot_queue, tot.hot_not_contacted), "span-2"))}
      ${raw(card("Follow-ups due", `<a href="#/followups" class="link">All follow-ups ${icon("arrow", 14)}</a>`, followUps(fu)))}
      ${raw(card("Sales pipeline", `<span class="muted small">all leads, click a stage</span>`, pipeline(d.pipeline, tot.leads), "span-2"))}
      ${raw(card("Team today", "", team(d.team_today)))}
      ${raw((d.by_day ?? []).length > 1 ? card("Leads per day", "", dayChart(d.by_day), "span-3") : "")}
    </div>
  </div>`;
}

function card(title, side, body, cls = "") {
  return `<article class="dash-card ${cls}" data-reveal><header><h3>${esc(title)}</h3>${side}</header>${body}</article>`;
}

function hourChart(d) {
  const rows = d.by_hour_today ?? [];
  const nowH = new Date().getHours();
  const hours = rows.map((r) => r.hour);
  const from = Math.min(9, ...hours), to = Math.max(Math.min(nowH, 21), 17, ...hours);
  const max = Math.max(1, ...rows.map((r) => r.count));
  const bars = [];
  for (let h = from; h <= to; h++) {
    const c = rows.find((r) => r.hour === h)?.count ?? 0;
    bars.push(html`<div class="hbar ${h === nowH ? "now" : ""}" title="${h}:00 — ${c} leads">
      <span class="hbar-val">${c || ""}</span><span class="hbar-fill" style="height:${Math.round((c / max) * 100)}%" data-grow></span>
      <em>${h}</em></div>`);
  }
  const peak = rows.reduce((a, r) => (r.count > (a?.count ?? 0) ? r : a), null);
  return `<div class="hchart">${bars.join("")}</div>
    <p class="muted small">${peak ? `Busiest so far: ${peak.hour}:00–${peak.hour + 1}:00 (${peak.count} leads). Plan breaks outside that hour.` : "No leads yet today."}</p>`;
}

function goalBar(d) {
  if (!d.daily_goal) {
    return isAdmin() ? `<p class="small"><a href="#/settings" class="link">${icon("target", 14)} Set a daily lead goal for your team</a></p>` : "";
  }
  const pct = Math.min(100, Math.round((d.today.leads / d.daily_goal) * 100));
  const left = Math.max(0, d.daily_goal - d.today.leads);
  return html`<div class="goal">
    <div class="row between"><span>${raw(icon("target", 16))} Daily goal</span><strong>${d.today.leads} / ${d.daily_goal}</strong></div>
    <div class="goal-track"><span style="width:${pct}%" class="${pct >= 100 ? "done" : ""}"></span></div>
    <p class="muted small">${left ? `${left} more leads to reach today's goal.` : "Goal reached. Great work, team."}</p></div>`;
}

function quality(tot) {
  const all = Math.max(1, tot.hot + tot.warm + tot.cold);
  const seg = (k, v) => v ? `<span class="q-${k}" style="width:${(v / all) * 100}%"></span>` : "";
  return html`<div class="qbar">${raw(seg("hot", tot.hot) + seg("warm", tot.warm) + seg("cold", tot.cold))}</div>
    <ul class="legend">
      <li><a href="#/leads?view=hot"><i class="dot q-hot"></i>Hot <strong>${tot.hot}</strong></a></li>
      <li><a href="#/leads?priority=warm"><i class="dot q-warm"></i>Warm <strong>${tot.warm}</strong></a></li>
      <li><a href="#/leads?priority=cold"><i class="dot q-cold"></i>Cold <strong>${tot.cold}</strong></a></li>
    </ul>`;
}

function sources(by) {
  const entries = Object.entries(by ?? {}).sort((a, b) => b[1] - a[1]);
  if (!entries.length) return "";
  const ic = { qr: "scan", card: "card", nfc: "nfc", manual: "pen" };
  return html`<h4 class="sub-h">How leads were captured</h4><ul class="src-list">
    ${raw(entries.map(([k, v]) => html`<li>${raw(icon(ic[k] ?? "plus", 16))}<span>${SOURCE_LABELS[k] ?? k}</span><strong>${v}</strong></li>`).join(""))}</ul>`;
}

function hotQueue(list, totalWaiting) {
  if (!list?.length) return `<div class="empty-mini">${icon("check", 22)}<p>No hot leads are waiting. Every hot visitor has been contacted.</p></div>`;
  const rows = list.map((l) => {
    const interest = Array.isArray(l.product_interest) ? l.product_interest.slice(0, 2) : [];
    return html`<li class="person">
      <a class="avatar hot" href="#/lead?id=${l.id}">${initials(l.full_name)}</a>
      <a class="person-main" href="#/lead?id=${l.id}">
        <strong>${l.full_name || "Unnamed lead"}</strong>
        <span class="muted small">${[l.job_title, l.company_name].filter(Boolean).join(" · ")}</span>
        ${raw(interest.length ? `<span class="tags">${interest.map((p) => `<span class="tag">${esc(p)}</span>`).join("")}</span>` : "")}
      </a>
      <span class="person-meta"><span class="score" title="Lead score">${l.lead_score}</span><span class="muted small">${timeAgo(l.first_captured_at)}</span></span>
      <span class="person-actions">${raw(contactButtons({ ...l, status: "new" }))}
        <button class="act-btn" data-followup="${l.id}" data-name="${l.full_name ?? ""}" title="Add follow-up" aria-label="Add follow-up">${raw(icon("tasks", 18))}</button></span>
    </li>`;
  }).join("");
  const more = totalWaiting > list.length ? html`<p class="small"><a href="#/leads?view=hot_new" class="link">${totalWaiting - list.length} more hot leads waiting</a></p>` : "";
  return `<ul class="people">${rows}</ul>${more}`;
}

function followUps(fu) {
  if (!fu.items?.length) {
    return `<div class="empty-mini">${icon("tasks", 22)}<p>Nothing due today.${fu.next_7_days ? ` ${fu.next_7_days} coming up this week.` : ""}</p></div>`;
  }
  return `<ul class="task-list">${fu.items.map((k) => html`<li class="${k.overdue ? "overdue" : ""}">
    <button class="tick" data-task-done="${k.id}" title="Mark done" aria-label="Mark done">${raw(icon("check", 14))}</button>
    <a class="task-main" href="#/lead?id=${k.lead_id}"><strong>${k.task_title}</strong>
      <span class="muted small">${k.full_name || "Lead"}${k.company_name ? " · " + k.company_name : ""}</span></a>
    <span class="due ${k.overdue ? "late" : ""}">${dueLabel(k.due_date)}</span>
    <span class="person-actions">${raw(contactButtons({ id: k.lead_id, full_name: k.full_name, phone: k.phone, normalized_phone: k.normalized_phone, email: k.email, status: "contacted" }))}</span>
  </li>`).join("")}</ul>`;
}

function pipeline(p, total) {
  const max = Math.max(1, ...PIPELINE.map((s) => p?.[s] ?? 0));
  const steps = PIPELINE.map((s) => {
    const c = p?.[s] ?? 0;
    return html`<a class="stage ${s === "converted" ? "won" : ""}" href="#/leads?status=${s}">
      <span class="stage-n">${c}</span><span class="stage-bar"><span style="width:${(c / max) * 100}%"></span></span>
      <span class="stage-l">${STATUS_LABELS[s]}</span></a>`;
  }).join("");
  const lost = p?.lost ? html`<a class="link small" href="#/leads?status=lost">${p.lost} lost</a>` : "";
  const conv = total ? Math.round(((p?.converted ?? 0) / total) * 100) : 0;
  return `<div class="pipeline">${steps}</div><p class="muted small">Conversion so far: <strong>${conv}%</strong> ${lost}</p>`;
}

function team(rows) {
  if (!rows?.length) return `<div class="empty-mini">${icon("trophy", 22)}<p>Team results appear after the first lead today.</p></div>`;
  const max = Math.max(1, ...rows.map((r) => r.leads));
  return `<ol class="team">${rows.slice(0, 8).map((r, i) => html`<li class="${r.is_me ? "me" : ""}">
    <span class="rank">${i + 1}</span><span class="tname">${r.name}${r.is_me ? " (you)" : ""}</span>
    <span class="tbar"><span style="width:${(r.leads / max) * 100}%"></span></span>
    <strong>${r.leads}</strong>${raw(r.hot ? `<span class="hot-n" title="hot">${icon("flame", 12)}${r.hot}</span>` : '<span class="hot-n"></span>')}
  </li>`).join("")}</ol>`;
}

function dayChart(days) {
  const max = Math.max(1, ...days.map((d) => d.count));
  return `<div class="dchart">${days.map((d) => html`<div class="dbar" title="${fmtDate(d.day, false)}: ${d.count} leads, ${d.hot} hot">
    <span class="hbar-val">${d.count}</span>
    <span class="dfill" style="height:${(d.count / max) * 100}%" data-grow><span class="dhot" style="height:${d.count ? (d.hot / d.count) * 100 : 0}%"></span></span>
    <em>${new Date(d.day).toLocaleDateString(undefined, { day: "2-digit", month: "short" })}</em></div>`).join("")}</div>
    <p class="muted small"><i class="dot q-hot"></i> hot part of each day</p>`;
}

function gettingStarted() {
  const steps = [
    ["Capture your first visitor", "Scan a badge, photograph a business card, or type the details. It takes about 10 seconds.",
      '<a class="btn primary" href="#/scan">Scan a lead</a>'],
  ];
  if (isAdmin()) {
    steps.push(
      ["Add your products and questions", "Staff then tick what each visitor is interested in, and every lead gets a score automatically.",
        '<a class="btn" href="#/settings">Open setup</a>'],
      ["Bring your booth team", "Show the booth QR code. Staff scan it once and start capturing on their own phones.",
        '<a class="btn" href="#/settings">Booth QR</a>'],
      ["Set a daily goal", "A visible target keeps the team motivated during long show days.",
        '<a class="btn" href="#/settings">Set goal</a>'],
    );
  } else if (!isManager()) {
    steps.push(["Ask about hot leads", "Mark the visitors who are ready to buy as Hot. Your sales team calls them first.", ""]);
  }
  return html`<section class="dash-card getting-started">
    <header><h3>Get your booth ready</h3></header>
    <ol class="steps">${raw(steps.map(([title, text, action], i) =>
      html`<li><span class="step-n">${i + 1}</span><div><strong>${title}</strong><p class="muted">${text}</p></div>${raw(action)}</li>`).join(""))}
    </ol></section>`;
}
