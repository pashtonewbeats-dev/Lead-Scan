// App-wide state: who is signed in, which booth receives leads, this device.
import { supabase, callFunction } from "./lib/supabase.js";
import { deviceInfo } from "./lib/platform.js";
import * as store from "./offline/store.js";
import { fallbackForm } from "./form.js";

export const state = {
  user: null,
  booth: null,      // BoothContext returned by the server (event, exhibitor, booth, role)
  deviceId: null,
  questions: [],    // (old) exhibitor questions, only used when database/140 is not installed
  scoring: null,    // exhibitor scoring overrides
  form: null,       // the lead form: { fields, settings, consent_text, require_consent, can_edit, controls, features } (cached for offline)
  products: [],     // exhibitor product list for interest chips
  online: navigator.onLine,
};

export async function loadSession() {
  const { data } = await supabase.auth.getSession();
  state.user = data.session?.user ?? null;
  state.booth = await store.getMeta("booth");
  state.deviceId = await store.getMeta("device_id");
  state.questions = (await store.getMeta("questions")) ?? [];
  state.products = (await store.getMeta("products")) ?? [];
  state.scoring = await store.getMeta("scoring");
  state.form = (await store.getMeta("form")) ?? (state.booth?.form ?? null) ?? fallbackForm(state.questions);
  return state;
}

/** Confirm booth access with the server, register this device, cache booth settings. */
export async function selectBooth(boothId) {
  const dev = await deviceInfo();
  let res;
  try {
    res = await callFunction("join-booth", { action: "register_device", booth_id: boothId, device: { ...dev, id: state.deviceId } });
  } catch (e) { throw new Error(accessMessage(e.body?.message ?? e.body?.error ?? e.message)); }
  await applyBooth(res);
  return state.booth;
}

export async function joinWithCode(code) {
  const dev = await deviceInfo();
  let res;
  try {
    res = await callFunction("join-booth", { action: "join", code, device: { ...dev, id: state.deviceId } });
  } catch (e) { throw new Error(accessMessage(e.body?.message ?? e.body?.error ?? e.message)); }
  await applyBooth(res);
  return state.booth;
}

async function applyBooth(res) {
  state.booth = res.booth;
  if (res.device?.id) state.deviceId = res.device.id;
  await store.setMeta("booth", state.booth);
  await store.setMeta("device_id", state.deviceId);
  await refreshExhibitorConfig();
}

/** Booth context (plan, rules, lead form) + products; cached so the capture form works offline. */
export async function refreshExhibitorConfig() {
  if (!state.booth || !navigator.onLine) return;
  const { data: ctx, error } = await supabase.rpc("lc_booth_context", { p_booth: state.booth.booth_id });
  if (!error && ctx) {
    state.booth = { ...state.booth, ...ctx, blocked: null };
    await store.setMeta("booth", state.booth);
  } else if (error && /event_not_open|booth_not_active|not_allowed|no_access|no_plan/.test(error.message)) {
    // the organizer switched lead scanning off (or this person lost access): the app shows "no access"
    state.booth = { ...state.booth, blocked: accessMessage(error.message) };
    await store.setMeta("booth", state.booth);
    return;
  } else if (error && /no_plan/.test(error.message)) {
    state.booth = { ...state.booth, plan: { ...(state.booth.plan ?? {}), plan_key: null, label: "No plan" } };
  }
  if (state.booth.form?.fields) {
    state.form = state.booth.form;
    state.questions = [];
  } else {
    // database/140 not installed yet: the default form + the old Settings › Questions
    const { data: qs } = await supabase.from("lc_questions")
      .select("id, question, type, options, score_rules, sort_order")
      .eq("company_id", state.booth.company_id).eq("active", true).order("sort_order");
    state.questions = qs ?? [];
    state.form = fallbackForm(state.questions);
  }
  const cs = state.booth.company_settings ?? {};
  state.products = cs.products ?? [];
  state.scoring = cs.scoring ?? null;
  await store.setMeta("questions", state.questions);
  await store.setMeta("form", state.form);
  await store.setMeta("products", state.products);
  await store.setMeta("scoring", state.scoring);
}

/** Friendly text for the errors the server gives when a device or company may not scan. */
export function accessMessage(msg) {
  const m = String(msg ?? "");
  if (/device_limit/.test(m)) {
    const t = m.replace(/^.*?device_limit:?\s*/, "").trim();
    return t.length > 12 ? t : "Your company has reached its number of scanner devices. The company admin can sign out a device in Settings, or upgrade the plan in the exhibitor portal › Lead Scanning.";
  }
  // database/142: "no_access:<reason>: <message for people>"
  const na = m.match(/no_access:[a-z_]+:\s*(.+)$/s);
  if (na) return na[1].trim();
  if (/no_plan|no lead scanning plan/i.test(m)) return "Your company has no lead scanning plan yet. The company admin can buy one in the exhibitor portal › Lead Scanning.";
  if (/event_not_open|not switched on/i.test(m)) return "You don't have access: lead scanning is not available for this event.";
  if (/booth_not_active/.test(m)) return "You don't have access: this booth was switched off by the organizer.";
  if (/^not_allowed$/.test(m.trim())) return "You don't have access to this company any more. Ask your company admin or the organizer.";
  return m;
}

/** Leave the current booth (keeps the sign-in) so another company can be picked. */
export async function leaveBooth() {
  state.booth = null;
  await store.setMeta("booth", null);
  try { localStorage.removeItem("ez_branding"); } catch { /* */ }
}

export async function signOut({ wipe = true } = {}) {
  if (wipe) await store.wipeAll();
  try { localStorage.removeItem("ez_branding"); } catch { /* */ }
  await supabase.auth.signOut();
  Object.assign(state, { user: null, booth: null, deviceId: null, questions: [], products: [], form: null });
}

export const isManager = () => ["exhibitor_admin", "sales_manager"].includes(state.booth?.role);
export const isAdmin = () => state.booth?.role === "exhibitor_admin";
export const isOrganizer = () => state.booth?.role === "organizer";
/** What the organizer's rules allow this person (database/140); everything is allowed before 140 is installed. */
export const can = (k) => (state.booth?.controls ? !!state.booth.controls[k] : k !== "delete_leads" || isAdmin());
export const planFeature = (k) => !state.booth?.plan?.features || !!state.booth.plan.features[k];
