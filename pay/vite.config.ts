import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  root: "web",
  publicDir: "../public",
  plugins: [react()],
  server: {
    port: 5173,
    // Keep the browser's Host header: the API refuses writes whose Origin does not match it.
    proxy: Object.fromEntries(["/api", "/healthz"].map((path) => [path, { target: "http://127.0.0.1:4003", changeOrigin: false }])),
  },
  build: { outDir: "../dist/web", emptyOutDir: true, chunkSizeWarningLimit: 2000 },
});
