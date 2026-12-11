// POST /functions/v1/join-booth
//
// { action: "join", code: "EXPOZENTRA-JOIN:ABC..." | "ABC...", device: {...} }
//    Extra staff (not in the portal's company_users) scan the booth QR that a company
//    admin or organizer shows. They are added to lc_staff for that company.
//
// { action: "register_device", booth_id, device: { id?, platform, device_name, app_version, push_token } }
//    Registers or refreshes this phone/laptop so admins can see it and sign it out remotely.
import {
  serve, json, adminClient, requireUser, requireBoothAccess, sha256Hex, audit, isUuid, HttpError, cleanDevice,
  type BoothContext,
} from "../_shared/common.ts";
import { BOOTH_JOIN_PREFIX } from "../_shared/lead-core.js";
import type { SupabaseClient, User } from "npm:@supabase/supabase-js@2";

serve(async (req, body) => {
  const user = await requireUser(req);
  const db = adminClient();
  const action = String(body.action ?? "");

  if (action === "join") {
    const raw = String(body.code ?? "").trim().replace(BOOTH_JOIN_PREFIX, "").toUpperCase();
    if (!/^[0-9A-F]{18}$/.test(raw)) throw new HttpError(400, "invalid_code", "That is not a valid booth code.");
    const { data: code } = await db.from("lc_join_codes").select("*").eq("code_hash", await sha256Hex(raw)).maybeSingle();
    if (!code || code.revoked || new Date(code.expires_at) < new Date() || code.uses >= code.max_uses) {
      throw new HttpError(403, "code_expired", "This booth code has expired. Ask for a new one.");
    }
    const { data: booth } = await db.from("lc_booths").select("id, event_id, company_id").eq("id", code.booth_id).single();

    // Already a company user? Keep their portal role. Otherwise add as booth staff.
    const { data: existingRole } = await db.rpc("lc_role_for", {
      p_user: user.id, p_email: user.email ?? null, p_company: booth!.company_id,
    });
    const { data: staffRow } = await db.from("lc_staff").select("status")
      .eq("company_id", booth!.company_id).eq("user_id", user.id).maybeSingle();
    if (staffRow?.status === "suspended") throw new HttpError(403, "member_suspended", "Your access was suspended.");
    if (!existingRole) {
      await db.from("lc_staff").insert({
        company_id: booth!.company_id, user_id: user.id, role: "booth_staff",
        display_name: user.user_metadata?.full_name ?? user.email ?? null, added_by: code.created_by,
      });
    }
    await db.from("lc_join_codes").update({ uses: code.uses + 1 }).eq("id", code.id);
    await audit(db, user, "join_booth", "booth", booth!.id, booth!.event_id, booth!.company_id, { code_id: code.id });

    const ctx = await requireBoothAccess(req, booth!.id);
    const device = body.device ? await upsertDevice(db, user, ctx, body.device) : null;
    return json(req, { booth: ctx, device });
  }

  if (action === "register_device") {
    const ctx = await requireBoothAccess(req, String(body.booth_id ?? ""));
    const device = await upsertDevice(db, user, ctx, body.device ?? {});
    return json(req, { booth: ctx, device });
  }

  throw new HttpError(400, "unknown_action");
});

// deno-lint-ignore no-explicit-any
async function upsertDevice(db: SupabaseClient, user: User, ctx: BoothContext, d: any) {
  const dev = cleanDevice(d);
  // organizer devices belong to the event, not to the company they help
  const companyId = ctx.role === "organizer" ? null : ctx.company_id;
  if (isUuid(d.id)) {
    const { data: existing } = await db.from("lc_devices").select("id, status, user_id").eq("id", d.id).maybeSingle();
    if (existing && existing.user_id === user.id) {
      if (existing.status !== "active") throw new HttpError(403, "device_revoked", "This device was signed out remotely.");
      const { data } = await db.from("lc_devices")
        .update({ ...dev, company_id: companyId, event_id: ctx.event_id, last_sync_at: new Date().toISOString() })
        .eq("id", d.id).select("id, status").single();
      return data;
    }
  }
  const { data, error } = await db.from("lc_devices")
    .insert({ ...dev, user_id: user.id, company_id: companyId, event_id: ctx.event_id })
    .select("id, status").single();
  if (error) throw error;
  await audit(db, user, "register_device", "device", data.id, ctx.event_id, companyId, { platform: dev.platform });
  return data;
}
