import { supabase } from "../lib/supabase.js";
import { isNative } from "../lib/platform.js";
import { state, selectBooth, joinWithCode, loadSession, signOut, accessMessage } from "../state.js";
import { scanNative, startWebcamScanner } from "../capture/qr.js";
import { html, raw, $, toast, modal, fmtDate, debounce } from "./dom.js";
import { openEventDashboard } from "./organizer.js";

export async function renderLogin(root, { onDone }) {
  root.innerHTML = html`
  <section class="auth">
    <div class="auth-card">
      <img class="auth-logo" src="./images/expozentra-logo-cropped.png" alt="ExpoZentra">
      <h1>Lead scanning</h1>
      <p class="muted">Sign in with your ExpoZentra portal account.</p>
      <form id="pw-form" class="stack">
        <label>Email<input name="email" type="email" autocomplete="username" required></label>
        <label>Password<input name="password" type="password" autocomplete="current-password" required></label>
        <button class="btn primary" type="submit">Sign in</button>
      </form>
      <div class="divider"><span>or</span></div>
      <form id="otp-form" class="stack">
        <label>Exhibitor? Email me a sign-in code<input name="email" type="email" placeholder="you@company.com" required></label>
        <button class="btn" type="submit">Send code</button>
      </form>
      <form id="otp-verify" class="stack" hidden>
        <label>Code from the email<input name="token" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6,8}" required></label>
        <button class="btn primary" type="submit">Verify and sign in</button>
      </form>
    </div>
  </section>`;

  let otpEmail = "";
  $("#pw-form").onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const { error } = await supabase.auth.signInWithPassword({ email: f.get("email"), password: f.get("password") });
    if (error) return toast(error.message === "Invalid login credentials"
      ? "Wrong email or password. Exhibitors without a password can use “Email me a sign-in code”." : error.message, "error", 6000);
    await loadSession(); onDone();
  };
  $("#otp-form").onsubmit = async (e) => {
    e.preventDefault();
    otpEmail = new FormData(e.target).get("email");
    const { error } = await supabase.auth.signInWithOtp({ email: otpEmail, options: { shouldCreateUser: true } });
    if (error) return toast(error.message, "error");
    $("#otp-verify").hidden = false;
    toast("Code sent. Check your email.", "info");
  };
  $("#otp-verify").onsubmit = async (e) => {
    e.preventDefault();
    const token = new FormData(e.target).get("token");
    const { error } = await supabase.auth.verifyOtp({ email: otpEmail, token, type: "email" });
    if (error) return toast(error.message, "error");
    await loadSession(); onDone();
  };
}

/** After sign-in: pick what to capture for. Company users see their companies;
 *  organizers and portal admins also see their events. */
export async function renderBoothPicker(root, { onDone }) {
  root.innerHTML = html`
  <section class="auth">
    <div class="auth-card wide">
      <h1>Where are you capturing leads?</h1>
      <p class="muted">Every lead is saved to the company you pick here.</p>
      <div id="my-companies"><p class="muted">Loading…</p></div>
      <div id="organizer-block" hidden>
        <div class="divider"><span>Organizer</span></div>
        <div id="org-events" class="booth-list"></div>
        <div id="org-companies" hidden>
          <div class="row between gap"><strong id="org-event-name"></strong>
            <button class="btn small" id="org-back">All events</button></div>
          <div class="row gap wrap">
            <input type="search" id="org-search" placeholder="Search company">
            <button class="btn" id="org-dashboard">Event totals</button>
          </div>
          <div id="org-company-list" class="booth-list"></div>
        </div>
      </div>
      <div class="divider"><span>Temporary staff?</span></div>
      <div class="stack">
        <button class="btn" id="scan-join">Scan booth QR from your admin</button>
        <form id="code-form" class="row gap">
          <input name="code" placeholder="Or type the booth code" autocapitalize="characters" required>
          <button class="btn" type="submit">Join</button>
        </form>
      </div>
      <p class="muted small">Signed in as ${state.user?.email ?? ""} · <a href="#" id="logout">Sign out</a></p>
    </div>
  </section>`;

  const openCompany = async (companyId, btn) => {
    if (btn) btn.disabled = true;
    try {
      const { data: boothId, error } = await supabase.rpc("lc_ensure_booth", { p_company: companyId });
      if (error) throw new Error(accessMessage(error.message));
      await selectBooth(boothId);
      onDone();
    } catch (err) {
      toast(accessMessage(err.message), "error", 7000);
      if (btn) btn.disabled = false;
    }
  };
  const join = async (code) => {
    try { const b = await joinWithCode(code); toast(`Joined ${b.company_name} · Booth ${b.booth_number}`, "success"); onDone(); }
    catch (e) { toast(e.message, "error", 5000); }
  };

  $("#code-form").onsubmit = (e) => { e.preventDefault(); join(new FormData(e.target).get("code")); };
  $("#logout").onclick = async (e) => { e.preventDefault(); await signOut(); location.reload(); };
  $("#scan-join").onclick = async () => {
    if (isNative) {
      try { const t = await scanNative(); if (t) join(t); } catch (e) { toast(e.message, "error"); }
      return;
    }
    let stop;
    const m = modal(`<h2>Scan booth QR</h2><div class="scan-box" id="join-cam"></div><button class="btn" data-close>Cancel</button>`,
      { onClose: () => stop?.() });
    stop = await startWebcamScanner(m.el.querySelector("#join-cam"), (t) => { m.close(); join(t); },
      { onError: (msg) => toast(msg, "error") });
  };

  // ---- company memberships ----
  const [{ data: companies, error: cErr }, { data: events, error: eErr }, { data: closed }] = await Promise.all([
    supabase.rpc("lc_my_companies"),
    supabase.rpc("lc_my_organizer_events"),
    // companies at events where the organizer has lead scanning switched off (database/141; ignored if not installed)
    supabase.rpc("lc_my_closed_companies").then((r) => r, () => ({ data: [] })),
  ]);
  const roleLabel = { exhibitor_admin: "Admin", sales_manager: "Sales manager", booth_staff: "Staff" };
  const mine = $("#my-companies");
  const locked = (closed ?? []).filter((c) => !(companies ?? []).some((o) => o.company_id === c.company_id));
  const lockedHtml = locked.length ? html`<div class="booth-list">${raw(locked.map((c) => html`
      <button class="booth-item" data-locked="${c.event_name}" aria-disabled="true" style="opacity:.6">
        <strong>${c.company_name}</strong>
        <span>${c.event_name}${c.start_date ? " · " + fmtDate(c.start_date, false) : ""}</span>
        <span class="muted">No access: lead scanning is off for this event</span>
      </button>`).join(""))}</div>` : "";
  if (cErr) mine.innerHTML = html`<p class="error">${cErr.message}</p>`;
  else if (!companies?.length) {
    mine.innerHTML = locked.length
      ? html`<p class="error">You don't have access: lead scanning is not available for your event.</p>${raw(lockedHtml)}`
      : events?.length ? "" : html`<p class="muted">Your account is not linked to a company at an open event.
      Ask the organizer to add <strong>${state.user?.email ?? ""}</strong> as a company user in the portal, or scan a booth QR.</p>`;
  } else {
    mine.innerHTML = html`<div class="booth-list">${raw(companies.map((c) => html`
      <button class="booth-item" data-company="${c.company_id}">
        <strong>${c.company_name}</strong>
        <span>${c.event_name}${c.start_date ? " · " + fmtDate(c.start_date, false) : ""}</span>
        <span class="muted">${roleLabel[c.role] ?? c.role}</span>
      </button>`).join(""))}</div>${raw(lockedHtml)}`;
  }
  mine.onclick = (e) => {
    const b = e.target.closest("[data-company]");
    if (b) return openCompany(Number(b.dataset.company), b);
    const l = e.target.closest("[data-locked]");
    if (l) toast(`You don't have access: lead scanning is not available for ${l.dataset.locked}.`, "warn", 6000);
  };

  // ---- organizer events ----
  if (eErr || !events?.length) return;
  $("#organizer-block").hidden = false;
  $("#org-events").innerHTML = events.map((ev) => html`
    <button class="booth-item" data-event="${ev.event_id}" data-name="${ev.event_name}">
      <strong>${ev.event_name}</strong>
      <span>${ev.start_date ? fmtDate(ev.start_date, false) : ""}${ev.instance_name ? " · " + ev.instance_name : ""}</span>
      <span class="muted">${ev.event_status}</span>
    </button>`).join("");

  let currentEvent = null;
  const loadCompanies = async () => {
    const q = $("#org-search").value.trim() || null;
    const { data, error } = await supabase.rpc("lc_event_companies", { p_event: currentEvent, p_search: q, p_limit: 200 });
    const list = $("#org-company-list");
    if (error) { list.innerHTML = html`<p class="error">${error.message}</p>`; return; }
    list.innerHTML = (data ?? []).map((c) => html`
      <button class="booth-item" data-company="${c.company_id}">
        <strong>${c.company_name}</strong>
        <span>${c.booth_number ? "Booth " + c.booth_number : "No booth number"} · ${c.leads} leads</span>
        <span class="muted">Capture for this company</span>
      </button>`).join("") || '<p class="muted">No companies found.</p>';
  };
  $("#org-events").onclick = (e) => {
    const b = e.target.closest("[data-event]");
    if (!b) return;
    currentEvent = Number(b.dataset.event);
    $("#org-event-name").textContent = b.dataset.name;
    $("#org-events").hidden = true;
    $("#org-companies").hidden = false;
    loadCompanies();
  };
  $("#org-back").onclick = () => { $("#org-events").hidden = false; $("#org-companies").hidden = true; };
  $("#org-search").addEventListener("input", debounce(loadCompanies));
  $("#org-company-list").onclick = (e) => { const b = e.target.closest("[data-company]"); if (b) openCompany(Number(b.dataset.company), b); };
  $("#org-dashboard").onclick = () => openEventDashboard(currentEvent, $("#org-event-name").textContent);
}
