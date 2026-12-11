// Shared loading/reveal animation utility. Pure DOM; no libraries.
// Screens render skeletons while loading, then call animateIn(scope) once the
// real content is in the DOM. Everything degrades to "show instantly" under
// prefers-reduced-motion, and only transform/opacity are animated.

const reduceMotion = () =>
  window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const twoFrames = (fn) => requestAnimationFrame(() => requestAnimationFrame(fn));

/** Fade + slide each [data-reveal] element in, staggered in reading order. */
export function reveal(scope, { stagger = 40 } = {}) {
  const els = [...scope.querySelectorAll("[data-reveal]")];
  if (!els.length) return;
  if (reduceMotion()) { els.forEach((el) => el.classList.add("reveal", "in")); return; }
  els.forEach((el, i) => { el.classList.add("reveal"); el.style.transitionDelay = `${Math.min(i, 12) * stagger}ms`; });
  twoFrames(() => els.forEach((el) => el.classList.add("in")));
}

/** Count [data-count] numbers up from 0 to their value. Keeps any suffix markup intact. */
export function countUp(scope, { duration = 600 } = {}) {
  const fmt = (n) => n.toLocaleString();
  for (const el of scope.querySelectorAll("[data-count]")) {
    const target = Number(el.dataset.count);
    if (!Number.isFinite(target)) continue;
    if (reduceMotion() || target === 0) { el.textContent = fmt(target); continue; }
    const start = performance.now();
    const tick = (now) => {
      const p = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - p, 3); // ease-out cubic
      el.textContent = fmt(Math.round(target * eased));
      if (p < 1) requestAnimationFrame(tick); else el.textContent = fmt(target);
    };
    requestAnimationFrame(tick);
  }
}

/** Grow [data-grow] bars up from the baseline (scaleY 0 -> 1). */
export function growBars(scope) {
  const els = [...scope.querySelectorAll("[data-grow]")];
  if (!els.length) return;
  if (reduceMotion()) { els.forEach((el) => el.classList.add("grow", "in")); return; }
  els.forEach((el) => el.classList.add("grow"));
  twoFrames(() => els.forEach((el) => el.classList.add("in")));
}

/** Run the full in-animation for a freshly rendered screen, and clear aria-busy. */
export function animateIn(scope) {
  if (!scope) return;
  reveal(scope);
  countUp(scope);
  growBars(scope);
  scope.querySelectorAll('[aria-busy="true"]').forEach((el) => el.setAttribute("aria-busy", "false"));
}
