import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

export default defineConfig({
  plugins: [react()],
  root: path.resolve(__dirname, "client"),
  publicDir: path.resolve(__dirname, "public"),
  build: {
    outDir: path.resolve(__dirname, "dist/client"),
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    proxy: {
      "/api": "http://127.0.0.1:3780",
      "/admin": {
        target: "http://127.0.0.1:3780",
        bypass(req) {
          // Let Vite serve the SPA for /admin HTML; API under /api/admin
          if (req.url?.startsWith("/api")) return undefined;
          return req.url;
        },
      },
    },
  },
});
