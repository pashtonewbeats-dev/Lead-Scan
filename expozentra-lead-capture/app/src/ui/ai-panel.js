// "AI assistant" on a lead: a short summary with a suggested rating, and a follow-up message drafted in the visitor's language.
// Claude runs on the server (lead-ai); see lib/ai.js for what is sent.
import { supabase } from "../lib/supabase.js";
import { aiOffered, aiCall } from "../lib/ai.js";
import { state } from "../state.js";
import { LANGS } from "../i18n.js";
import { digits } from "./contact.js";
import { html, raw, esc, toast } from "./dom.js";

export function aiPanelHtml() {
  if (!aiOffered(state.booth)) return "";
  const langs = [["", "Visitor's language (auto)"], ...LANGS.map(([c, n]) => [c, n])];
  return html`<article class="panel ai-panel" id="ai-panel"><h3>✨ AI assistant</h3>
    <div class="row gap wrap">
      <button class="btn small" id="ai-sum">Summarize lead</button>
      <button class="btn small" id="ai-fu">Draft follow-up</button>
    </div>
    <div class="ai-fu-opts row gap wrap" hidden>
      <select id="ai-ch" aria-label="Channel"><option value="whatsapp">WhatsApp</option><option value="email">Email</option></select>
      <select id="ai-lang" aria-label="Language">${raw(langs.map(([c, n]) => `<option value="${c}">${esc(n)}</option>`).join(""))}</select>
      <button class="btn small primary" id="ai-fu-go">Write it</button>
    </div>
    <div id="ai-out" class="ai-out" aria-live="polite"></div>
    <p class="muted small">AI only gets this lead's answers, notes, job title, company and first name, never email, phone or other leads. Check before sending.</p>
  </article>`;
}

export function bindAiPanel(root, lead, reload) {
  const panel = root.querySelector("#ai-panel"); if (!panel) return;
  const out = panel.querySelector("#ai-out");
  const busy = (on, text = "Thinking…") => {
    panel.querySelectorAll("button").forEach((b) => { b.disabled = on; });
    if (on) out.innerHTML = `<p class="lookup"><span class="spinner sm"></span> ${esc(text)}</p>`;
  };
  const fail = (e) => {
    out.innerHTML = `<p class="notice warn">${esc(e.message || "AI could not answer right now.")}</p>`;
    if (e.code === "ai_plan" || e.code === "ai_off") panel.querySelectorAll("#ai-sum, #ai-fu").forEach((b) => { b.disabled = true; });
  };
  const addNote = async (text) => {
    const { error } = await supabase.from("lc_lead_notes").insert({ lead_id: lead.id, author_user_id: state.user.id, note: text });
    if (error) return toast(error.message, "error");
    toast("Saved as a note", "success"); reload();
  };

  panel.querySelector("#ai-sum").onclick = async () => {
    busy(true, "Reading the lead…");
    try {
      const r = await aiCall("summary", { booth_id: state.booth.booth_id, lead_id: lead.id });
      busy(false);
      const text = `AI summary:\n${r.summary.map((s) => "• " + s).join("\n")}${r.next_step ? `\nNext step: ${r.next_step}` : ""}`;
      out.innerHTML = html`<ul class="ai-bullets">${raw(r.summary.map((s) => html`<li>${s}</li>`).join(""))}</ul>
        ${raw(r.next_step ? html`<p><strong>Next step:</strong> ${r.next_step}</p>` : "")}
        ${raw(r.priority ? html`<p class="muted small">Suggested rating: <strong>${r.priority}</strong>${r.reason ? " · " + r.reason : ""}</p>` : "")}
        <div class="row gap wrap"><button class="btn small" data-ai="note">Save as note</button>
          ${raw(r.priority && r.priority !== lead.priority ? html`<button class="btn small" data-ai="prio">Set to ${r.priority}</button>` : "")}</div>`;
      out.querySelector('[data-ai="note"]').onclick = () => addNote(text);
      const p = out.querySelector('[data-ai="prio"]');
      if (p) p.onclick = async () => {
        const { error } = await supabase.from("lc_leads").update({ priority: r.priority }).eq("id", lead.id);
        error ? toast(error.message, "error") : (toast("Rating changed", "success"), reload());
      };
    } catch (e) { busy(false); fail(e); }
  };

  panel.querySelector("#ai-fu").onclick = () => {
    const o = panel.querySelector(".ai-fu-opts"); o.hidden = !o.hidden;
    if (!lead.phone && !lead.normalized_phone && lead.email) panel.querySelector("#ai-ch").value = "email";
  };
  panel.querySelector("#ai-fu-go").onclick = async () => {
    const channel = panel.querySelector("#ai-ch").value, language = panel.querySelector("#ai-lang").value;
    busy(true, "Writing…");
    try {
      const r = await aiCall("followup", { booth_id: state.booth.booth_id, lead_id: lead.id, channel, language });
      busy(false);
      out.innerHTML = html`${raw(r.subject ? html`<label>Subject<input id="ai-subj" value="${r.subject}"></label>` : "")}
        <label>Message<textarea id="ai-body" rows="8" dir="auto">${r.body}</textarea></label>
        <div class="row gap wrap">
          <button class="btn small" data-ai="copy">Copy</button>
          ${raw(channel === "whatsapp" && digits(lead) ? `<button class="btn small primary" data-ai="wa">Open WhatsApp</button>` : "")}
          ${raw(channel === "email" && lead.email ? `<button class="btn small primary" data-ai="mail">Open email</button>` : "")}
        </div>`;
      const body = () => out.querySelector("#ai-body").value, subj = () => out.querySelector("#ai-subj")?.value ?? "";
      const logged = (kind) => supabase.from("lc_lead_activities").insert({ lead_id: lead.id, activity_type: kind,
        description: `${kind === "whatsapp" ? "WhatsApp message" : "Email"} drafted with AI`, performed_by: state.user.id }).then(() => {});
      out.querySelector('[data-ai="copy"]').onclick = async () => { try { await navigator.clipboard.writeText((subj() ? subj() + "\n\n" : "") + body()); toast("Copied", "success"); } catch { toast("Select the text and copy it.", "warn"); } };
      const wa = out.querySelector('[data-ai="wa"]');
      if (wa) wa.onclick = () => { logged("whatsapp"); window.open(`https://wa.me/${digits(lead)}?text=${encodeURIComponent(body())}`, "_blank", "noopener"); };
      const ml = out.querySelector('[data-ai="mail"]');
      if (ml) ml.onclick = () => { logged("email"); location.href = `mailto:${encodeURIComponent(lead.email)}?subject=${encodeURIComponent(subj())}&body=${encodeURIComponent(body())}`; };
    } catch (e) { busy(false); fail(e); }
  };
}
