/* Runs before the app mounts. Two jobs:
   1) Apply the event branding cached on the last visit (tab favicon + splash
      logo), falling back to the ExpoZentra defaults on the first visit.
   2) Own the loading overlay (#boot): expose a hide function the app calls when
      the first screen is ready, and hide it after 2.5s no matter what. */
(function () {
  try {
    var b = JSON.parse(localStorage.getItem("ez_branding") || "null");
    if (b) {
      if (b.favicon) {
        var link = document.querySelector('link[rel="icon"]');
        if (link) link.href = b.favicon;
      }
      if (b.logo) {
        document.documentElement.style.setProperty(
          "--boot-logo", 'url("' + String(b.logo).replace(/["\\]/g, "") + '")'
        );
      }
    }
  } catch (e) { /* ignore: fall back to defaults */ }

  var hidden = false;
  function hideBoot() {
    if (hidden) return;
    hidden = true;
    var el = document.getElementById("boot");
    if (!el) return;
    el.classList.add("hide");                 // fade out (200ms, see CSS)
    setTimeout(function () {
      if (el && el.parentNode) el.parentNode.removeChild(el);
    }, 250);
  }
  window.__ezHideBoot = hideBoot;
  // Never block longer than needed: hard cap at 2.5s even if the app never signals ready.
  setTimeout(hideBoot, 2500);
})();
