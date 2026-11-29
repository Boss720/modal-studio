import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const BACKEND = "http://127.0.0.1:8787";

export default defineConfig({
  plugins: [react()],
  build: { outDir: "../studio_backend/static", emptyOutDir: true },
  server: {
    proxy: {
      "/api": BACKEND,
      "/v1": BACKEND,
      "/outputs": BACKEND,
      "/ws": { target: BACKEND, ws: true },
    },
  },
});
