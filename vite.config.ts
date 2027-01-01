import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  root: ".",
  // Mirror the tsconfig paths entry so `@/foo` resolves identically in Vite,
  // bun:test, and the TypeScript compiler. Without this alias Vite throws
  // `[plugin:vite:import-analysis]` on any `@/...` import at runtime even
  // though unit tests pass (bun:test honors tsconfig paths on its own).
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  build: {
    outDir: "dist",
    rollupOptions: {
      output: {
        // Split heavy vendor groups into their own chunks so the initial
        // payload for /notes, /journal, /tasks etc. doesn't include code
        // users only need when they actually open an editor.
        manualChunks: {
          // CodeMirror — only loaded when the Editor view mounts
          codemirror: [
            "@codemirror/state",
            "@codemirror/view",
            "@codemirror/commands",
            "@codemirror/lang-markdown",
          ],
          // React + router core — stable, cache-friendly vendor group
          react: ["react", "react-dom", "react-router"],
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": "http://localhost:3777",
      "/ws": { target: "ws://localhost:3777", ws: true },
    },
  },
});
