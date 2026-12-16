// Photo, voice-note and signature questions of the lead form.
// The answer of such a question is the file's path in the private bucket "lead-files": {company_id}/{lead or submission}/answer_<field>.<ext>
// Capture: the file waits on the device (offline queue) and is uploaded with the lead. "Complete details": uploaded at once.
import { supabase } from "../lib/supabase.js";
import { compress } from "../capture/card.js";
import { html, raw, esc, toast } from "./dom.js";
import { t } from "../i18n.js";

const MEDIA = new Set(["photo", "voice", "signature"]);
export const isMedia = (f) => MEDIA.has(f?.type);

export function mediaFieldHtml(f, v, req, help, cond) {
  const has = !!v;
  return `<div class="qf media-q" data-field="${esc(f.id)}" data-media="${esc(f.type)}" ${cond}>
    <span>${esc(f.label)}${req}</span>${help}
    <input type="hidden" name="qa_${esc(f.id)}" value="${esc(v ?? "")}">
    <div class="media-prev" data-prev>${has ? `<span class="chip ok">${esc(t("media.saved"))}</span>` : ""}</div>
    <div class="row gap wrap">
      ${f.type === "photo" ? `<label class="btn small file-btn">${esc(t(has ? "media.photo_again" : "media.photo"))}<input type="file" accept="image/*" capture="environment" data-photo hidden></label>` : ""}
      ${f.type === "voice" ? `<button type="button" class="btn small" data-rec>${esc(t("media.record"))}</button><span class="muted small" data-rec-time></span>` : ""}
      ${f.type === "signature" ? `<button type="button" class="btn small" data-sign>${esc(t(has ? "media.sign_again" : "media.sign"))}</button>` : ""}
      ${has ? `<button type="button" class="btn small" data-clear>${esc(t("media.remove"))}</button>` : ""}
    </div></div>`;
}

/** Show the saved files of a lead's media answers (lead page). */
export async function showMediaAnswer(el, path, type) {
  const { data, error } = await supabase.storage.from("lead-files").createSignedUrl(path, 600);
  if (error) { el.textContent = t("media.no_access"); return; }
  el.innerHTML = type === "voice" ? `<audio controls preload="none" src="${esc(data.signedUrl)}"></audio>`
    : `<img class="media-img" src="${esc(data.signedUrl)}" alt="${esc(type)}">`;
}

/**
 * Wire the media questions inside `root`.
 * save(fieldId, blob, ext, contentType) -> Promise<path>   (stores the file and returns its path)
 */
export function bindMedia(root, save) {
  const setValue = (box, path, blob) => {
    const input = box.querySelector('input[type="hidden"]');
    input.value = path ?? "";
    const prev = box.querySelector("[data-prev]");
    prev.innerHTML = "";
    if (blob) {
      const url = URL.createObjectURL(blob);
      prev.innerHTML = box.dataset.media === "voice" ? `<audio controls src="${url}"></audio>` : `<img class="media-img" src="${url}" alt="">`;
    }
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const store = async (box, blob, ext, type) => {
    try { setValue(box, await save(box.dataset.field, blob, ext, type), blob); }
    catch (e) { toast(e.message || t("media.failed"), "error"); }
  };

  root.querySelectorAll("[data-media]").forEach((box) => {
    box.querySelector("[data-photo]")?.addEventListener("change", async (e) => {
      const f = e.target.files?.[0]; if (!f) return;
      const blob = await compress(f).catch(() => f);
      await store(box, blob, "jpg", "image/jpeg");
      e.target.value = "";
    });
    box.querySelector("[data-clear]")?.addEventListener("click", () => setValue(box, "", null));
    box.querySelector("[data-sign]")?.addEventListener("click", () => signaturePad(box, (blob) => store(box, blob, "png", "image/png")));
    const rec = box.querySelector("[data-rec]");
    if (rec) {
      let mr = null, chunks = [], started = 0, timer = null;
      const timeEl = box.querySelector("[data-rec-time]");
      rec.addEventListener("click", async () => {
        if (mr) { mr.stop(); return; }
        if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") { toast(t("media.no_mic"), "warn"); return; }
        let stream;
        try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { toast(t("media.mic_denied"), "warn"); return; }
        const mime = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm"].find((m) => MediaRecorder.isTypeSupported?.(m)) || "";
        mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined); chunks = [];
        mr.ondataavailable = (ev) => { if (ev.data.size) chunks.push(ev.data); };
        mr.onstop = async () => {
          clearInterval(timer); stream.getTracks().forEach((tr) => tr.stop());
          const type = mr.mimeType || "audio/webm"; mr = null;
          rec.textContent = t("media.record_again"); rec.classList.remove("danger"); timeEl.textContent = "";
          const blob = new Blob(chunks, { type });
          await store(box, blob, /mp4/.test(type) ? "m4a" : "webm", type.split(";")[0]);
        };
        mr.start(); started = Date.now();
        rec.textContent = t("media.stop"); rec.classList.add("danger");
        timer = setInterval(() => {
          const s = Math.round((Date.now() - started) / 1000);
          timeEl.textContent = `${s}s / 90s`;
          if (s >= 90) mr?.stop();
        }, 500);
      });
    }
  });
}

function signaturePad(box, done) {
  const wrap = document.createElement("div");
  wrap.className = "modal-backdrop sig-backdrop";
  wrap.innerHTML = html`<div class="modal sig-modal" role="dialog" aria-label="${t("media.sign")}">
    <h2>${t("media.sign")}</h2><canvas class="sig-canvas" width="600" height="260"></canvas>
    <div class="row gap end"><button type="button" class="btn" data-x>${t("common.cancel")}</button><button type="button" class="btn" data-c>${t("media.clear")}</button>
      <button type="button" class="btn primary" data-ok>${t("common.done")}</button></div></div>`;
  document.body.append(wrap);
  const c = wrap.querySelector("canvas"), ctx = c.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
  ctx.lineWidth = 3; ctx.lineCap = "round"; ctx.strokeStyle = "#14213D";
  let drawing = false, any = false;
  const pos = (e) => { const r = c.getBoundingClientRect(); return [(e.clientX - r.left) * c.width / r.width, (e.clientY - r.top) * c.height / r.height]; };
  c.addEventListener("pointerdown", (e) => { drawing = true; any = true; c.setPointerCapture(e.pointerId); ctx.beginPath(); ctx.moveTo(...pos(e)); });
  c.addEventListener("pointermove", (e) => { if (!drawing) return; ctx.lineTo(...pos(e)); ctx.stroke(); });
  c.addEventListener("pointerup", () => { drawing = false; });
  const close = () => wrap.remove();
  wrap.querySelector("[data-x]").onclick = close;
  wrap.querySelector("[data-c]").onclick = () => { ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height); any = false; };
  wrap.querySelector("[data-ok]").onclick = () => {
    if (!any) { toast(t("media.sign_first"), "warn"); return; }
    c.toBlob((b) => { close(); if (b) done(b); }, "image/png");
  };
}
