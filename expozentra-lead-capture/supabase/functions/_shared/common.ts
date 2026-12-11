// Shared helpers for Expozentra Edge Functions (Deno runtime).
import { createClient, type SupabaseClient, type User } from "npm:@supabase/supabase-js@2";

// Set ALLOWED_ORIGINS as a comma-separated secret, e.g.
//   https://app.expozentra.com,capacitor://localhost,https://localhost
const ALLOWED = (Deno.env.get("ALLOWED_ORIGINS") ?? "").split(",").map((s) => s.trim()).filter(Boolean);

export function corsHeaders(req: Request): HeadersInit {
  const origin = req.headers.get("origin") ?? "";
  const allow = ALLOWED.length === 0 || ALLOWED.includes(origin) ? origin || "*" : ALLOWED[0];
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-device-id, x-app-platform, x-app-version",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

export function json(req: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(req), "Content-Type": "application/json" },
  });
}

export class HttpError extends Error {
  constructor(public status: number, public code: string, message?: string) {
    super(message ?? code);
  }
}

/** Service-role client: bypasses RLS. Only use after explicit permission checks. */
export function adminClient(): SupabaseClient {
  return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/** Resolve the calling user from their JWT. Never trust user ids sent in the body. */
export async function requireUser(req: Request): Promise<User> {
  const auth = req.headers.get("authorization") ?? "";
  const token = auth.replace(/^Bearer\s+/i, "");
  if (!token) throw new HttpError(401, "not_authenticated");
  const { data, error } = await adminClient().auth.getUser(token);
  if (error || !data.user) throw new HttpError(401, "not_authenticated");
  return data.user;
}

export interface BoothContext {
  booth_id: string;
  booth_number: string;
  booth_name: string | null;
  event_id: number;
  event_name: string;
  event_status: string;
  instance_id: number | null;
  company_id: number;
  exhibitor_id: number;           // same as company_id (kept for the app)
  company_name: string;
  role: "exhibitor_admin" | "sales_manager" | "booth_staff" | "organizer";
  event_settings: Record<string, unknown>;
  company_settings: Record<string, unknown>;
}

/** Client that runs as the signed-in user, so database permission rules apply. */
export function userClient(req: Request): SupabaseClient {
  return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: req.headers.get("authorization") ?? "" } },
  });
}

/**
 * Check the user may capture leads for this booth and load its context.
 * The rules live in the database (lc_booth_context): company users of the
 * booth's company, extra staff added by booth QR, or organizers of the event.
 */
export async function requireBoothAccess(req: Request, boothId: string): Promise<BoothContext> {
  if (!isUuid(boothId)) throw new HttpError(400, "invalid_booth");
  const { data, error } = await userClient(req).rpc("lc_booth_context", { p_booth: boothId });
  if (error) {
    const code = /event_not_open/.test(error.message) ? "event_not_open"
      : /booth_not_active/.test(error.message) ? "booth_not_active" : "not_allowed";
    throw new HttpError(403, code, code === "event_not_open" ? "Lead capture is closed for this event." : "You cannot capture leads for this booth.");
  }
  return data as BoothContext;
}

/** Check a registered device is still active (remote sign-out). */
export async function checkDevice(db: SupabaseClient, deviceId: string | null, userId: string) {
  if (!deviceId) return null;
  if (!isUuid(deviceId)) throw new HttpError(400, "invalid_device");
  const { data } = await db.from("lc_devices").select("id, status, user_id").eq("id", deviceId).maybeSingle();
  if (!data || data.user_id !== userId) throw new HttpError(403, "device_unknown");
  if (data.status !== "active") throw new HttpError(403, "device_revoked");
  return data;
}

export function isUuid(v: unknown): v is string {
  return typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

// deno-lint-ignore no-explicit-any
export function cleanDevice(d: any) {
  const s = (v: unknown, n: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, n) : null);
  return {
    platform: ["web", "android", "ios"].includes(d?.platform) ? d.platform : "web",
    device_name: s(d?.device_name, 120),
    app_version: s(d?.app_version, 40),
    push_token: s(d?.push_token, 400),
  };
}

export async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function audit(
  db: SupabaseClient, user: User, action: string, entityType: string, entityId: string | null,
  eventId: number | null, companyId: number | null, metadata: Record<string, unknown> = {},
) {
  await db.from("lc_audit_log").insert({
    actor_user_id: user.id, actor_email: user.email ?? null, action, entity_type: entityType, entity_id: entityId,
    event_id: eventId, company_id: companyId, metadata,
  });
}

/** Wrap a handler with CORS preflight, JSON parsing and error mapping. */
export function serve(handler: (req: Request, body: Record<string, unknown>) => Promise<Response>) {
  Deno.serve(async (req) => {
    if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders(req) });
    if (req.method !== "POST") return json(req, { error: "method_not_allowed" }, 405);
    try {
      const text = await req.text();
      if (text.length > 200_000) throw new HttpError(413, "payload_too_large");
      const body = text ? JSON.parse(text) : {};
      return await handler(req, body);
    } catch (e) {
      if (e instanceof HttpError) return json(req, { error: e.code, message: e.message }, e.status);
      if (e instanceof SyntaxError) return json(req, { error: "invalid_json" }, 400);
      console.error(e);
      return json(req, { error: "server_error" }, 500);
    }
  });
}
