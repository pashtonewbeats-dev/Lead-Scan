// QR / badge scanning.
//  * Android + iOS: Google ML Kit native scanner (fast, works in poor light)
//  * Desktop browsers: webcam + BarcodeDetector (native in Chrome/Edge, WASM polyfill elsewhere)
//  * USB / Bluetooth scanners: see wedge.js (they type the code like a keyboard)
import { isNative, platform } from "../lib/platform.js";

/** Native one-shot scan with the ready-made full-screen UI. Returns the raw text or null. */
async function scanNative() {
  const { BarcodeScanner, BarcodeFormat } = await import("@capacitor-mlkit/barcode-scanning");
  const { supported } = await BarcodeScanner.isSupported();
  if (!supported) throw new Error("This device has no usable camera.");

  if (platform === "android") {
    const { available } = await BarcodeScanner.isGoogleBarcodeScannerModuleAvailable();
    if (!available) {
      await BarcodeScanner.installGoogleBarcodeScannerModule();
      throw new Error("Installing the Google scanner module. Try again in a few seconds.");
    }
  } else {
    const perm = await BarcodeScanner.requestPermissions();
    if (perm.camera !== "granted" && perm.camera !== "limited") {
      throw new Error("Camera permission is off. Enable it in Settings.");
    }
  }
  const { barcodes } = await BarcodeScanner.scan({
    formats: [BarcodeFormat.QrCode, BarcodeFormat.Pdf417, BarcodeFormat.Aztec, BarcodeFormat.DataMatrix,
      BarcodeFormat.Code128, BarcodeFormat.Code39, BarcodeFormat.Code93, BarcodeFormat.Codabar, BarcodeFormat.Itf,
      BarcodeFormat.Ean13, BarcodeFormat.Ean8, BarcodeFormat.UpcA, BarcodeFormat.UpcE],
    autoZoom: true,
  });
  return barcodes?.[0]?.rawValue ?? barcodes?.[0]?.displayValue ?? null;
}

/**
 * Desktop webcam scanner. Renders into `container` and calls onCode(text)
 * for every new code. Returns a stop() function.
 * continuous=true keeps scanning (rapid scan mode), ignoring repeats for 4 s.
 */
// 2D codes (QR, PDF417 on many badges, Aztec, Data Matrix) and the common 1D barcodes.
const WANT = ["qr_code", "pdf417", "aztec", "data_matrix",
  "code_128", "code_39", "code_93", "codabar", "itf", "ean_13", "ean_8", "upc_a", "upc_e"];

/** A BarcodeDetector that can really read QR codes. Windows/Linux Chrome expose a
 *  native BarcodeDetector that supports no formats and throws on detect(), so
 *  use the native one only if it lists qr_code; otherwise the ZXing WASM one. */
async function makeDetector(want = WANT) {
  if ("BarcodeDetector" in window) {
    try {
      const native = await window.BarcodeDetector.getSupportedFormats();
      // use the browser's own reader only if it handles both QR and barcodes;
      // some report QR support but no 1D formats, so barcodes would never read
      if (native.includes("qr_code") && native.includes("code_128") && native.includes("code_39")) {
        return new window.BarcodeDetector({ formats: want.filter((f) => native.includes(f)) });
      }
    } catch { /* fall through to WASM */ }
  }
  const { BarcodeDetector } = await import("barcode-detector/ponyfill");
  return new BarcodeDetector({ formats: want });
}

export async function startWebcamScanner(container, onCode, { continuous = false, onError } = {}) {
  let detector;
  try {
    detector = await makeDetector();
  } catch {
    onError?.("The code reader could not load. Check your connection, or use manual entry.");
    return () => {};
  }

  const video = document.createElement("video");
  video.setAttribute("playsinline", "");
  video.muted = true;
  video.className = "scan-video";
  const frame = document.createElement("div");
  frame.className = "scan-frame";
  container.replaceChildren(video, frame);

  let stream, caps = {}, track = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      // barcodes have thin bars: ask for the sharpest picture the camera has
      video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false,
    });
    // keep refocusing (helps 1D barcodes held close to a webcam); ignored where unsupported
    track = stream.getVideoTracks()[0];
    caps = track?.getCapabilities?.() ?? {};
    if (caps.focusMode?.includes?.("continuous")) {
      track.applyConstraints({ advanced: [{ focusMode: "continuous" }] }).catch(() => {});
    }
  } catch (e) {
    onError?.(e.name === "NotAllowedError" ? "Camera access was blocked. Allow it in the browser address bar." : "No camera found. Use a USB scanner or manual entry.");
    return () => {};
  }
  video.srcObject = stream;
  await video.play();

  let stopped = false, fails = 0;
  const seen = new Map(); // text -> time
  const tick = async () => {
    if (stopped) return;
    try {
      if (video.readyState >= 2) {
        const codes = await detector.detect(video);
        for (const c of codes) {
          const text = c.rawValue;
          if (!text) continue;
          const last = seen.get(text) ?? 0;
          if (Date.now() - last < 4000) continue;
          seen.set(text, Date.now());
          onCode(text);
          if (!continuous) { stop(); return; }
        }
      }
      fails = 0;
    } catch (e) {
      // a frame that isn't ready fails now and then; a decoder that always fails is a real error
      if (++fails === 25) { console.error("Barcode detect failing:", e); onError?.("Scanning isn't working in this browser. Try Chrome, or use manual entry."); }
    }
    setTimeout(tick, 120);
  };
  const stop = () => {
    stopped = true;
    stream.getTracks().forEach((t) => t.stop());
    video.srcObject = null;
  };
  tick();
  // torch (phone browsers that allow it, mostly Chrome on Android)
  let torchOn = false;
  stop.hasTorch = !!caps.torch;
  stop.torch = async () => { torchOn = !torchOn; await track?.applyConstraints({ advanced: [{ torch: torchOn }] }).catch(() => {}); return torchOn; };
  return stop;
}

const NATIVE_FORMATS = ["QrCode", "Pdf417", "Aztec", "DataMatrix", "Code128", "Code39", "Code93", "Codabar", "Itf", "Ean13", "Ean8", "UpcA", "UpcE"];

/**
 * Android + iOS: the camera stays open behind the app (ML Kit live scanning) and every code found
 * calls onCode(text). No full-screen scanner that closes after each badge, so scanning many visitors
 * in a row is instant. The page must be transparent while it runs: the html element gets the class
 * "native-scan" (see styles.css) and only the scanner overlay is drawn.
 * Returns { stop(), torch() } or null when live scanning is not available (then use scanNative()).
 */
export async function startNativeLive(onCode, { onError } = {}) {
  if (!isNative) return null;
  const { BarcodeScanner, BarcodeFormat, LensFacing } = await import("@capacitor-mlkit/barcode-scanning");
  if (typeof BarcodeScanner.startScan !== "function") return null;
  const { supported } = await BarcodeScanner.isSupported();
  if (!supported) { onError?.("This device has no usable camera."); return null; }
  const perm = await BarcodeScanner.requestPermissions();
  if (perm.camera !== "granted" && perm.camera !== "limited") {
    onError?.("Camera permission is off. Enable it for Expozentra Leads in the phone's Settings.");
    return null;
  }
  document.documentElement.classList.add("native-scan");
  const listener = await BarcodeScanner.addListener("barcodesScanned", (ev) => {
    for (const b of ev.barcodes ?? []) { const t = b.rawValue ?? b.displayValue; if (t) onCode(t); }
  });
  try {
    await BarcodeScanner.startScan({ formats: NATIVE_FORMATS.map((f) => BarcodeFormat[f]).filter(Boolean), lensFacing: LensFacing?.Back });
  } catch (e) {
    await listener.remove();
    document.documentElement.classList.remove("native-scan");
    onError?.(e.message || "The camera could not start.");
    return null;
  }
  let stopped = false;
  return {
    hasTorch: true,
    torch: async () => { try { await BarcodeScanner.toggleTorch(); return (await BarcodeScanner.isTorchEnabled()).enabled; } catch { return false; } },
    stop: async () => {
      if (stopped) return; stopped = true;
      document.documentElement.classList.remove("native-scan");
      try { await listener.remove(); } catch { /* */ }
      try { await BarcodeScanner.stopScan(); } catch { /* */ }
    },
  };
}

/** Read a QR from an image file (e.g. a screenshot of an e-badge). */
export async function scanImageFile(file) {
  const bitmap = await createImageBitmap(file);
  const detector = await makeDetector();
  const codes = await detector.detect(bitmap);
  return codes[0]?.rawValue ?? null;
}

export { scanNative, isNative as nativeScannerAvailable };
