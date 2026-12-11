import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// @ts-expect-error process is a nodejs global
const { TAURI_DEV_HOST: host, BUILD_KB3D_PREVIEW, BUILD_ANNUAL_PREVIEW } = process.env;

// https://vite.dev/config/
export default defineConfig(({ command }) => ({
  plugins: [react()],
  build: {
    rollupOptions: {
      input: {
        main: "index.html",
        ...(command === "serve" || BUILD_KB3D_PREVIEW === "1"
          ? { preview: "kb3d-preview.html" }
          : {}),
        ...(command === "serve" || BUILD_ANNUAL_PREVIEW === "1"
          ? { annualPreview: "annual-preview.html" }
          : {}),
      },
    },
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
