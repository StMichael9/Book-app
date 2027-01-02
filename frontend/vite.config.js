import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// A fresh id per build, so a cached book list from an older deploy is never shown.
const buildId = process.env.VITE_BUILD_ID || Date.now().toString(36);

// index.html wakes the service before the app's code arrives, so it needs the same address as src/api/client.js.
function apiAddress() {
  let address;
  return {
    name: "bookvane-api-address",
    configResolved(config) {
      address = config.env.VITE_API_BASE_URL || (config.command === "serve" ? "http://localhost:8000" : "https://api.bookvane.me");
    },
    transformIndexHtml: html => html.replace("%BOOKVANE_API%", address),
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), apiAddress()],
  worker: { format: "es" },
  define: { __BUILD_ID__: JSON.stringify(buildId) },
});
