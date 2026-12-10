// Keyboard-wedge scanners: USB QR/barcode guns, Bluetooth ring scanners paired
// with a phone or laptop, rugged Android devices in "keyboard output" mode, and
// USB NFC readers in keyboard-emulation mode. They "type" the code very fast and
// end with Enter. We tell them apart from a person typing by keystroke speed.

/**
 * listen(onScan) → stop()
 * Ignores keys while the user is typing in an input, unless that input has
 * data-wedge="allow" (e.g. the scanner screen's hidden capture field).
 */
export function listenForWedge(onScan, { minLength = 4, maxGapMs = 45 } = {}) {
  let buf = "";
  let lastTime = 0;
  let fastKeys = 0;

  const handler = (e) => {
    const el = document.activeElement;
    const typing = el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable) && el.dataset.wedge !== "allow";
    if (typing) return;

    const now = performance.now();
    const gap = now - lastTime;
    lastTime = now;
    if (gap > 300) { buf = ""; fastKeys = 0; }

    if (e.key === "Enter" || e.key === "Tab") {
      if (buf.length >= minLength && fastKeys >= buf.length - 2) {
        e.preventDefault();
        const code = buf;
        buf = ""; fastKeys = 0;
        onScan(code);
      }
      buf = "";
      return;
    }
    if (e.key.length === 1) {
      buf += e.key;
      if (gap <= maxGapMs) fastKeys++;
    }
  };
  window.addEventListener("keydown", handler, true);
  return () => window.removeEventListener("keydown", handler, true);
}
