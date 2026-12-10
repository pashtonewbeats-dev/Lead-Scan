// POST /functions/v1/ocr-card
// Body: { booth_id, storage_path }        image already uploaded to the private lead-files bucket
//    or { booth_id, image_base64 }        small images straight from the app (< 6 MB)
// Returns { text, fields } where fields carry confidence: "high" | "review" | "missing".
// Nothing is saved as a lead here — the app shows the review screen first.
//
// Provider: Google Cloud Vision (DOCUMENT_TEXT_DETECTION), good for Latin,
// Arabic, Urdu, Chinese and most scripts the blueprint needs.
// Secret:  supabase secrets set GOOGLE_VISION_API_KEY=...
import { encodeBase64 } from "jsr:@std/encoding@1/base64";
import { serve, json, adminClient, requireUser, requireBoothAccess, HttpError, audit } from "../_shared/common.ts";
import { parseBusinessCard } from "../_shared/lead-core.js";

const MAX_BYTES = 8 * 1024 * 1024;

serve(async (req, body) => {
  const user = await requireUser(req);
  const db = adminClient();
  const booth = await requireBoothAccess(req, String(body.booth_id ?? ""));

  let b64: string;
  if (typeof body.storage_path === "string") {
    const path = body.storage_path;
    if (!path.startsWith(`${booth.company_id}/`) || path.includes("..")) throw new HttpError(403, "path_not_allowed");
    const { data, error } = await db.storage.from("lead-files").download(path);
    if (error || !data) throw new HttpError(404, "image_not_found");
    if (data.size > MAX_BYTES) throw new HttpError(413, "image_too_large");
    b64 = encodeBase64(new Uint8Array(await data.arrayBuffer()));
  } else if (typeof body.image_base64 === "string") {
    b64 = body.image_base64.replace(/^data:image\/\w+;base64,/, "");
    if (b64.length > 8_000_000) throw new HttpError(413, "image_too_large");
  } else {
    throw new HttpError(400, "missing_image");
  }

  const key = Deno.env.get("GOOGLE_VISION_API_KEY");
  if (!key) throw new HttpError(503, "ocr_not_configured", "OCR is not configured yet. Enter the details manually.");

  // deno-lint-ignore no-explicit-any
  const settings: any = booth.event_settings ?? {};
  const languageHints: string[] = Array.isArray(settings.ocr_language_hints) ? settings.ocr_language_hints : [];

  const res = await fetch(`https://vision.googleapis.com/v1/images:annotate?key=${encodeURIComponent(key)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      requests: [{
        image: { content: b64 },
        features: [{ type: "DOCUMENT_TEXT_DETECTION" }],
        imageContext: languageHints.length ? { languageHints } : undefined,
      }],
    }),
  });
  if (!res.ok) {
    console.error("vision error", res.status, await res.text());
    throw new HttpError(502, "ocr_failed", "Could not read the card. Try again with better light, or type the details.");
  }
  const out = await res.json();
  const text: string = out?.responses?.[0]?.fullTextAnnotation?.text ?? "";
  const countryCode = String(settings.default_country_code ?? "").replace(/\D/g, "");

  await audit(db, user, "ocr_card", "booth", booth.booth_id, booth.event_id, booth.company_id,
    { chars: text.length, via: body.storage_path ? "storage" : "inline" });

  return json(req, { text, fields: parseBusinessCard(text, countryCode) });
});
