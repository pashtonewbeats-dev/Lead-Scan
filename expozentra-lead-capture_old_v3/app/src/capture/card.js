// Business card capture: native camera on phones, webcam or file upload on desktop.
// Images are resized to max 1600 px and saved as JPEG (~200–400 KB).
import { isNative } from "../lib/platform.js";

const MAX_SIDE = 1600;

/** Phone: open the native camera. Returns a JPEG Blob or null if cancelled. */
export async function takeCardPhotoNative() {
  const { Camera, CameraResultType, CameraSource } = await import("@capacitor/camera");
  try {
    const photo = await Camera.getPhoto({
      source: CameraSource.Camera,
      resultType: CameraResultType.Uri,
      quality: 85,
      width: MAX_SIDE,
      correctOrientation: true,
      saveToGallery: false,          // never put visitor cards in the phone's gallery
      allowEditing: true,            // lets staff crop to the card
    });
    const blob = await (await fetch(photo.webPath)).blob();
    return compress(blob);
  } catch (e) {
    if (/cancel/i.test(String(e?.message ?? e))) return null;
    throw e;
  }
}

/** Desktop webcam preview into container. Returns { capture(): Promise<Blob>, stop() }. */
export async function startWebcamCard(container, { onError } = {}) {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false,
    });
  } catch {
    onError?.("Camera not available. Upload a photo of the card instead.");
    return null;
  }
  const video = document.createElement("video");
  video.setAttribute("playsinline", "");
  video.muted = true;
  video.className = "scan-video";
  const guide = document.createElement("div");
  guide.className = "card-guide";
  container.replaceChildren(video, guide);
  video.srcObject = stream;
  await video.play();
  return {
    async capture() {
      const c = document.createElement("canvas");
      // crop to the card guide area (centre 80% width, 3.5:2 ratio)
      const vw = video.videoWidth, vh = video.videoHeight;
      const w = Math.round(vw * 0.8), h = Math.min(Math.round(w / 1.75), vh);
      c.width = w; c.height = h;
      c.getContext("2d").drawImage(video, (vw - w) / 2, (vh - h) / 2, w, h, 0, 0, w, h);
      const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.9));
      return compress(blob);
    },
    stop() { stream.getTracks().forEach((t) => t.stop()); video.srcObject = null; },
  };
}

/** Resize + light contrast boost, output JPEG. */
export async function compress(blob) {
  const bmp = await createImageBitmap(blob);
  const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  const ctx = c.getContext("2d");
  ctx.filter = "contrast(1.15) brightness(1.03)";
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((r) => c.toBlob(r, "image/jpeg", 0.82));
}

export const canUseNativeCamera = isNative;
