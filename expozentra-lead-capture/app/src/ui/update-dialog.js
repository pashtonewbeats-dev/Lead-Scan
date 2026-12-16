// "Already in your leads — update it?" The person sees what is new and ticks what to change.
import { html, raw, esc, modal } from "./dom.js";
import { t, fieldLabel } from "../i18n.js";
import { state } from "../state.js";
import { FIELDS } from "../offline/dupe.js";

const STD_LABEL = { full_name: "Name", company_name: "Company", job_title: "Job title", email: "Email", phone: "Phone", website: "Website", country: "Country", address: "Address" };
const MATCH = { code: "dup.by_code", visitor: "dup.by_visitor", email: "dup.by_email", phone: "dup.by_phone", device: "dup.by_device" };

function labelOf(c) {
  if (c.kind === "field") {
    const f = (state.form?.fields ?? []).find((x) => x.kind === "standard" && x.key === c.key);
    return f ? fieldLabel(f) : STD_LABEL[c.key] ?? c.key;
  }
  if (c.kind === "note") return t("review.notes");
  if (c.kind === "priority") return t("review.priority");
  if (c.kind === "follow_up") return t("review.follow_up");
  return c.label ?? c.key;
}
const show = (v, c) => {
  if (v == null || v === "" || (Array.isArray(v) && !v.length)) return "";
  if (c.kind === "priority") return t("prio." + v);
  if (Array.isArray(v)) return v.join(", ");
  if (typeof v === "string" && /^\d+\/[0-9a-f-]{36}\/answer_/.test(v)) return "📎";
  return String(v);
};

/**
 * Ask before changing an existing lead. Resolves { action: "update" | "skip" | "open", changes: [ticked changes] }.
 */
export function askUpdate(ex, changes) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (r) => { if (done) return; done = true; m.close(); resolve(r); };
    const who = ex.full_name || ex.company_name || ex.email || t("scan.unknown_visitor");
    const m = modal(html`
      <div class="upd">
        <header class="row between"><h2>${t("dup.title")}</h2><button type="button" class="icon-btn" data-x aria-label="Close">✕</button></header>
        <p class="upd-who"><strong>${who}</strong>${raw(ex.lead_code ? ` <span class="chip">${esc(ex.lead_code)}</span>` : ` <span class="chip pending">${esc(t("dup.on_device"))}</span>`)}
          <br><span class="muted small">${t(MATCH[ex.match] ?? "dup.by_code")}</span></p>
        <p>${t("dup.new_info")}</p>
        <ul class="upd-list">${raw(changes.map((c, i) => html`<li>
          <label class="check"><input type="checkbox" data-i="${i}" checked>
            <span><strong>${labelOf(c)}</strong>
              <span class="upd-vals">${raw(show(c.old, c) ? html`<span class="upd-old">${show(c.old, c)}</span> → ` : "")}<span class="upd-new">${show(c.value, c)}</span></span></span></label></li>`).join(""))}</ul>
        <div class="row gap wrap upd-acts">
          <button type="button" class="btn primary" data-a="update">${t("dup.update")}</button>
          <button type="button" class="btn" data-a="skip">${t("dup.skip")}</button>
          ${raw(ex.id ? `<button type="button" class="btn ghost" data-a="open">${esc(t("dup.open"))}</button>` : "")}
        </div>
      </div>`, { onClose: () => finish({ action: "skip", changes: [] }) });
    m.el.querySelector("[data-x]").onclick = () => finish({ action: "skip", changes: [] });
    m.el.addEventListener("click", (e) => {
      const b = e.target.closest("[data-a]"); if (!b) return;
      const picked = [...m.el.querySelectorAll("[data-i]")].filter((x) => x.checked).map((x) => changes[Number(x.dataset.i)]);
      if (b.dataset.a === "update" && !picked.length) return finish({ action: "skip", changes: [] });
      finish({ action: b.dataset.a, changes: picked });
    });
    m.el.addEventListener("change", () => {
      const n = m.el.querySelectorAll("[data-i]:checked").length;
      m.el.querySelector('[data-a="update"]').disabled = n === 0;
    });
  });
}
export { FIELDS };
