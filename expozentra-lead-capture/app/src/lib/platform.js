// Platform detection and device info for web (desktop), Android and iOS.
import { Capacitor } from "@capacitor/core";

export const isNative = Capacitor.isNativePlatform();
export const platform = isNative ? Capacitor.getPlatform() : "web"; // "web" | "android" | "ios"
export const APP_VERSION = import.meta.env.VITE_APP_VERSION || "1.0.0";

export async function deviceInfo() {
  if (!isNative) {
    const ua = navigator.userAgent;
    const browser = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "Browser";
    const os = /Windows/.test(ua) ? "Windows" : /Mac OS/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "Desktop";
    return { platform: "web", device_name: `${browser} on ${os}`, app_version: APP_VERSION };
  }
  const { Device } = await import("@capacitor/device");
  const info = await Device.getInfo();
  return {
    platform,
    device_name: `${info.manufacturer ?? ""} ${info.model ?? ""}`.trim() || platform,
    app_version: APP_VERSION,
  };
}

export function isOnline() {
  return navigator.onLine;
}

/** Subscribe to connectivity changes; native uses the Network plugin (more reliable in WebViews). */
export async function onConnectivityChange(cb) {
  if (isNative) {
    const { Network } = await import("@capacitor/network");
    Network.addListener("networkStatusChange", (s) => cb(s.connected));
  }
  window.addEventListener("online", () => cb(true));
  window.addEventListener("offline", () => cb(false));
}

/** Short confirmation feedback: vibration on phones, beep on all platforms. */
export async function feedback(kind = "success") {
  try {
    if (isNative) {
      const { Haptics, NotificationType } = await import("@capacitor/haptics");
      await Haptics.notification({ type: kind === "success" ? NotificationType.Success : NotificationType.Warning });
    } else if (navigator.vibrate) navigator.vibrate(kind === "success" ? 60 : [40, 60, 40]);
  } catch { /* ignore */ }
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = kind === "success" ? 1320 : 440;
    g.gain.value = 0.08;
    o.connect(g); g.connect(ctx.destination);
    o.start(); o.stop(ctx.currentTime + (kind === "success" ? 0.09 : 0.25));
    o.onended = () => ctx.close();
  } catch { /* ignore */ }
}
