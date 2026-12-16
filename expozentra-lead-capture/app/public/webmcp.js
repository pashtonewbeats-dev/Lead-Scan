/* WebMCP: read-only tools for in-browser AI agents. Public product information only:
   nothing here reads the signed-in user, leads or any stored data. */
(function () {
  var mc = document.modelContext || navigator.modelContext;
  if (!mc || typeof mc.registerTool !== "function") return;

  var TOOLS = [
    {
      name: "get_product_info",
      description: "What ExpoZentra Leads does, who it is for and what is needed to sign in.",
      text: "ExpoZentra Leads is a lead-capture application for event exhibitors and organizers. " +
        "It scans visitor badges (QR and barcode), reads business cards, supports manual entry and NFC contact cards, " +
        "works offline and synchronizes later. Works in desktop browsers, Android and iOS. " +
        "Sign-in needs an ExpoZentra portal account and an event or booth set up for lead capture."
    },
    {
      name: "get_support_contact",
      description: "How to contact ExpoZentra support and where to read the terms and privacy policy.",
      text: "Email: info@expozentra.com\nContact page: https://expozentra.com/contact\n" +
        "Terms of use: https://expozentra.com/terms\nPrivacy: https://expozentra.com/privacy"
    }
  ];

  TOOLS.forEach(function (t) {
    try {
      var done = mc.registerTool({
        name: t.name,
        description: t.description,
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        annotations: { readOnlyHint: true },
        execute: async function () { return { content: [{ type: "text", text: t.text }] }; }
      });
      if (done && done.catch) done.catch(function () {});
    } catch (e) { /* a browser with a different WebMCP draft: the app carries on */ }
  });
})();
