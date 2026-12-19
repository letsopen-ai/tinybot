import { createApp } from "./app.js";

const app = createApp();
app.start();

// The window lives until the webview closes it; the tray hides it instead.
window.addEventListener("pagehide", () => app.stop());
