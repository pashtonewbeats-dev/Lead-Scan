// App-wide state: who is signed in, which booth receives leads, this device.
import { supabase, callFunction } from "./lib/supabase.js";
import { deviceInfo } from "./lib/platform.js";
import * as store from "./offline/store.js";

export const state = {
  user: null,
  booth: null,      // BoothContext returned by the server (event, exhibitor, booth, role)
  deviceId: null,
  questions: [],    // exhibitor qualification questions (cached for offline)
  scoring: null,    // exhibitor scoring overrides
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
  return state;
}

/** Confirm booth access with the server, register this device, cache booth settings. */
export async function selectBooth(boothId) {
  const dev = await deviceInfo();
  const res = await callFunction("join-booth", {
    action: "register_device", booth_id: boothId, device: { ...dev, id: state.deviceId },
  });
  await applyBooth(res);
  return res.booth;
}

export async function joinWithCode(code) {
  const dev = await deviceInfo();
  const res = await callFunction("join-booth", { action: "join", code, device: { ...dev, id: state.deviceId } });
  await applyBooth(res);
  return res.booth;
}

async function applyBooth(res) {
  state.booth = res.booth;
  if (res.device?.id) state.deviceId = res.device.id;
  await store.setMeta("booth", state.booth);
  await store.setMeta("device_id", state.deviceId);
  await refreshExhibitorConfig();
}

/** Qualification questions + products; cached so the review form works offline. */
export async function refreshExhibitorConfig() {
  if (!state.booth || !navigator.onLine) return;
  const { data: qs } = await supabase.from("lc_questions")
    .select("id, question, type, options, score_rules, sort_order")
    .eq("company_id", state.booth.company_id).eq("active", true).order("sort_order");
  const cs = state.booth.company_settings ?? {};
  state.questions = qs ?? [];
  state.products = cs.products ?? [];
  state.scoring = cs.scoring ?? null;
  await store.setMeta("questions", state.questions);
  await store.setMeta("products", state.products);
  await store.setMeta("scoring", state.scoring);
}

export async function signOut({ wipe = true } = {}) {
  if (wipe) await store.wipeAll();
  await supabase.auth.signOut();
  Object.assign(state, { user: null, booth: null, deviceId: null, questions: [], products: [] });
}

export const isManager = () => ["exhibitor_admin", "sales_manager"].includes(state.booth?.role);
export const isAdmin = () => state.booth?.role === "exhibitor_admin";
export const isOrganizer = () => state.booth?.role === "organizer";
