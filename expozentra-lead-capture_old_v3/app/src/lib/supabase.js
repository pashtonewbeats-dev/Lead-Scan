import { createClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY;

if (!url || !key) {
  document.body.innerHTML =
    '<p style="font:16px system-ui;padding:24px">Missing VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY. Copy <code>.env.example</code> to <code>.env</code>.</p>';
  throw new Error("Supabase env not configured");
}

// Session is kept in WebView/browser storage. For production phones, swap
// `storage` for a Keychain/Keystore-backed adapter (see README → Hardening).
export const supabase = createClient(url, key, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
});

export class ApiError extends Error {
  constructor(status, code, message, body) {
    super(message || code);
    this.status = status; this.code = code; this.body = body;
  }
  /** Network problems and 5xx/408/429 are worth retrying later; other 4xx are not. */
  get retryable() {
    return this.status === 0 || this.status >= 500 || this.status === 408 || this.status === 429 || this.status === 409 && this.body?.status === "in_progress";
  }
}

/** Call an Edge Function with the signed-in user's token. */
export async function callFunction(name, body, { timeoutMs = 20000 } = {}) {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new ApiError(401, "not_authenticated", "Please sign in again.");
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(`${url}/functions/v1/${name}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, apikey: key },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
  } catch (e) {
    throw new ApiError(0, "network", "No connection. Saved on this device and will sync later.");
  } finally {
    clearTimeout(t);
  }
  let json = null;
  try { json = await res.json(); } catch { /* empty */ }
  if (!res.ok) throw new ApiError(res.status, json?.error ?? "error", json?.message ?? `Request failed (${res.status})`, json);
  return json;
}
