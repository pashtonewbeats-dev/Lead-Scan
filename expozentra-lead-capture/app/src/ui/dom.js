// Tiny DOM helpers. All dynamic text goes through esc() — lead data is untrusted.

export const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function html(strings, ...vals) {
  // tagged template: values are escaped unless wrapped with raw()
  return strings.reduce((out, s, i) => {
    if (i >= vals.length) return out + s;
    const v = vals[i];
    const str = v?.__raw ? v.value : Array.isArray(v) ? v.map((x) => (x?.__raw ? x.value : esc(x))).join("") : esc(v);
    return out + s + str;
  }, "");
}
export const raw = (value) => ({ __raw: true, value });

let toastTimer;
export function toast(message, kind = "info", ms = 3200) {
  let el = $("#toast");
  if (!el) { el = document.createElement("div"); el.id = "toast"; el.setAttribute("role", "status"); document.body.append(el); }
  el.className = `toast toast-${kind} show`;
  el.textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), ms);
}

/** Simple modal. Returns { el, close }. */
export function modal(innerHtml, { onClose, wide = false, sheet = false } = {}) {
  const wrap = document.createElement("div");
  wrap.className = sheet ? "modal-backdrop sheet" : "modal-backdrop";
  wrap.innerHTML = `<div class="modal ${wide ? "modal-wide" : ""} ${sheet ? "modal-sheet" : ""}" role="dialog" aria-modal="true">${innerHtml}</div>`;
  const close = () => { wrap.remove(); onClose?.(); };
  wrap.addEventListener("click", (e) => { if (e.target === wrap || e.target.closest("[data-close]")) close(); });
  document.addEventListener("keydown", function onKey(e) {
    if (e.key === "Escape" && document.body.contains(wrap)) { close(); document.removeEventListener("keydown", onKey); }
  });
  document.body.append(wrap);
  return { el: wrap.firstElementChild, close };
}

export function fmtDate(iso, withTime = true) {
  if (!iso) return "";
  const d = new Date(iso);
  return withTime
    ? d.toLocaleString(undefined, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" });
}

export const STATUS_LABELS = {
  new: "New", contacted: "Contacted", qualified: "Qualified", meeting_scheduled: "Meeting scheduled",
  quotation_sent: "Quotation sent", negotiation: "Negotiation", converted: "Converted", lost: "Lost", archived: "Archived",
};
export const SOURCE_LABELS = { qr: "Badge QR", card: "Business card", nfc: "NFC", manual: "Manual", import: "Import", kiosk: "Kiosk" };

/** "5 min ago", "2 h ago", "yesterday", or a date. */
export function timeAgo(iso) {
  if (!iso) return "";
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 172800) return "yesterday";
  return fmtDate(iso, false);
}

/** "in 3 h", "overdue 2 days", "today 15:00" */
export function dueLabel(iso) {
  if (!iso) return "";
  const d = new Date(iso), now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  if (d < now) {
    const days = Math.floor((now - d) / 864e5);
    return days >= 1 ? `overdue ${days} day${days > 1 ? "s" : ""}` : `overdue · ${time}`;
  }
  if (sameDay) return `today ${time}`;
  const tomorrow = new Date(now); tomorrow.setDate(now.getDate() + 1);
  if (d.toDateString() === tomorrow.toDateString()) return `tomorrow ${time}`;
  return d.toLocaleDateString(undefined, { weekday: "short", day: "2-digit", month: "short" }) + ` ${time}`;
}

export const PIPELINE = ["new", "contacted", "qualified", "meeting_scheduled", "quotation_sent", "negotiation", "converted"];

export const initials = (name) => String(name || "?").trim().split(/\s+/).slice(0, 2).map((p) => p[0]?.toUpperCase() ?? "").join("") || "?";

export const debounce =(fn, ms = 300) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
