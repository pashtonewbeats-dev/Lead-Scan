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
    formats: [BarcodeFormat.QrCode, BarcodeFormat.Pdf417, BarcodeFormat.Aztec, BarcodeFormat.DataMatrix, BarcodeFormat.Code128],
    autoZoom: true,
  });
  return barcodes?.[0]?.rawValue ?? barcodes?.[0]?.displayValue ?? null;
}

/**
 * Desktop webcam scanner. Renders into `container` and calls onCode(text)
 * for every new code. Returns a stop() function.
 * continuous=true keeps scanning (rapid scan mode), ignoring repeats for 4 s.
 */
export async function startWebcamScanner(container, onCode, { continuous = false, onError } = {}) {
  if (!("BarcodeDetector" in window)) await import("barcode-detector/polyfill");
  // deno-lint-ignore no-undef
  const detector = new window.BarcodeDetector({ formats: ["qr_code", "pdf417", "aztec", "data_matrix", "code_128"] });

  const video = document.createElement("video");
  video.setAttribute("playsinline", "");
  video.muted = true;
  video.className = "scan-video";
  const frame = document.createElement("div");
  frame.className = "scan-frame";
  container.replaceChildren(video, frame);

  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false,
    });
  } catch (e) {
    onError?.(e.name === "NotAllowedError" ? "Camera access was blocked. Allow it in the browser address bar." : "No camera found. Use a USB scanner or manual entry.");
    return () => {};
  }
  video.srcObject = stream;
  await video.play();

  let stopped = false;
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
    } catch { /* frame not ready */ }
    setTimeout(tick, 120);
  };
  const stop = () => {
    stopped = true;
    stream.getTracks().forEach((t) => t.stop());
    video.srcObject = null;
  };
  tick();
  return stop;
}

/** Read a QR from an image file (e.g. a screenshot of an e-badge). */
export async function scanImageFile(file) {
  if (!("BarcodeDetector" in window)) await import("barcode-detector/polyfill");
  const bitmap = await createImageBitmap(file);
  const detector = new window.BarcodeDetector({ formats: ["qr_code", "pdf417", "aztec", "data_matrix"] });
  const codes = await detector.detect(bitmap);
  return codes[0]?.rawValue ?? null;
}

export { scanNative, isNative as nativeScannerAvailable };
