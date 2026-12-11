// =====================================================================
// Expozentra lead-core — ONE shared module used by:
//   * Supabase Edge Functions (Deno)   import "../_shared/lead-core.js"
//   * The desktop + Android + iOS app  import "@shared/lead-core.js"
// Plain JavaScript, no dependencies, so both runtimes load it as is.
// =====================================================================

// ---------- normalisation ----------

export function normalizeEmail(email) {
  if (!email) return null;
  const e = String(email).trim().toLowerCase().replace(/^mailto:/, "");
  return isValidEmail(e) ? e : null;
}

export function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(String(email || "").trim());
}

/**
 * Normalise a phone number to +<digits> (E.164 style).
 * defaultCountryCode: digits only, e.g. "92" for Pakistan, "971" for UAE.
 * Returns null when the result is not 8–15 digits.
 */
export function normalizePhone(phone, defaultCountryCode = "") {
  if (!phone) return null;
  let p = String(phone).trim().replace(/^tel:/i, "").replace(/\(0\)/g, "");
  const plus = p.startsWith("+");
  let digits = p.replace(/\D/g, "");
  if (!digits) return null;
  if (!plus) {
    if (digits.startsWith("00")) digits = digits.slice(2);
    else if (digits.startsWith("0") && defaultCountryCode) digits = defaultCountryCode + digits.slice(1);
    else if (digits.startsWith("0")) return null; // local number, country unknown
    else if (defaultCountryCode && digits.length <= 10) digits = defaultCountryCode + digits;
  }
  if (digits.length < 8 || digits.length > 15) return null;
  return "+" + digits;
}

export function normalizeWebsite(url) {
  if (!url) return null;
  let u = String(url).trim();
  if (!/^https?:\/\//i.test(u)) u = "https://" + u;
  try {
    const parsed = new URL(u);
    return parsed.hostname.includes(".") ? parsed.toString().replace(/\/$/, "") : null;
  } catch { return null; }
}

export function cleanText(v, max = 200) {
  if (v === null || v === undefined) return null;
  const s = String(v).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return s ? s.slice(0, max) : null;
}

/** Sanitise an incoming contact object to the allowed fields. */
export function cleanContact(c = {}, defaultCountryCode = "") {
  return {
    full_name: cleanText(c.full_name, 150),
    company_name: cleanText(c.company_name, 150),
    job_title: cleanText(c.job_title, 150),
    email: c.email ? cleanText(c.email, 200)?.toLowerCase() ?? null : null,
    phone: cleanText(c.phone, 40),
    website: cleanText(c.website, 200),
    country: cleanText(c.country, 80),
    address: cleanText(c.address, 400),
    normalized_email: normalizeEmail(c.email),
    normalized_phone: normalizePhone(c.phone, defaultCountryCode),
  };
}

// ---------- vCard / MeCard (QR digital cards and NFC tags) ----------

/** Parse a vCard 2.1/3.0/4.0 text into contact fields. */
export function parseVCard(text) {
  if (!text || !/BEGIN:VCARD/i.test(text)) return null;
  // unfold folded lines
  const lines = String(text).replace(/\r\n[ \t]/g, "").replace(/\n[ \t]/g, "").split(/\r?\n/);
  const out = {};
  for (const raw of lines) {
    const idx = raw.indexOf(":");
    if (idx < 0) continue;
    const keyPart = raw.slice(0, idx).toUpperCase();
    const value = raw.slice(idx + 1).replace(/\\n/gi, " ").replace(/\\,/g, ",").replace(/\\;/g, ";").trim();
    const key = keyPart.split(";")[0].replace(/^ITEM\d+\./, "");
    if (!value) continue;
    switch (key) {
      case "FN": out.full_name ??= value; break;
      case "N": {
        if (!out.full_name) {
          const [last, first, middle] = value.split(";");
          out.full_name = [first, middle, last].filter(Boolean).join(" ").trim() || undefined;
        }
        break;
      }
      case "ORG": out.company_name ??= value.split(";")[0]; break;
      case "TITLE": out.job_title ??= value; break;
      case "EMAIL": out.email ??= value; break;
      case "TEL": out.phone ??= value; break;
      case "URL": out.website ??= value; break;
      case "ADR": {
        const parts = value.split(";").map((s) => s.trim()).filter(Boolean);
        out.address ??= parts.join(", ");
        const country = value.split(";")[6];
        if (country) out.country ??= country.trim();
        break;
      }
    }
  }
  return Object.keys(out).length ? out : null;
}

/** Parse a MECARD:N:...;TEL:...;EMAIL:...;; payload. */
export function parseMeCard(text) {
  if (!text || !/^MECARD:/i.test(text)) return null;
  const body = text.replace(/^MECARD:/i, "");
  const out = {};
  for (const part of body.split(/(?<!\\);/)) {
    const i = part.indexOf(":");
    if (i < 0) continue;
    const k = part.slice(0, i).toUpperCase();
    const v = part.slice(i + 1).replace(/\\(.)/g, "$1").trim();
    if (!v) continue;
    if (k === "N") out.full_name = v.includes(",") ? v.split(",").reverse().join(" ").trim() : v;
    if (k === "TEL") out.phone ??= v;
    if (k === "EMAIL") out.email ??= v;
    if (k === "ORG") out.company_name ??= v;
    if (k === "URL") out.website ??= v;
    if (k === "ADR") out.address ??= v;
    if (k === "TITLE") out.job_title ??= v;
  }
  return Object.keys(out).length ? out : null;
}

const JSON_KEYS = {
  full_name: ["full_name", "fullname", "name", "visitor_name", "attendee_name", "display_name"],
  first_name: ["first_name", "firstname", "given_name", "fname"],
  last_name: ["last_name", "lastname", "surname", "family_name", "lname"],
  email: ["email", "e_mail", "mail", "email_address"],
  phone: ["phone", "mobile", "tel", "telephone", "phone_number", "mobile_number", "whatsapp", "cell"],
  company_name: ["company", "company_name", "organization", "organisation", "org", "employer", "firm"],
  job_title: ["job_title", "title", "designation", "position", "role", "jobtitle"],
  country: ["country", "nationality"],
  website: ["website", "url", "web"],
};

/** A badge QR holding JSON, e.g. {"name":"Sara Ahmed","email":"…","company":"…"} (nested objects too). */
export function parseJsonContact(text) {
  const t = String(text || "").trim();
  if (!t.startsWith("{")) return null;
  let o;
  try { o = JSON.parse(t); } catch { return null; }
  const flat = {};
  (function walk(v) {
    if (!v || typeof v !== "object") return;
    for (const [k, x] of Object.entries(v)) {
      if (x && typeof x === "object") walk(x);
      else if (x != null && String(x).trim()) flat[k.toLowerCase().replace(/[\s-]+/g, "_")] ??= String(x).trim();
    }
  })(o);
  const pick = (keys) => keys.map((k) => flat[k]).find(Boolean) ?? null;
  const out = {};
  for (const f of ["email", "phone", "company_name", "job_title", "country", "website"]) {
    const v = pick(JSON_KEYS[f]);
    if (v) out[f] = v;
  }
  const full = pick(JSON_KEYS.full_name) ||
    [pick(JSON_KEYS.first_name), pick(JSON_KEYS.last_name)].filter(Boolean).join(" ");
  if (full) out.full_name = full;
  return out.full_name || out.email || out.phone ? out : null;
}

/** A badge QR holding plain lines of text with at least an email or phone. */
export function parseTextContact(text) {
  const t = String(text || "").trim();
  if (!t || t.length > 1000 || /^https?:\/\/\S+$/i.test(t)) return null;
  // "Name: Sara | Email: sara@x.ae" style → one field per line
  const lined = t.replace(/\s*[|;]\s*/g, "\n").replace(/^\s*(name|email|e-mail|phone|mobile|tel|company|organization|title|designation|country)\s*[:=]\s*/gim, "");
  const r = parseBusinessCard(lined);
  const out = {};
  for (const [k, f] of Object.entries(r)) if (f.value) out[k] = f.value;
  return out.email || out.phone ? out : null;
}

/** A link whose query holds contact details, e.g. https://reg.site/v?name=Sara&email=sara@x.ae */
export function parseUrlContact(text) {
  const t = String(text || "").trim();
  if (!/^https?:\/\/\S+$/i.test(t)) return null;
  let u;
  try { u = new URL(t); } catch { return null; }
  const obj = {};
  for (const [k, v] of u.searchParams) obj[k] = v;
  const c = parseJsonContact(JSON.stringify(obj));
  return c ? { ...c, website: c.website ?? t } : null;
}

/** A QR or NFC payload that itself carries contact data (not an event badge). */
export function parseContactPayload(text) {
  return parseVCard(text) || parseMeCard(text) || parseJsonContact(text) || parseUrlContact(text) || parseTextContact(text);
}

export const BOOTH_JOIN_PREFIX = "EXPOZENTRA-JOIN:";

// ---------- business card OCR → fields with confidence ----------

// "md" is deliberately not here: on South Asian cards "Md" is usually Muhammad (a name).
const TITLE_WORDS = /\b(ceo|cto|cfo|coo|cmo|cio|founder|co-founder|director|manager|mgr|head|president|vice|vp|svp|evp|engineer|officer|executive|consultant|sales|marketing|owner|partner|lead|specialist|coordinator|chairman|chairperson|gm|architect|analyst|advisor|adviser|representative|buyer|purchasing|procurement|supervisor|assistant|associate|administrator|accountant|auditor|designer|developer|programmer|technician|agent|scientist|researcher|professor|lecturer|teacher|intern|trainee|secretary|treasurer|editor|producer|planner|merchandiser|controller|superintendent|foreman|principal|chief|senior|junior|account|business development|operations|strategist|recruiter|hr|pharmacist|physician|surgeon|nurse|attorney|lawyer|counsel)\b/i;
// Arabic / Urdu job words (\b does not work with Arabic script)
const TITLE_WORDS_AR = /(مدير|رئيس|مهندس|مستشار|مندوب|مسؤول|منسق|محاسب|أخصائي|اخصائي|مشرف|نائب|مؤسس|شريك|مینیجر|ڈائریکٹر|انجینئر)/;
const isTitle = (l) => (TITLE_WORDS.test(l) || TITLE_WORDS_AR.test(l) || /^m\.?d\.?$/i.test(l.trim()));
const COMPANY_WORDS = /\b(ltd|limited|llc|l\.l\.c|fze|fzco|fzc|fz-llc|wll|w\.l\.l|inc|corp|corporation|company|co\.|pvt|private|group|gmbh|plc|s\.a\.|industries|enterprises|solutions|technologies|technology|trading|traders|international|holding|holdings|est\.|establishment|studio|agency|consulting|consultancy|labs|systems|services|contracting|manufacturing)\b/i;
const ADDRESS_WORDS = /\b(street|st\.|road|rd\.|avenue|ave|floor|suite|block|plaza|tower|building|p\.?o\.? box|sector|phase|lane|blvd|boulevard|city|district|area|zone|marina|downtown|jumeirah|deira|bur dubai|business bay|free zone|dubai|abu dhabi|sharjah|ajman|riyadh|jeddah|dammam|doha|kuwait|muscat|manama|karachi|lahore|islamabad|london|uae|ksa|pakistan)\b/i;
const HONORIFIC = /^(mr|mrs|ms|miss|dr|eng|engr|prof|sheikh|sh|h\.?\s?e)\.?\s+/i;
const DEGREES = /(,\s*|\s+)(ph\.?d|mba|cpa|pmp|msc|bsc|ceng|p\.?e|acca|cfa)\.?\s*$/i;
/** Strip "Dr." / ", PhD" so the person's name itself remains. */
const cleanName = (l) => { let s = l.trim(), prev; do { prev = s; s = s.replace(DEGREES, "").trim(); } while (s !== prev); return s.replace(HONORIFIC, "").trim(); };
/** "Sara Ahmed - Marketing Director" / "Sara Ahmed, CEO" → [name, title] */
function splitNameTitle(l) {
  const parts = l.split(/\s+[-–—|]\s+|\s*,\s*|\s+\/\s+/).map((s) => s.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  const ti = parts.findIndex((p) => isTitle(p) && !COMPANY_WORDS.test(p));
  if (ti < 0) return null;
  const rest = parts.filter((_, i) => i !== ti).join(" ");
  return { name: rest, title: parts[ti] };
}

/**
 * Turn OCR text from a business card into suggested fields.
 * Each field: { value, confidence: "high" | "review" | "missing" }
 * Nothing here is treated as verified — the review screen must confirm.
 */
export function parseBusinessCard(text, defaultCountryCode = "") {
  const lines = String(text || "")
    .split(/\r?\n/).map((l) => l.replace(/\s+/g, " ").trim()).filter((l) => l.length > 1);
  const used = new Set();
  const field = (value, confidence) => ({ value: value ?? "", confidence: value ? confidence : "missing" });

  // email
  let email = null;
  for (const [i, l] of lines.entries()) {
    const m = l.match(/[A-Z0-9._%+-]+\s?@\s?[A-Z0-9.-]+\.[A-Z]{2,}/i);
    if (m) { email = m[0].replace(/\s/g, "").toLowerCase(); used.add(i); break; }
  }

  // phones (prefer mobile labels)
  const phones = [];
  for (const [i, l] of lines.entries()) {
    if (/fax/i.test(l)) continue;
    const matches = l.match(/(\+?\d[\d\s().-]{6,}\d)/g);
    if (matches) {
      for (const m of matches) {
        const n = normalizePhone(m, defaultCountryCode);
        if (n) phones.push({ raw: m.trim(), n, mobile: /mob|cell|m[:.]|whats/i.test(l), i });
      }
    }
  }
  phones.sort((a, b) => Number(b.mobile) - Number(a.mobile));
  const phone = phones[0] ?? null;
  phones.forEach((p) => used.add(p.i));

  // website
  let website = null;
  for (const [i, l] of lines.entries()) {
    if (used.has(i)) continue;
    const m = l.match(/((https?:\/\/)?(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(\/\S*)?)/i);
    if (m && !l.includes("@") && (/www\.|https?:/i.test(m[0]) || /\.(com|net|org|io|co|pk|ae|sa|biz|info)\b/i.test(m[0]))) {
      website = m[0]; used.add(i); break;
    }
  }

  const isNameLike = (l) => {
    const n = cleanName(l);
    return /^[\p{L}][\p{L}'.-]*(\s[\p{L}][\p{L}'.-]*){1,4}$/u.test(n) &&
      !COMPANY_WORDS.test(n) && !isTitle(n) && !ADDRESS_WORDS.test(n);
  };

  // a line holding both: "Sara Ahmed - Marketing Director"
  let name = null, nameConf = "review", title = null, titleIdx = -1;
  for (const [i, l] of lines.entries()) {
    if (used.has(i)) continue;
    const s = splitNameTitle(l);
    if (s && isNameLike(s.name)) { name = cleanName(s.name); title = s.title; titleIdx = i; nameConf = "high"; used.add(i); break; }
  }

  // job title: a short title-word line that is not the company name
  if (!title) {
    for (const [i, l] of lines.entries()) {
      if (used.has(i)) continue;
      if (isTitle(l) && !COMPANY_WORDS.test(l) && l.length <= 60 && !/\d{3,}/.test(l)) { title = l; titleIdx = i; used.add(i); break; }
    }
  }

  // name: score each name-like line. Matching the email ("sara.ahmed@") is the
  // strongest signal, then sitting next to the title, then being near the top.
  if (!name) {
    const local = (email ?? "").split("@")[0].toLowerCase();
    const tokens = local.split(/[._\-+\d]+/).filter((t) => t.length >= 3);
    let best = null;
    for (const [i, l] of lines.entries()) {
      if (used.has(i) || !isNameLike(l)) continue;
      const low = cleanName(l).toLowerCase();
      let score = 0;
      if (tokens.some((t) => low.includes(t)) || (local.length >= 3 && low.replace(/[^\p{L}]/gu, "").includes(local.replace(/[^a-z]/g, "")))) score += 3;
      if (titleIdx >= 0 && Math.abs(i - titleIdx) === 1) score += 2;
      if (i <= 1) score += 1;
      if (!best || score > best.score) best = { i, score };
    }
    if (best) { name = cleanName(lines[best.i]); used.add(best.i); nameConf = best.score >= 2 ? "high" : "review"; }
  }

  // company: a line with a company word; else the line beside the title/name;
  // else the email domain
  let company = null, companyConf = "review";
  for (const [i, l] of lines.entries()) {
    if (used.has(i)) continue;
    if (COMPANY_WORDS.test(l) && !/@/.test(l)) { company = l; used.add(i); companyConf = "high"; break; }
  }
  if (!company && titleIdx >= 0) {
    for (const i of [titleIdx + 1, titleIdx - 1]) {
      const l = lines[i];
      if (l && !used.has(i) && !/@|\d{4,}|https?:|www\./i.test(l) && !ADDRESS_WORDS.test(l) && l.length <= 60) { company = l; used.add(i); break; }
    }
  }
  if (!company && email) {
    const domain = email.split("@")[1]?.split(".")[0];
    const generic = ["gmail", "yahoo", "hotmail", "outlook", "live", "icloud", "aol", "proton", "msn", "ymail"];
    if (domain && !generic.includes(domain)) company = domain.charAt(0).toUpperCase() + domain.slice(1);
  }

  // address: remaining lines with address words
  const addr = lines.filter((l, i) => !used.has(i) && (ADDRESS_WORDS.test(l) || /\d{3,}/.test(l) && /,/.test(l)));

  return {
    full_name: field(name, nameConf),
    job_title: field(title, "review"),
    company_name: field(company, companyConf),
    email: field(email, email && isValidEmail(email) ? "high" : "review"),
    phone: field(phone?.raw ?? null, phone ? "high" : "missing"),
    website: field(website, "review"),
    address: field(addr.join(", ") || null, "review"),
    country: field(null, "missing"),
  };
}

// ---------- lead scoring ----------

/** Default rules from the blueprint (max 30+25+20+15+10 = 100); exhibitors can override in exhibitors.settings.scoring */
export const DEFAULT_SCORING = {
  purchase_intention: { immediate: 30, planned: 15, researching: 5 },
  timeline: { within_30_days: 25, within_90_days: 15, within_6_months: 8, later: 0 },
  decision_maker: 20,
  budget_confirmed: 15,
  product_interest: 10,
  hot_min: 80,
  warm_min: 50,
};

/**
 * qualification: { purchase_intention, decision_maker, budget_confirmed, product_interest:[], answers:{questionId:value} }
 * questions: rows from qualification_questions (with score_rules)
 */
export function scoreLead(qualification = {}, questions = [], rules = DEFAULT_SCORING) {
  const r = { ...DEFAULT_SCORING, ...(rules || {}) };
  let score = 0;
  score += r.purchase_intention?.[qualification.purchase_intention] ?? 0;
  score += r.timeline?.[qualification.timeline] ?? 0;
  if (qualification.decision_maker === true) score += r.decision_maker;
  if (qualification.budget_confirmed === true) score += r.budget_confirmed;
  if (Array.isArray(qualification.product_interest) && qualification.product_interest.length) score += r.product_interest;

  const answers = qualification.answers || {};
  for (const q of questions) {
    const a = answers[q.id];
    if (a === undefined || a === null || a === "") continue;
    const rulesQ = q.score_rules || {};
    if (Array.isArray(a)) for (const v of a) score += Number(rulesQ[String(v)] ?? 0);
    else if (q.type === "rating") score += Number(rulesQ.per_point ?? 0) * Number(a);
    else score += Number(rulesQ[String(a)] ?? 0);
  }
  score = Math.max(0, Math.min(100, Math.round(score)));
  const priority = score >= r.hot_min ? "hot" : score >= r.warm_min ? "warm" : "cold";
  return { score, priority };
}

// ---------- ids ----------

export function uuidv4() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
