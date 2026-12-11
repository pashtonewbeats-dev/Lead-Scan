// NFC capture.
//  * Android + iOS: phone NFC reads NDEF tags/cards (vCard, MeCard, URL, text).
//    iPhone: tag reading only; phone-to-phone contact exchange is not possible.
//  * Desktop: USB readers (e.g. ACR122U / ACR1252U) through either
//      a) keyboard-emulation mode → handled by wedge.js, or
//      b) a small local helper app that exposes a WebSocket (VITE_NFC_HELPER_URL).
//    Web NFC is NOT used (Chrome-Android only, not on desktop).
import { isNative } from "../lib/platform.js";
import { parseContactPayload } from "@shared/lead-core.js";

/** Turn NDEF string records into { contact?, url?, text?, uid? } */
export function interpretNdef(records = [], uid = null) {
  const texts = records.map((r) => (typeof r.payload === "string" ? r.payload : "")).filter(Boolean);
  for (const t of texts) {
    const contact = parseContactPayload(t);
    if (contact) return { contact, uid, raw: t };
  }
  const url = texts.find((t) => /^https?:\/\//i.test(t));
  if (url) return { url, uid, raw: url };
  return { text: texts.join("\n") || null, uid, raw: texts.join("\n") };
}

export async function nfcSupported() {
  if (isNative) {
    try {
      const { NFC } = await import("@exxili/capacitor-nfc");
      return (await NFC.isSupported()).supported;
    } catch { return false; }
  }
  return !!import.meta.env.VITE_NFC_HELPER_URL;
}

/**
 * Wait for one tap. Resolves with interpretNdef() output.
 * Returns { promise, cancel }.
 */
export function readOnce({ timeoutMs = 30000 } = {}) {
  let cancel = () => {};
  const promise = new Promise(async (resolve, reject) => {
    const timer = setTimeout(() => { cancel(); reject(new Error("No card detected. Try again.")); }, timeoutMs);

    if (isNative) {
      const { NFC } = await import("@exxili/capacitor-nfc");
      const offRead = NFC.onRead((data) => {
        const view = data.string();
        const records = view.messages.flatMap((m) => m.records);
        cleanup();
        resolve(interpretNdef(records, view.tagInfo?.uid ?? null));
      });
      const offErr = NFC.onError((e) => { cleanup(); reject(new Error(e?.error || "NFC read failed")); });
      const cleanup = () => { clearTimeout(timer); offRead(); offErr(); NFC.cancelScan().catch(() => {}); };
      cancel = () => { cleanup(); };
      NFC.startScan().catch(() => {}); // iOS shows the system sheet; Android is always listening
      return;
    }

    // Desktop helper protocol (JSON over WebSocket):
    //   helper → app: {"type":"tag","uid":"04A1...","records":[{"type":"T|U|vcard","payload":"..."}]}
    const url = import.meta.env.VITE_NFC_HELPER_URL;
    if (!url) { clearTimeout(timer); reject(new Error("No NFC reader configured on this computer.")); return; }
    let ws;
    try { ws = new WebSocket(url); } catch { clearTimeout(timer); reject(new Error("NFC helper not running.")); return; }
    const done = () => { clearTimeout(timer); try { ws.close(); } catch { /* */ } };
    cancel = done;
    ws.onerror = () => { done(); reject(new Error("NFC helper not running. Start the ExpoZentra NFC helper or use the USB reader in keyboard mode.")); };
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === "tag") { done(); resolve(interpretNdef(msg.records ?? [], msg.uid ?? null)); }
      } catch { /* ignore */ }
    };
  });
  return { promise, cancel: () => cancel() };
}
