import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { applyAppearance } from "./lib/appearance";
import "./index.css";

// The external head script (/theme-init.js) already applied the saved choice;
// keep this fallback so the module also works when that script is unavailable.
applyAppearance();

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Root element '#root' not found");
}

createRoot(rootEl).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
