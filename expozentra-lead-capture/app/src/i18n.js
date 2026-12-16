// Languages of the scanner app. t("key", { vars }) gives the text in the chosen language, English when a text is missing.
// Texts: i18n-strings.js (one block per language: add a language there, nothing else changes).
// Form questions and the consent text are translated by the organizer / company admin in the form editor (field.i18n).
import { STRINGS } from "./i18n-strings.js";

// [code, name in the language itself, right-to-left]
export const LANGS = [
  ["en", "English", false], ["ar", "العربية", true], ["ur", "اردو", true], ["hi", "हिन्दी", false], ["bn", "বাংলা", false],
  ["fr", "Français", false], ["es", "Español", false], ["pt", "Português", false], ["de", "Deutsch", false], ["it", "Italiano", false],
  ["ru", "Русский", false], ["tr", "Türkçe", false], ["fa", "فارسی", true], ["zh", "中文（简体）", false], ["ja", "日本語", false], ["ko", "한국어", false],
];
const KEY = "ez_lang";
const pick = () => {
  let saved = null;
  try { saved = localStorage.getItem(KEY); } catch { /* private mode */ }
  if (saved && STRINGS[saved]) return saved;
  const nav = (navigator.languages ?? [navigator.language ?? "en"]).map((l) => String(l).slice(0, 2).toLowerCase());
  return nav.find((l) => STRINGS[l]) ?? "en";
};
let lang = pick();

export const currentLang = () => lang;
export const isRtl = () => !!LANGS.find((l) => l[0] === lang)?.[2];

export function applyLang() {
  document.documentElement.lang = lang;
  document.documentElement.dir = isRtl() ? "rtl" : "ltr";
}
export function setLang(code) {
  if (!STRINGS[code]) return;
  lang = code;
  try { localStorage.setItem(KEY, code); } catch { /* */ }
  applyLang();
}

export function t(key, vars) {
  let s = STRINGS[lang]?.[key] ?? STRINGS.en[key] ?? key;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(String(v ?? ""));
  return s;
}

// translated parts of a form field (field.i18n[lang] = { label, help, options: [...] }), the original otherwise
export const fieldLabel = (f) => f?.i18n?.[lang]?.label || f?.label || "";
export const fieldHelp = (f) => f?.i18n?.[lang]?.help || f?.help || "";
export const optionLabel = (f, i, o) => f?.i18n?.[lang]?.options?.[i] || o?.label || "";
export const consentText = (form, fallback) => form?.consent_i18n?.[lang] || form?.consent_text || fallback;
