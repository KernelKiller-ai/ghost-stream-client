import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const __dirname = dirname(fileURLToPath(import.meta.url));
const signalingPort = Number.parseInt(process.env.SIGNALING_PORT || "8787", 10);

export default defineConfig({
  base: "./",
  build: {
    rollupOptions: {
      input: {
        main: resolve(__dirname, "index.html"),
        privacy: resolve(__dirname, "privacy.html"),
        terms: resolve(__dirname, "terms.html"),
        about: resolve(__dirname, "about.html"),
        contact: resolve(__dirname, "contact.html"),
      },
    },
  },
  server: {
    port: 5173,
    host: "localhost",
    strictPort: true,
    // WebSocket relay (dev) proxied so wss/ws paths work without CORS pain.
    proxy: {
      "/ws": {
        target: `ws://localhost:${signalingPort}`,
        ws: true,
      },
    },
  },
});
