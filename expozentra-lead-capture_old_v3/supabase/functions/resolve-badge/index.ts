// POST /functions/v1/resolve-badge
// Body: { booth_id, payload }
// Decodes a scanned badge QR for the booth's event and tells the app:
//   - which visitor it is, and the contact details if the visitor allowed sharing
//   - whether this exhibitor already has a lead for that visitor
// Raw payloads are never stored; only a hash.
import { serve, json, adminClient, requireUser, requireBoothAccess, HttpError } from "../_shared/common.ts";
import { resolveBadge } from "../_shared/badge.ts";

serve(async (req, body) => {
  const user = await requireUser(req);
  const db = adminClient();
  const payload = typeof body.payload === "string" ? body.payload : "";
  if (!payload || payload.length > 4000) throw new HttpError(400, "invalid_payload");

  const booth = await requireBoothAccess(req, String(body.booth_id ?? ""));
  const result = await resolveBadge(db, booth.event_id, payload);

  let existing = null;
  if (result.kind === "visitor" && result.visitor_id) {
    const { data } = await db
      .from("lc_leads")
      .select("id, lead_code, full_name, company_name, priority, status, booth_id")
      .eq("event_id", booth.event_id).eq("company_id", booth.company_id)
      .eq("visitor_id", result.visitor_id).is("archived_at", null)
      .maybeSingle();
    existing = data;
  }

  return json(req, {
    kind: result.kind,
    visitor_id: result.visitor_id ?? null,
    consent_shared: result.consent_shared ?? null,
    contact: result.contact ?? null,
    format: result.format ?? null,
    existing_lead: existing,
    booth: { id: booth.booth_id, number: booth.booth_number, company: booth.company_name, event: booth.event_name },
    message:
      result.kind === "unknown" ? "This QR code is not a badge for this event. Use manual entry or scan the business card."
      : result.kind === "invalid_signature" ? "Badge signature is invalid. Ask the visitor for their badge or ID."
      : result.kind === "booth_join" ? "This is a booth login code. Use 'Join booth' instead."
      : result.kind === "visitor" && !result.consent_shared
        ? "Visitor found, but they did not allow their details to be shared. Ask for consent and enter details manually."
      : null,
  });
});
