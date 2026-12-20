import { createApp } from "./app.js";

const app = createApp();
app.start();

// Tell the Rust side that the page really loaded. This is a no-op in a normal
// launch and the signal CI waits for in `--window-check-out` mode.
const core = window.__TAURI__ && window.__TAURI__.core;
if (core && typeof core.invoke === "function") {
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      core.invoke("page_ready").catch(() => {});
    });
  });
}

// The window lives until the webview closes it; the tray hides it instead.
window.addEventListener("pagehide", () => app.stop());
