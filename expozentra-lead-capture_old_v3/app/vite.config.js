import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

const shared = fileURLToPath(new URL("../supabase/functions/_shared", import.meta.url));

export default defineConfig({
  // relative paths so the same build works on Hostinger (any folder) and inside the Capacitor app
  base: "./",
  resolve: { alias: { "@shared": shared } },
  server: { port: 5173, fs: { allow: [".", shared] } },
  build: { outDir: "dist", target: "es2020", sourcemap: false },
});
