/* Runs before the app mounts. Reads the event's branding cached on the last
   visit and applies it instantly: the tab favicon and the loading-splash logo.
   Falls back to the ExpoZentra defaults when nothing is cached (first visit). */
(function () {
  try {
    var b = JSON.parse(localStorage.getItem("ez_branding") || "null");
    if (!b) return;
    if (b.favicon) {
      var link = document.querySelector('link[rel="icon"]');
      if (link) link.href = b.favicon;
    }
    if (b.logo) {
      document.documentElement.style.setProperty(
        "--boot-logo", 'url("' + String(b.logo).replace(/["\\]/g, "") + '")'
      );
    }
  } catch (e) { /* ignore: fall back to defaults */ }
})();
