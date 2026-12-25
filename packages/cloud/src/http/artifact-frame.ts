import {
  MAX_ARTIFACT_BYTES,
  MAX_ARTIFACT_HEIGHT,
  type ArtifactKind,
} from "@tinybots/protocol";
import { randomBase64Url } from "../auth/crypto";
import { LOCKDOWN_CSP, LOCKDOWN_SCRIPT, stripBlockedTags } from "./artifact-lockdown";

/**
 * The sandboxed document for one artifact. It holds model-written code, so it
 * always runs in an opaque origin with no network. See docs/artifacts.md.
 */

/** Static asset copied from the mermaid package by packages/web/vite.config.ts. */
export const MERMAID_ASSET_PATH = "/vendor/mermaid.min.js";

const FRAME_PATH = /^\/api\/bots\/[^/]+\/artifacts\/[^/]+$/;

/** The only route whose successful response may be framed, and only by this app. */
export function isArtifactFramePath(pathname: string): boolean {
  return FRAME_PATH.test(pathname);
}

/**
 * HTML artifacts need inline scripts. Diagrams run only our own nonced
 * scripts, so script smuggled through Mermaid's SVG output does not run.
 */
export function buildArtifactCsp(kind: ArtifactKind, nonce: string): string {
  return [
    "sandbox allow-scripts",
    "default-src 'none'",
    `script-src ${kind === "html" ? "'unsafe-inline'" : `'nonce-${nonce}'`}`,
    "style-src 'unsafe-inline'",
    "img-src data: blob:",
    "font-src data:",
    "connect-src 'none'",
    "frame-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "frame-ancestors 'self'",
    // Not enforced by Chromium, which is why artifact-lockdown.ts exists.
    "webrtc 'block'",
    ...(kind === "html" ? LOCKDOWN_CSP : []),
  ].join("; ");
}

const PERMISSIONS_POLICY = [
  "accelerometer",
  "autoplay",
  "camera",
  "clipboard-read",
  "clipboard-write",
  "display-capture",
  "fullscreen",
  "geolocation",
  "gyroscope",
  "microphone",
  "midi",
  "payment",
  "publickey-credentials-create",
  "publickey-credentials-get",
  "screen-wake-lock",
  "serial",
  "usb",
  "web-share",
]
  .map((feature) => `${feature}=()`)
  .join(", ");

type Scheme = "light" | "dark";

const BASE_STYLE = `
*,*::before,*::after{box-sizing:border-box}
:root{color-scheme:light;background:#fff;color:#1d2228;font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
:root[data-scheme=dark]{color-scheme:dark;background:#131316;color:#f4f4f6}
body{margin:0;padding:16px;overflow-wrap:anywhere}
`;

/**
 * Runs before any artifact code. It reports in at once (so the viewer can tell
 * a loaded frame from an error page), then relays height and theme.
 */
const BRIDGE_SCRIPT = `(() => {
  const host = window.parent;
  const post = host.postMessage.bind(host);
  const send = (message) => post(message, "*");
  const root = document.documentElement;
  const setScheme = (scheme) => {
    root.dataset.scheme = scheme;
    window.dispatchEvent(new CustomEvent("tinybots:theme", { detail: { scheme } }));
  };
  window.addEventListener("message", (event) => {
    if (event.source !== host) return;
    const data = event.data;
    if (data && data.type === "theme" && (data.scheme === "light" || data.scheme === "dark")) setScheme(data.scheme);
  });
  let sent = 0, step = 0, repeats = 0, timer = 0;
  const report = () => {
    timer = 0;
    const body = document.body;
    if (!body) return;
    const style = getComputedStyle(body);
    const margins = parseFloat(style.marginTop) + parseFloat(style.marginBottom);
    const height = Math.min(${MAX_ARTIFACT_HEIGHT}, Math.ceil(Math.max(body.scrollHeight, body.getBoundingClientRect().height) + (margins || 0)));
    if (height === sent) return;
    // A page sized in vh grows by the same step each time its frame grows.
    repeats = height - sent === step ? repeats + 1 : 0;
    step = height - sent;
    if (step > 0 && repeats >= 3) return;
    sent = height;
    send({ type: "resize", height });
  };
  const schedule = () => { if (!timer) timer = setTimeout(report, 50); };
  document.addEventListener("DOMContentLoaded", () => {
    new ResizeObserver(schedule).observe(document.body);
    schedule();
  });
  window.addEventListener("load", schedule);
  Object.defineProperty(window, "tinybots", {
    value: Object.freeze({
      suggestMessage: (text) => send({ type: "suggestMessage", text: String(text) }),
    }),
  });
  send({ type: "ready" });
})();`;

const MERMAID_STYLE = `
body{padding:14px}
#stage{overflow-x:auto}
#stage svg{display:block;margin:0 auto;height:auto}
#error[hidden]{display:none}
#error p{margin:0 0 8px;font-weight:700}
#error pre{margin:0;white-space:pre-wrap;font:12px/1.5 ui-monospace,Menlo,monospace}
`;

const MERMAID_SCRIPT = `(() => {
  const source = JSON.parse(document.getElementById("source").textContent);
  const stage = document.getElementById("stage");
  const error = document.getElementById("error");
  let turn = 0;
  const draw = async () => {
    const mine = ++turn;
    try {
      const dark = document.documentElement.dataset.scheme === "dark";
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        suppressErrorRendering: true,
        maxTextSize: ${MAX_ARTIFACT_BYTES},
        theme: dark ? "dark" : "default",
      });
      const { svg } = await mermaid.render("diagram-" + mine, source);
      if (mine !== turn) return;
      stage.innerHTML = svg;
      const drawing = stage.querySelector("svg");
      const width = drawing && drawing.viewBox.baseVal ? drawing.viewBox.baseVal.width : 0;
      // Shrink to fit a phone, but scroll sideways before text gets unreadable.
      if (width) {
        drawing.style.maxWidth = Math.ceil(width) + "px";
        drawing.style.width = "100%";
        drawing.style.minWidth = Math.ceil(width * 0.65) + "px";
      }
      stage.hidden = false;
      error.hidden = true;
    } catch {
      if (mine !== turn) return;
      stage.hidden = true;
      error.querySelector("pre").textContent = source;
      error.hidden = false;
    }
  };
  window.addEventListener("tinybots:theme", draw);
  draw();
})();`;

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
}

function frameHtml(
  artifact: { kind: ArtifactKind; title: string; content: string },
  scheme: Scheme,
  nonce: string,
): string {
  const head = `<!doctype html>
<html lang="en" data-scheme="${scheme}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(artifact.title)}</title>
<style>${BASE_STYLE}${artifact.kind === "mermaid" ? MERMAID_STYLE : ""}</style>
<script nonce="${nonce}">${artifact.kind === "html" ? LOCKDOWN_SCRIPT : ""}${BRIDGE_SCRIPT}</script>
</head>
<body>
`;
  // The page is the artifact's own to break, so the rest of its markup is unchanged.
  if (artifact.kind === "html") {
    return `${head}${stripBlockedTags(artifact.content)}\n</body>\n</html>\n`;
  }
  const source = JSON.stringify(artifact.content).replace(/</g, "\\u003c");
  return `${head}<div id="stage"></div>
<div id="error" hidden><p>Couldn't draw this diagram.</p><pre></pre></div>
<script type="application/json" id="source" nonce="${nonce}">${source}</script>
<script nonce="${nonce}" src="${MERMAID_ASSET_PATH}"></script>
<script nonce="${nonce}">${MERMAID_SCRIPT}</script>
</body>
</html>
`;
}

export function artifactFrameResponse(
  artifact: { kind: ArtifactKind; title: string; content: string },
  scheme: Scheme,
): Response {
  const nonce = randomBase64Url(16);
  return new Response(frameHtml(artifact, scheme, nonce), {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": buildArtifactCsp(artifact.kind, nonce),
      "permissions-policy": PERMISSIONS_POLICY,
      "cache-control": "private, no-store",
      "cross-origin-resource-policy": "same-origin",
      "x-content-type-options": "nosniff",
      "x-dns-prefetch-control": "off",
    },
  });
}
