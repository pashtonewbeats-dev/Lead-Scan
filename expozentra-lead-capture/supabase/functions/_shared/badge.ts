// Badge QR resolution: decode the payload with the event's configured
// formats, find the visitor, and only return contact details when the
// visitor agreed to share them with exhibitors.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { parseContactPayload, BOOTH_JOIN_PREFIX } from "./lead-core.js";
import { sha256Hex } from "./common.ts";

export interface QrFormat {
  id: string;
  name: string;
  format_type: "plain_id" | "prefix_id" | "url_param" | "json_field" | "regex" | "signed_hmac";
  config: Record<string, unknown>;
  match_on: "qr_reference" | "registration_reference";
  priority: number;
}

export interface BadgeResult {
  kind: "visitor" | "contact_card" | "unknown" | "invalid_signature" | "booth_join";
  visitor_id?: string;
  consent_shared?: boolean;
  contact?: Record<string, string | null>;
  reference?: string;
  format?: string;
  payload_hash: string;
}

/** Extract a reference string from a payload for one format; null if it does not match. */
export async function extractReference(payload: string, f: QrFormat): Promise<string | null> {
  const c = f.config ?? {};
  const p = payload.trim();
  switch (f.format_type) {
    case "plain_id":
      return /^[A-Za-z0-9_-]{3,64}$/.test(p) ? p : null;
    case "prefix_id": {
      const prefix = String(c.prefix ?? "");
      return prefix && p.startsWith(prefix) ? p.slice(prefix.length) || null : null;
    }
    case "url_param": {
      try {
        const u = new URL(p);
        if (c.host && u.hostname !== c.host) return null;
        return u.searchParams.get(String(c.param ?? "id"));
      } catch { return null; }
    }
    case "json_field": {
      try {
        const o = JSON.parse(p);
        const v = String(c.field ?? "id").split(".").reduce((a: any, k) => (a == null ? a : a[k]), o);
        return v == null ? null : String(v);
      } catch { return null; }
    }
    case "regex": {
      try {
        const m = p.match(new RegExp(String(c.pattern)));
        return m ? (m[Number(c.group ?? 1)] ?? m[0]) : null;
      } catch { return null; }
    }
    case "signed_hmac": {
      // payload = <reference><separator><hex hmac-sha256(reference, secret)>
      const sep = String(c.separator ?? ".");
      const secret = Deno.env.get(String(c.secret_env ?? ""));
      if (!secret) return null;
      const i = p.lastIndexOf(sep);
      if (i <= 0) return null;
      const ref = p.slice(0, i), sig = p.slice(i + sep.length).toLowerCase();
      const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
        { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
      const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(ref)));
      const expected = [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
      return timingSafeEqual(expected, sig) ? ref : "__invalid_signature__";
    }
  }
  return null;
}

function timingSafeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export async function resolveBadge(db: SupabaseClient, eventId: number, payload: string): Promise<BadgeResult> {
  const payload_hash = await sha256Hex(payload);
  if (payload.startsWith(BOOTH_JOIN_PREFIX)) return { kind: "booth_join", payload_hash };

  const { data: formats } = await db
    .from("lc_qr_formats")
    .select("id, name, format_type, config, match_on, priority")
    .eq("event_id", eventId).eq("active", true)
    .order("priority", { ascending: true });

  for (const f of (formats ?? []) as QrFormat[]) {
    const ref = await extractReference(payload, f);
    if (!ref) continue;
    if (ref === "__invalid_signature__") return { kind: "invalid_signature", payload_hash, format: f.name };
    const { data: v } = await db
      .from("lc_event_visitors")
      .select("id, full_name, company_name, job_title, email, phone, country, consent_status")
      .eq("event_id", eventId)
      .eq(f.match_on, ref)
      .maybeSingle();
    if (!v) continue;
    const shared = v.consent_status === "granted";
    return {
      kind: "visitor",
      visitor_id: v.id,
      consent_shared: shared,
      reference: ref,
      format: f.name,
      payload_hash,
      contact: shared
        ? { full_name: v.full_name, company_name: v.company_name, job_title: v.job_title,
            email: v.email, phone: v.phone, country: v.country }
        : undefined,
    };
  }

  // A visitor's own digital card (vCard / MeCard QR) carries contact data directly
  const card = parseContactPayload(payload);
  if (card) return { kind: "contact_card", contact: card, payload_hash };

  return { kind: "unknown", payload_hash };
}
