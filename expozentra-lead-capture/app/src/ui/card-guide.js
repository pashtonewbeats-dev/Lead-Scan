// Guided card capture: the camera stays open and the card is read again and again. Each detail is ticked off once it
// is read, the person is told how to hold the card, and a "Capture completed" pop-up shows what was read.
import { readCard } from "../capture/ocr.js";
import { esc, modal } from "./dom.js";

const ITEMS = [["full_name", "Name"], ["company_name", "Company"], ["job_title", "Role"], ["email", "Email"], ["phone", "Phone"]];
const MAIN = ["full_name", "company_name", "job_title"];
const EXTRA_READS = 3;   // many badges and cards have no email or phone: stop waiting for them after this many reads

/**
 * box: element under the camera for the checklist. cam: from startWebcamCard().
 * onDone(blob, fields) is called once, after the person accepts. Returns { finish(), stop() }.
 */
export function guideCard(box, cam, { countryCode = "", onDone }) {
  const seen = {};       // field -> Map(lower-case value -> { value, confidence, n })
  let stopped = false, best = null, bestCount = -1, mainSince = 0, reads = 0;

  // the value read most often wins; one read is enough only when the reader is sure of it
  const top = (k) => [...(seen[k]?.values() ?? [])].sort((a, b) => b.n - a.n || b.value.length - a.value.length)[0];
  const got = (k) => { const v = top(k); return v && (v.n > 1 || v.confidence === "high") ? v : null; };
  const fields = () => Object.fromEntries(Object.keys(seen).map((k) => [k, top(k)]));

  function draw(hint) {
    box.innerHTML = `<p class="small" role="status"><strong>${esc(hint)}</strong></p>
      <ul class="card-checks">${ITEMS.map(([k, label]) => {
        const v = got(k);
        return `<li class="${v ? "ok" : ""}">${v ? "✓" : "…"} ${label}${v ? `: <strong>${esc(v.value)}</strong>` : ""}</li>`;
      }).join("")}</ul>`;
  }

  function complete() {
    if (stopped) return;
    stopped = true;
    let accepted = false;
    const found = fields();
    const all = MAIN.every((k) => found[k]);
    const m = modal(`<h2>${all ? "Capture completed" : "Check the capture"}</h2>
      <ul class="card-checks">${ITEMS.map(([k, label]) => `<li class="${found[k] ? "ok" : ""}">${label}: <strong>${esc(found[k]?.value ?? "not found")}</strong></li>`).join("")}</ul>
      <div class="row between wrap gap"><button class="btn" id="card-again">Scan again</button>
      <button class="btn primary" id="card-ok">Continue</button></div>`, { onClose: () => { if (!accepted) restart(); } });
    m.el.querySelector("#card-again").onclick = () => m.close();
    m.el.querySelector("#card-ok").onclick = () => { accepted = true; m.close(); onDone(best, found); };
  }

  function restart() {
    for (const k of Object.keys(seen)) delete seen[k];
    best = null; bestCount = -1; mainSince = 0; reads = 0; stopped = false;
    if (box.isConnected) run();
  }

  async function run() {
    draw("Hold the card inside the dotted box…");
    while (!stopped && box.isConnected) {
      let r, blob;
      try {
        blob = await cam.capture();
        r = await readCard(blob, countryCode);
      } catch (e) {
        if (!stopped) draw(`${e.message} Use "Upload photo" instead.`);
        return;
      }
      if (stopped || !box.isConnected) return;
      reads++;
      let count = 0;
      for (const [k, v] of Object.entries(r.fields)) {
        if (!v.value) continue;
        count++;
        const map = (seen[k] ??= new Map()), key = v.value.toLowerCase();
        const old = map.get(key);
        map.set(key, { value: v.value, confidence: v.confidence, n: (old?.n ?? 0) + 1 });
      }
      if (count > bestCount) { best = blob; bestCount = count; }
      const main = MAIN.every(got);
      if (main && !mainSince) mainSince = reads;
      if (main && ((got("email") && got("phone")) || reads - mainSince >= EXTRA_READS)) return complete();
      draw(r.hint);
      await new Promise((done) => setTimeout(done, 250));
    }
  }

  run();
  return {
    /** "Capture" button: stop waiting and use what has been read. */
    async finish() {
      if (stopped) return;
      best ??= await cam.capture();
      complete();
    },
    stop() { stopped = true; },
  };
}
