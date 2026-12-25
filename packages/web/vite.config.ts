import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { mermaidAsset } from "./vite-mermaid";

export default defineConfig({
  plugins: [react(), tailwindcss(), mermaidAsset()],
  resolve: {
    alias: {
      "@": resolve(import.meta.dirname, "src"),
    },
  },
});
