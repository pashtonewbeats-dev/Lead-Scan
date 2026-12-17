// Shared lead actions: call, WhatsApp, email (with the company's thank-you
// message filled in), quick follow-up, mark contacted. Used by Home, Leads,
// Lead detail and Follow-ups.
import { supabase } from "../lib/supabase.js";
import { state } from "../state.js";
import { icon } from "./icons.js";
import { html, raw, modal, toast } from "./dom.js";

export const DEFAULT_TEMPLATE =
  "Hi {first_name}, thank you for visiting {company} at {event} (Booth {booth}). It was great meeting you. " +
  "As promised, I'll send you the details we discussed. Feel free to reply here with any questions.";

export function messageFor(lead) {
  const b = state.booth ?? {};
  const tpl = b.company_settings?.message_template || DEFAULT_TEMPLATE;
  const first = String(lead.full_name ?? "").trim().split(/\s+/)[0] || "there";
  return tpl
    .replaceAll("{first_name}", first)
    .replaceAll("{name}", lead.full_name || "there")
    .replaceAll("{visitor_company}", lead.company_name || "")
    .replaceAll("{company}", b.company_name ?? "")
    .replaceAll("{event}", b.event_name ?? "")
    .replaceAll("{booth}", b.booth_number ?? "");
}

export const digits = (lead) => String(lead.normalized_phone || lead.phone || "").replace(/\D/g, "");

/** Contact buttons for one lead. `lead` needs id, full_name, phone/normalized_phone, email, status. */
export function contactButtons(lead, { labels = false } = {}) {
  const d = digits(lead);
  const msg = encodeURIComponent(messageFor(lead));
  const subject = encodeURIComponent(`Great meeting you at ${state.booth?.event_name ?? "the event"}`);
  const btn = (kind, href, title, ic, target = "") =>
    `<a class="act-btn act-${kind}" href="${href}" ${target} data-log="${kind}" data-id="${lead.id}" data-status="${lead.status ?? "new"}"
        data-name="${encodeURIComponent(lead.full_name ?? "")}" title="${title}" aria-label="${title}">${icon(ic, 18)}${labels ? `<span>${title}</span>` : ""}</a>`;
  return [
    d ? btn("call", `tel:+${d}`, "Call", "phone") : "",
    d ? btn("whatsapp", `https://wa.me/${d}?text=${msg}`, "WhatsApp", "whatsapp", 'target="_blank" rel="noopener"') : "",
    lead.email ? btn("email", `mailto:${encodeURIComponent(lead.email)}?subject=${subject}&body=${msg}`, "Email", "mail") : "",
  ].join("");
}

/** Listen for contact clicks inside root. After the visitor is contacted, log it and offer to mark the lead contacted. */
export function bindContactLogging(root, onChanged) {
  const handler = (e) => {
    const a = e.target.closest("[data-log]");
    if (!a || !root.contains(a)) return;
    const kind = a.dataset.log, id = a.dataset.id, status = a.dataset.status;
    const name = decodeURIComponent(a.dataset.name || "") || "this visitor";
    const label = { call: "Called", whatsapp: "WhatsApp message", email: "Email" }[kind];
    supabase.from("lc_lead_activities").insert({
      lead_id: id, activity_type: kind, description: `${label} from the lead app`, performed_by: state.user.id,
    }).then(() => {});
    if (status !== "new") return;
    // give the phone/WhatsApp app a moment to open, then ask
    setTimeout(() => {
      const m = modal(html`<div class="stack center">
        <h2>Did you reach ${name}?</h2>
        <p class="muted">Marking the lead as contacted moves it off your “waiting” list.</p>
        <div class="row gap center-row">
          <button class="btn" data-close>Not yet</button>
          <button class="btn primary" id="mark-contacted">Yes, mark contacted</button>
        </div></div>`);
      m.el.querySelector("#mark-contacted").onclick = async () => {
        const { error } = await supabase.from("lc_leads").update({ status: "contacted" }).eq("id", id);
        m.close();
        if (error) return toast(error.message, "error");
        toast("Marked as contacted", "success");
        onChanged?.();
      };
    }, kind === "email" ? 300 : 900);
  };
  root.addEventListener("click", handler);
  return () => root.removeEventListener("click", handler);
}

const PRESET_TASKS = ["Send quotation", "Call back", "Send brochure", "Book a meeting", "Send samples"];

function at(daysAhead, hour) {
  const d = new Date();
  d.setDate(d.getDate() + daysAhead);
  d.setHours(hour, 0, 0, 0);
  return d;
}
const toLocalInput = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

/** Quick follow-up: pick what and when in two taps. */
export function openFollowUp(lead, onDone) {
  const whenChoices = [
    ["Today 5 PM", at(0, 17)], ["Tomorrow 10 AM", at(1, 10)], ["In 3 days", at(3, 10)], ["Next week", at(7, 10)],
  ].filter(([, d]) => d > new Date());
  const m = modal(html`
    <form class="stack" id="fu-form">
      <h2>Follow-up for ${lead.full_name || "this lead"}</h2>
      <fieldset class="chips-field"><legend>What</legend>
        ${raw(PRESET_TASKS.map((t, i) => html`<label class="chip-check"><input type="radio" name="preset" value="${t}" ${i === 0 ? "checked" : ""}><span>${t}</span></label>`).join(""))}
      </fieldset>
      <label>Or write your own<input name="title" placeholder="e.g. Send price list for 10 kW inverters"></label>
      <fieldset class="chips-field"><legend>When</legend>
        ${raw(whenChoices.map(([t, d], i) => html`<label class="chip-check"><input type="radio" name="when" value="${toLocalInput(d)}" ${i === 0 ? "checked" : ""}><span>${t}</span></label>`).join(""))}
      </fieldset>
      <label>Or pick a date and time<input name="due" type="datetime-local"></label>
      <div class="row gap end"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Save follow-up</button></div>
    </form>`);
  m.el.querySelector("#fu-form").onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const title = (f.get("title") || "").toString().trim() || f.get("preset");
    const due = (f.get("due") || f.get("when") || "").toString();
    if (!due) return toast("Pick when", "warn");
    const { error } = await supabase.from("lc_lead_tasks").insert({
      lead_id: lead.id, task_title: title, due_date: new Date(due).toISOString(),
      assigned_user_id: lead.assigned_user_id ?? state.user.id, created_by: state.user.id,
    });
    if (error) return toast(error.message, "error");
    m.close();
    toast("Follow-up saved", "success");
    onDone?.();
  };
}

export async function completeTask(taskId, done = true) {
  const { error } = await supabase.from("lc_lead_tasks")
    .update({ status: done ? "done" : "open", completed_at: done ? new Date().toISOString() : null }).eq("id", taskId);
  if (error) toast(error.message, "error");
  return !error;
}
