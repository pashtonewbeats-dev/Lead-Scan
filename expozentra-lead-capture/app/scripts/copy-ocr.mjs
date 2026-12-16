// Puts the free text reader (Tesseract) next to the app, so it needs no key, no outside server and works offline.
import { cpSync, mkdirSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const path = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const out = path("public/tesseract");
mkdirSync(out, { recursive: true });

cpSync(path("node_modules/tesseract.js/dist/worker.min.js"), `${out}/worker.min.js`);
for (const f of readdirSync(path("node_modules/tesseract.js-core"))) {
  if (f.endsWith("-lstm.wasm.js")) cpSync(path(`node_modules/tesseract.js-core/${f}`), `${out}/${f}`);
}
cpSync(path("node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz"), `${out}/eng.traineddata.gz`);
