import "./styles.css";
import { supabase } from "./lib/supabase.js";
import { platform } from "./lib/platform.js";
import { state, loadSession, refreshExhibitorConfig, leaveBooth, signOut } from "./state.js";
import * as sync from "./offline/sync.js";
import { html, raw, esc, toast, $ } from "./ui/dom.js";
import { renderLogin, renderBoothPicker } from "./ui/auth.js";
import { renderScanner } from "./ui/scanner.js";
import { renderLeads, renderLeadDetail } from "./ui/leads.js";
import { renderQueue, runPendingCardOcr } from "./ui/queue.js";
import { renderSettings } from "./ui/settings.js";
import { renderHome } from "./ui/home.js";
import { renderFollowUps } from "./ui/followups.js";
import { icon } from "./ui/icons.js";
import { t, applyLang } from "./i18n.js";

applyLang();

const app = document.getElementById("app");
document.documentElement.dataset.platform = platform;

const routes = {
  home: renderHome,
  followups: renderFollowUps,
  scan: renderScanner,
  leads: renderLeads,
  lead: renderLeadDetail,
  queue: renderQueue,
  settings: renderSettings,
};

let cleanup = null;
let renderSeq = 0;

export function go(route, params = {}) {
  const q = new URLSearchParams(params).toString();
  location.hash = `#/${route}${q ? "?" + q : ""}`;
}

function parseHash() {
  const [path, query] = location.hash.replace(/^#\/?/, "").split("?");
  return { route: path || "home", params: Object.fromEntries(new URLSearchParams(query ?? "")) };
}

async function render() {
  // Renders can overlap (hash change + auth event). Only the newest one may keep
  // its listeners; older ones are cleaned up as soon as they finish.
  const seq = ++renderSeq;
  if (typeof cleanup === "function") { try { cleanup(); } catch { /* */ } }
  cleanup = null;
  const keep = (c) => {
    if (seq !== renderSeq) { if (typeof c === "function") c(); return; }
    cleanup = c;
  };

  if (!state.user) { keep(await renderLogin(app, { onDone: boot })); return; }
  if (!state.booth) {
    keep(await renderBoothPicker(app, { onDone: () => { if (location.hash !== "#/home") go("home"); else render(); } }));
    return;
  }
  applyBranding();
  if (state.booth.blocked) { renderNoAccess(); return; }

  const { route, params } = parseHash();
  const view = routes[route] ?? renderHome;
  app.innerHTML = shell(route);
  bindShell();
  await updateCounts();
  if (seq !== renderSeq) return;
  keep(await view($("#view"), params, { go, rerender: render }));
}

function shell(active) {
  const b = state.booth;
  const cur = active === "lead" ? "leads" : active;
  const item = (id, label, ic, cls = "") =>
    `<a href="#/${id}" class="nav-item ${cls} ${cur === id ? "active" : ""}" data-tab="${id}" ${cur === id ? 'aria-current="page"' : ""}>
      ${icon(ic, 22)}<span>${esc(label)}</span>${id === "queue" || id === "settings" ? `<span class="badge" data-queue-badge hidden></span>` : ""}</a>`;
  return html`
  <div class="layout">
    <aside class="sidebar">
      <div class="brand"><img src="${esc(b.event_logo || "./images/expozentra-logo-cropped.png")}" alt="${esc(b.event_name || "ExpoZentra")}" onerror="this.onerror=null;this.src='./images/expozentra-logo-cropped.png'"></div>
      <div class="side-ctx" title="Leads captured here are saved to this company and booth">
        <strong>${b.company_name}</strong>
        <span>Booth ${b.booth_number}</span>
        <span class="muted">${b.event_name}</span>
      </div>
      <nav class="nav" aria-label="Main">
        ${raw(item("home", t("nav.home"), "home", "m-show"))}
        ${raw(item("leads", t("nav.leads"), "leads", "m-show"))}
        ${raw(item("scan", t("nav.scan"), "scan", "m-show m-scan"))}
        ${raw(item("followups", t("nav.followups"), "tasks", "m-show"))}
        ${raw(item("queue", t("nav.sync"), "sync", "m-hide"))}
        ${raw(item("settings", t("nav.settings"), "settings", "m-show m-more"))}
      </nav>
      <div class="side-foot">
        <span class="conn ${state.online ? "on" : "off"}" id="conn" role="button" tabindex="0" title="${t("conn.tap")}">${raw(icon("wifi", 14))}<span>${state.online ? t("conn.online") : t("conn.offline")}</span></span>
        <a class="pending" id="pending-pill" href="#/queue" hidden></a>
        <span class="who muted small">${state.user.email ?? ""}</span>
      </div>
    </aside>
    <header class="mbar">
      <div><strong>${b.company_name}</strong><span class="muted small"> · Booth ${b.booth_number}</span></div>
      <a class="pending" id="pending-pill-m" href="#/queue" hidden></a>
      <span class="conn-dot ${state.online ? "on" : "off"}" id="conn-m" title="${state.online ? t("conn.online") : t("conn.offline")}"></span>
    </header>
    <main id="view" class="view"></main>
  </div>`;
}

/** Lead scanning is off for this event (or the booth/company access is gone): no scanning, only this message. */
function renderNoAccess() {
  const b = state.booth;
  app.innerHTML = html`
  <section class="auth">
    <div class="auth-card">
      <h1>You don't have access</h1>
      <p>${b.blocked}</p>
      <p class="muted small">${b.company_name ?? ""}${b.event_name ? " · " + b.event_name : ""}</p>
      <p class="muted small">Access is set in the ExpoZentra portal (app.expozentra.com). Leads already captured on this device stay saved here and are sent once your company has access again.</p>
      <div class="stack">
        <button class="btn primary" id="na-retry">Check again</button>
        <button class="btn" id="na-other">Choose another company</button>
      </div>
      <p class="muted small">Signed in as ${state.user?.email ?? ""} · <a href="#" id="na-logout">Sign out</a></p>
    </div>
  </section>`;
  $("#na-retry").onclick = async (e) => {
    e.target.disabled = true;
    await refreshExhibitorConfig();
    if (state.booth?.blocked) { toast(`Still no access. ${state.booth.blocked}`, "warn", 6000); e.target.disabled = false; }
    else { toast("Lead scanning is on again.", "success"); render(); }
  };
  $("#na-other").onclick = async () => { await leaveBooth(); render(); };
  $("#na-logout").onclick = async (e) => { e.preventDefault(); await signOut(); location.reload(); };
}

// check again with the server when the app comes back into view, so a switch-off (or back on) shows at once
let lastCheck = 0;
async function recheckAccess() {
  if (!state.booth || !navigator.onLine || Date.now() - lastCheck < 30000) return;
  lastCheck = Date.now();
  const was = !!state.booth.blocked;
  await refreshExhibitorConfig();
  if (!!state.booth?.blocked !== was) render();
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") recheckAccess(); });
// and every 5 minutes while the app is open, so a company switched off in the portal stops scanning soon
setInterval(() => { if (document.visibilityState === "visible") recheckAccess(); }, 5 * 60_000);
// before sending captures, make sure the company still has access (otherwise the server would reject them for good)
sync.events.addEventListener("access_lost", () => { if (state.booth?.blocked) render(); });
sync.setAccessCheck(async () => {
  if (!state.booth) return true;
  if (Date.now() - lastCheck > 60_000) { await recheckAccess(); }
  return !state.booth?.blocked;
});

function bindShell() {
  $("#conn")?.addEventListener("click", () => { sync.processQueue(); toast("Syncing…", "info", 1200); });
}

export async function updateCounts() {
  const c = await sync.pendingCount();
  for (const pill of [$("#pending-pill"), $("#pending-pill-m")]) {
    if (!pill) continue;
    pill.hidden = c.pending + c.attention === 0;
    pill.textContent = c.attention ? t("pill.attention", { n: c.attention }) : t("pill.pending", { n: c.pending });
    pill.classList.toggle("warn", c.attention > 0);
  }
  for (const badge of document.querySelectorAll("[data-queue-badge]")) {
    const n = c.pending + c.attention;
    badge.hidden = n === 0;
    badge.textContent = String(n);
    badge.classList.toggle("warn", c.attention > 0);
  }
  return c;
}

/** Apply the current event's branding (tab favicon) and cache it so the next
 *  load can show the event favicon + splash logo instantly (see boot-branding.js). */
function applyBranding() {
  const b = state.booth;
  if (!b) return;
  try {
    const link = document.querySelector('link[rel="icon"]');
    if (b.event_favicon && link) link.href = b.event_favicon;
    localStorage.setItem("ez_branding", JSON.stringify({ logo: b.event_logo || "", favicon: b.event_favicon || "" }));
  } catch { /* storage unavailable: keep defaults */ }
}

async function boot() {
  await loadSession();
  if (state.user && state.booth && navigator.onLine) {
    lastCheck = Date.now();
    try { await refreshExhibitorConfig(); } catch { /* offline or server busy: keep the cached booth */ }
  }
  await render();
  window.__ezHideBoot?.();   // first screen is up: fade out the loading splash
}

// ---------- global listeners ----------
window.addEventListener("hashchange", render);

let booted = false;
supabase.auth.onAuthStateChange((event, session) => {
  if (!booted) return;
  const had = !!state.user;
  state.user = session?.user ?? null;
  // re-render only on a real sign-in/out, never on token refresh (would interrupt a capture)
  if (event === "SIGNED_OUT" && had) setTimeout(boot, 0);
});

sync.events.addEventListener("changed", () => updateCounts());
sync.events.addEventListener("connectivity", (e) => {
  state.online = e.detail;
  const el = $("#conn");
  if (el) { el.querySelector("span").textContent = e.detail ? t("conn.online") : t("conn.offline"); el.className = `conn ${e.detail ? "on" : "off"}`; }
  const dot = $("#conn-m");
  if (dot) { dot.className = `conn-dot ${e.detail ? "on" : "off"}`; dot.title = e.detail ? t("conn.online") : t("conn.offline"); }
  if (e.detail) runPendingCardOcr();
});
sync.events.addEventListener("synced", (e) => {
  const r = e.detail.res;
  if (r?.status === "updated") toast(`${r.lead?.full_name ?? "Visitor"} was already a lead — scan added`, "info");
});
sync.events.addEventListener("needs_review", () => toast("Possible duplicate — check the Sync tab", "warn"));
sync.events.addEventListener("failed", (e) => toast(e.detail.error.message, "error", 5000));
sync.events.addEventListener("revoked", () => {
  toast("This device was signed out by your exhibitor admin. Local data was removed.", "error", 8000);
  boot();
});
sync.events.addEventListener("auth_required", () => toast("Please sign in again to sync.", "warn"));

boot().then(() => {
  booted = true;
  sync.startAutoSync();
  runPendingCardOcr();
});
