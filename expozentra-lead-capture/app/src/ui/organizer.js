// Organizer view: event totals only — no visitor contact details.
import { supabase } from "../lib/supabase.js";
import { html, raw, modal, toast, fmtDate } from "./dom.js";

const SOURCE = { qr: "Badge QR", card: "Business card", nfc: "NFC", manual: "Manual", import: "Import", kiosk: "Kiosk" };

export async function openEventDashboard(eventId, eventName) {
  const m = modal(html`<h2>${eventName}</h2><p class="muted">Loading totals…</p>`, { wide: true });
  const [{ data: s, error }, { data: rows }] = await Promise.all([
    supabase.rpc("lc_event_summary", { p_event: eventId }),
    supabase.rpc("lc_leads_by_company", { p_event: eventId }),
  ]);
  if (error) { m.close(); toast(error.message, "error"); return; }
  const tile = (label, v, cls = "") => html`<div class="kpi ${cls}"><span>${label}</span><strong>${v ?? 0}</strong></div>`;
  const methods = Object.entries(s.by_method ?? {}).map(([k, v]) => `${SOURCE[k] ?? k}: ${v}`).join(" · ") || "No scans yet";
  const platforms = Object.entries(s.by_platform ?? {}).map(([k, v]) => `${k}: ${v}`).join(" · ");
  const hours = (s.by_hour ?? []).slice(-12);
  const max = Math.max(1, ...hours.map((h) => h.count));

  m.el.innerHTML = html`
    <header class="review-head"><h2>${eventName}</h2><button class="icon-btn" data-close aria-label="Close">✕</button></header>
    <p class="muted small">Totals only. Visitor contact details stay private to each company.</p>
    <div class="kpis">
      ${raw([tile("Companies", s.companies), tile("Capturing", s.companies_capturing), tile("Leads", s.leads),
             tile("Unique visitors", s.unique_visitors), tile("Repeat scans", s.duplicate_scans), tile("Hot", s.hot, "hot"),
             tile("Qualified", s.qualified), tile("Converted", s.converted)].join(""))}
    </div>
    <p><strong>By method:</strong> ${methods}${platforms ? raw(" &nbsp; <strong>By device:</strong> ") : ""}${platforms}</p>
    ${raw(hours.length ? html`<h3>Scans per hour (last 12)</h3><div class="bars">${raw(hours.map((h) =>
      html`<div class="bar" title="${fmtDate(h.hour)}: ${h.count}"><span style="height:${Math.round((h.count / max) * 100)}%"></span>
        <em>${new Date(h.hour).getHours()}:00</em></div>`).join(""))}</div>` : "")}
    <h3>Leads per company</h3>
    <div class="table-wrap"><table class="leads-table"><thead><tr><th>Company</th><th>Leads</th><th>Hot</th><th>Scans</th><th>Last scan</th></tr></thead>
      <tbody>${raw((rows ?? []).map((r) => html`<tr><td>${r.company_name}</td><td>${r.leads}</td><td>${r.hot}</td><td>${r.scans}</td>
        <td>${fmtDate(r.last_scan)}</td></tr>`).join(""))}</tbody></table></div>`;
}
