// AI (Claude) through the portal's Edge Function "lead-ai" (database/143). The API key never comes to the app:
// the app sends only the booth and the card photo's storage path or a lead id; the server decides what Claude sees.
import { callFunction, ApiError } from "./supabase.js";

/** Is AI offered for this booth? (plan with AI + organizer's switch; the server checks again on every call) */
export function aiOffered(booth) {
  if (!booth || booth.blocked) return false;
  const planAi = booth.role === "organizer" || booth.plan?.features?.ai === true;
  return planAi && booth.event_settings?.ai?.enabled !== false;
}

/** Call lead-ai. Throws ApiError with .code (ai_plan, ai_off, ai_limit, ai_busy, ai_not_set_up, no_access …) and a message for people. */
export async function aiCall(action, body, { timeoutMs = 45000 } = {}) {
  try {
    return await callFunction("lead-ai", { action, ...body }, { timeoutMs });
  } catch (e) {
    if (e instanceof ApiError && e.body) throw new ApiError(e.status, e.body.code ?? "ai_error", e.body.error ?? e.message, e.body);
    if (e instanceof ApiError && e.status === 404) throw new ApiError(404, "ai_not_set_up", "AI is not set up yet.", null);
    throw e;
  }
}

/**
 * Read a business card that is already uploaded: AI first when offered (better with any language and layout),
 * the standard reader (ocr-card) when AI is not available, switched off, over the limit or busy.
 * Returns { fields, text, source: "ai" | "ocr" }.
 */
export async function readCardFields(boothId, storagePath, { ai = false } = {}) {
  if (ai) {
    try {
      const r = await aiCall("card", { booth_id: boothId, storage_path: storagePath });
      if (Object.keys(r.fields ?? {}).length) return { ...r, source: "ai" };
    } catch (e) {
      if (e instanceof ApiError && (e.code === "no_access" || e.status === 401)) throw e;   // no access at all: stop here
      if (e instanceof ApiError && e.status === 0) throw e;                                 // offline: try later
      console.warn("AI card reading not used:", e.code ?? e.message);
    }
  }
  const r = await callFunction("ocr-card", { booth_id: boothId, storage_path: storagePath }, { timeoutMs: 30000 });
  return { ...r, source: "ocr" };
}
