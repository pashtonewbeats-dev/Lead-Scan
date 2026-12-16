// Business card reading on the device with Tesseract.js (free, no key). English / Latin letters only.
import { createWorker } from "tesseract.js";
import { parseBusinessCard } from "@shared/lead-core.js";

let workerPromise = null;

function getWorker() {
  const base = new URL("tesseract/", document.baseURI).href;
  workerPromise ??= createWorker("eng", 1, {
    workerPath: `${base}worker.min.js`,
    corePath: base,
    langPath: base,
    workerBlobURL: false,
  }).catch((e) => { workerPromise = null; throw e; });
  return workerPromise;
}

/** Enlarged grey copy: small print on a webcam photo is mostly lost at its own size. */
async function sharpen(blob) {
  const bmp = await createImageBitmap(blob);
  const scale = Math.max(1, 2000 / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  const g = c.getContext("2d");
  g.imageSmoothingQuality = "high";
  g.filter = "grayscale(1) contrast(1.3)";
  g.drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((r) => c.toBlob(r, "image/png"));
}

// "Fatima" / "Noor" on two lines is one name (the parser looks for at least two words on a line)
const joinStackedName = (text) => text.replace(/^(\p{Lu}[\p{L}'-]+)[ \t]*\n\s*(\p{Lu}[\p{L}'-]+)[ \t]*$/mu, "$1 $2");

/** How to hold the card, judged from where the readable lines are. */
function holdingHint(lines, width) {
  if (!lines.length) return "Cannot read it yet: hold steady, avoid glare, and move a little closer or farther.";
  if (lines.some((l) => l.bbox.x0 < width * 0.01 || l.bbox.x1 > width * 0.99)) return "Move farther: part of the card is cut off.";
  if (Math.max(...lines.map((l) => l.bbox.y1 - l.bbox.y0)) < width * 0.035) return "Move closer: the text is too small.";
  return "Good distance. Hold still…";
}

/** Card photo -> { text, fields, hint }, fields carrying confidence "high" | "review" | "missing". */
export async function readCard(blob, countryCode = "") {
  let text, hint;
  try {
    const worker = await getWorker();
    const image = await sharpen(blob);
    const { data } = await worker.recognize(image, {}, { text: true, blocks: true });
    // lines the reader is unsure of are mostly junk from the background, glare or a QR code
    const lines = (data.blocks ?? []).flatMap((b) => b.paragraphs).flatMap((p) => p.lines)
      .filter((l) => l.confidence >= 55 && /\p{L}{2}|\d{3}/u.test(l.text));
    text = joinStackedName(lines.map((l) => l.text.trim()).join("\n"));
    const { width } = await createImageBitmap(image);
    hint = holdingHint(lines, width);
  } catch (e) {
    console.error("card reading failed", e);
    throw new Error("Could not read the card.");
  }
  return { text, hint, fields: parseBusinessCard(text, String(countryCode).replace(/\D/g, "")) };
}
