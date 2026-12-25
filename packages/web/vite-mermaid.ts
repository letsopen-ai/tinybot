import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Plugin } from "vite";

const ASSET = "vendor/mermaid.min.js";
const SOURCE = resolve(import.meta.dirname, "node_modules/mermaid/dist/mermaid.min.js");

/**
 * Publishes Mermaid's own browser bundle as a separate static file. Only the
 * sandboxed diagram frame loads it; it is in neither the app nor the Worker.
 */
export function mermaidAsset(): Plugin {
  return {
    name: "tinybots-mermaid-asset",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: ASSET, source: readFileSync(SOURCE) });
    },
    configureServer(server) {
      server.middlewares.use(`/${ASSET}`, (_request, response) => {
        response.setHeader("content-type", "text/javascript");
        response.end(readFileSync(SOURCE));
      });
    },
  };
}
