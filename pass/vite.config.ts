import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 4102,
    proxy: { "/api": "http://127.0.0.1:4002", "/oidc": "http://127.0.0.1:4002" },
  },
  build: { outDir: "dist" },
});
