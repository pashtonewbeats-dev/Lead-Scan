// The lead form of this company (database/140-lead-scanning-pro.sql › lc_form_effective), and the rules around it.
// The editor + scoring live in ui/lead-form-builder.js (an exact copy of the portal's js/shared/lead-form-builder.js).
import "./ui/lead-form-builder.js";

export const FB = globalThis.EzLeadFormBuilder;

// The same default form as lc_form_default() in the database: used only when database/140 is not installed yet.
const o = (value, label, points) => ({ value, label, points });
export const DEFAULT_FIELDS = [
  { id: "full_name", kind: "standard", key: "full_name", label: "Full name", type: "text" },
  { id: "company_name", kind: "standard", key: "company_name", label: "Company", type: "text" },
  { id: "job_title", kind: "standard", key: "job_title", label: "Job title", type: "text" },
  { id: "email", kind: "standard", key: "email", label: "Email", type: "text" },
  { id: "phone", kind: "standard", key: "phone", label: "Phone", type: "text" },
  { id: "country", kind: "standard", key: "country", label: "Country", type: "text" },
  { id: "website", kind: "standard", key: "website", label: "Website", type: "text", hidden: true },
  { id: "address", kind: "standard", key: "address", label: "Address", type: "text", hidden: true },
  { id: "product_interest", kind: "question", label: "Product interest", type: "product" },
  { id: "purchase_intention", kind: "question", label: "Buying intention", type: "single",
    options: [o("immediate", "Ready to buy now", 35), o("planned", "Planned purchase", 20), o("researching", "Just researching", 5)] },
  { id: "timeline", kind: "question", label: "Timeline", type: "single",
    options: [o("within_30_days", "Within 30 days", 25), o("within_90_days", "Within 3 months", 15), o("within_6_months", "Within 6 months", 8), o("later", "Later", 0)] },
  { id: "budget", kind: "question", label: "Budget", type: "text" },
  { id: "decision_maker", kind: "question", label: "Decision maker", type: "yes_no", points: 20 },
];

/** Questions made in the old Settings › Questions (lc_questions) as form fields. */
export function legacyFields(qs) {
  return (qs ?? []).map((q) => ({
    id: "q_" + String(q.id).replace(/-/g, ""), kind: "question", label: q.question, source: "company", legacy_id: q.id,
    type: ["single", "single_choice"].includes(q.type) ? "single" : ["multi", "multi_choice"].includes(q.type) ? "multi"
      : ["yes_no", "boolean"].includes(q.type) ? "yes_no" : q.type === "rating" ? "rating" : "text",
    options: (Array.isArray(q.options) ? q.options : []).map((x) => ({ value: String(x), label: String(x), points: Number(q.score_rules?.[x]) || 0 })),
    points: Number(q.score_rules?.true) || undefined,
  }));
}
export function fallbackForm(qs) {
  return { fields: [...DEFAULT_FIELDS, ...legacyFields(qs)], settings: { mode: "full", hot: 60, warm: 30 }, legacy: true,
    can_edit: false, controls: {}, features: {} };
}

/** The answers of a lead as [label, text] rows, in form order (answers from older form versions at the end). */
export function answerRows(qualification, form) {
  const q = qualification ?? {}, ans = q.answers ?? {}, labels = q.answer_labels ?? {};
  const fields = (form?.fields ?? []).filter((f) => f.kind !== "standard");
  const rows = [], seen = new Set();
  for (const f of fields) {
    if (!(f.id in ans)) continue;
    seen.add(f.id);
    const t = FB.answerText(f, ans[f.id]);
    if (t) rows.push([f.label, t, f.id]);
  }
  for (const [id, v] of Object.entries(ans)) {
    if (seen.has(id)) continue;
    const t = FB.answerText(null, v === true ? "yes" : v === false ? "no" : v);
    if (t) rows.push([labels[id] ?? id, t === "yes" ? "Yes" : t === "no" ? "No" : t, id]);
  }
  return rows;
}

/** Copy the answers of the built-in questions to where older screens and reports read them. */
export function builtInCopies(answers) {
  const a = answers ?? {}, out = {};
  if ("purchase_intention" in a) out.purchase_intention = a.purchase_intention || null;
  if ("timeline" in a) out.timeline = a.timeline || null;
  if ("budget" in a) out.budget = a.budget || null;
  if ("decision_maker" in a) out.decision_maker = a.decision_maker === "yes" || a.decision_maker === true;
  if (Array.isArray(a.product_interest)) out.product_interest = a.product_interest;
  return out;
}
