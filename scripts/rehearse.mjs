#!/usr/bin/env node
// One-command local rehearsal of the tinybots cloud Worker + web app + real
// headless Rust desktop node, with a fake scripted OpenAI-compatible model
// server and a fake local MCP server. Everything is localhost-only and
// temporary; nothing is deployed and no real credentials or OS permissions are
// used.
//
// Usage:
//   pnpm run build:web
//   cargo build -p tinybots-node --example headless
//   node scripts/rehearse.mjs [--skip-build] [--screenshots <dir>]

import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { launchChrome, sleep } from "./rehearsal/cdp.mjs";
import { startFakeModelServer } from "./rehearsal/fake-model-server.mjs";
import { startFakeMcpServer } from "./rehearsal/fake-mcp-server.mjs";
import {
  createFakeOAuthState,
  startFakeOAuthServer,
} from "./rehearsal/fake-oauth-server.mjs";
import { startHeadlessNode } from "./rehearsal/node-harness.mjs";
import { readZip } from "./rehearsal/zip.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLOUD_DIR = path.join(ROOT, "packages", "cloud");
const ARGS = process.argv.slice(2);
const SKIP_BUILD = ARGS.includes("--skip-build");
const SCREENSHOTS_DIR = (() => {
  const index = ARGS.indexOf("--screenshots");
  if (index === -1) return null;
  const value = ARGS[index + 1];
  if (!value) throw new Error("--screenshots needs a directory");
  return path.resolve(process.cwd(), value);
})();
const LIVE_CONNECTORS = ARGS.includes("--live-connectors");
const LIVE_SCREENSHOTS_DIR = (() => {
  const index = ARGS.indexOf("--live-screenshots");
  if (index === -1) return null;
  const value = ARGS[index + 1];
  if (!value) throw new Error("--live-screenshots needs a directory");
  return path.resolve(process.cwd(), value);
})();
if (LIVE_SCREENSHOTS_DIR && !LIVE_CONNECTORS) {
  throw new Error("--live-screenshots is only used with --live-connectors");
}

// Public, no-sign-in remote MCP servers used by the opt-in live check. CI never
// runs this; the committed tests use local fake servers instead.
const LIVE_MCP_SERVERS = [
  {
    name: "DeepWiki",
    url: "https://mcp.deepwiki.com/mcp",
    tool: "read_wiki_structure",
  },
  {
    name: "Cloudflare docs",
    url: "https://docs.mcp.cloudflare.com/mcp",
    tool: "search_cloudflare_documentation",
  },
];

const LOCAL_HOST = "127.0.0.1";
const BOOTSTRAP_CODE = "rehearsal-setup-code";
const RESET_CODE = "rehearsal-reset-code";
const MODEL_PUBLIC_ORIGIN = "https://rehearsal-model.tinybots.test";
const MODEL_BASE_URL = `${MODEL_PUBLIC_ORIGIN}/v1`;
const MCP_PUBLIC_ORIGIN = "https://rehearsal-mcp.tinybots.test";
const MCP_PUBLIC_URL = `${MCP_PUBLIC_ORIGIN}/mcp`;
const AUTH_PUBLIC_HOST = "rehearsal-auth.tinybots.test";
let AUTH_PUBLIC_ORIGIN = "";
let UNSUPPORTED_AUTH_ORIGIN = "";
const MEMORY_TEXT = "Rehearsal fact: the bot should use metric units.";
const SHARED_MEMORY_TEXT = "Rehearsal shared convention: dates use ISO format.";
const SOUL_TEXT =
  "You are Sunny, a calm travel planner. Keep answers brief and never invent a booking.";
const PERSONALITY_TEXT = "Calm and organised";
const BOT_NAME = "Sunny";
const LONG_SESSION_TITLE =
  "Rehearsal morning checks for the long weekend trip and the weather in Tokyo";
const MACHINE_NAME = "rehearsal-mac";
const DEV_VARS_MODE = "rehearsal";
const DEV_VARS_FILE_NAME = `.dev.vars.${DEV_VARS_MODE}`;
const DEV_ENTRY_FILE_NAME = "rehearsal-dev-entry.ts";

let interruptedBySignal = null;

function log(message) {
  console.log(`[rehearsal] ${message}`);
}

function assert(condition, message) {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
}

function sha256Hex(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

function base64Url(buffer) {
  return Buffer.from(buffer)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

// A throwaway P-256 subscription for the screenshots. Nothing is sent to a
// real push service; the Settings screen only needs a stored subscription.
async function fakePushSubscription() {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  );
  const publicKey = Buffer.from(await crypto.subtle.exportKey("raw", pair.publicKey));
  const auth = crypto.randomBytes(16);
  return {
    endpoint: "https://push.example.test/rehearsal-device",
    expirationTime: null,
    keys: { p256dh: base64Url(publicKey), auth: base64Url(auth) },
  };
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, LOCAL_HOST, () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function runCommand(command, args, { cwd = ROOT, env = process.env, timeout = 300000 } = {}) {
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: "utf8",
    timeout,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.error) throw new Error(`Could not run ${command}: ${result.error.message}`);
  if (result.status !== 0) {
    const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`.trim();
    throw new Error(
      `${command} ${args.join(" ")} failed with exit code ${result.status}\n${output.slice(-4000)}`,
    );
  }
  return result.stdout ?? "";
}

function writeExecutable(file, body) {
  fs.writeFileSync(file, body, { mode: 0o755 });
  fs.chmodSync(file, 0o755);
}

function writeExclusive(file, content, mode = 0o644) {
  try {
    fs.writeFileSync(file, content, { flag: "wx", mode });
  } catch (error) {
    if (error && typeof error === "object" && error.code === "EEXIST") {
      throw new Error(
        `Rehearsal will not overwrite existing ${path.relative(ROOT, file)}. ` +
          `Remove it and run again; the rehearsal only owns its own ignored files.`,
      );
    }
    throw error;
  }
}

function makeDevEntry({ modelPort, mcpPort, authPort }) {
  return `// Generated by scripts/rehearse.mjs. Temporary local development entry.
// Production keeps src/index.ts and its public-address checks untouched.
import worker, { BotDO, HubDO } from "./src/index";
import { setModelFetchForTests } from "./src/models/connections";
import { setConnectorFetchForTests } from "./src/connectors/client";

const redirects: Record<string, string> = {
  ${JSON.stringify(MODEL_PUBLIC_ORIGIN)}: ${JSON.stringify(`http://${LOCAL_HOST}:${modelPort}`)},
  ${JSON.stringify(MCP_PUBLIC_ORIGIN)}: ${JSON.stringify(`http://${LOCAL_HOST}:${mcpPort}`)},
  ${JSON.stringify(AUTH_PUBLIC_ORIGIN)}: ${JSON.stringify(`http://${LOCAL_HOST}:${authPort}`)},
};

function redirectingFetch(realFetch: typeof fetch): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : undefined;
    const rawUrl = request ? request.url : input instanceof URL ? input.toString() : String(input);
    const url = new URL(rawUrl);
    const replacement = redirects[url.origin];
    if (replacement) {
      const next = new URL(url.pathname + url.search, replacement);
      const headers = new Headers(init?.headers ?? (request ? request.headers : undefined));
      const method = init?.method ?? request?.method ?? "GET";
      const body =
        init?.body ??
        (request && method !== "GET" && method !== "HEAD"
          ? await request.clone().text()
          : undefined);
      return realFetch(
        new Request(next.toString(), {
          method,
          headers,
          body: body as BodyInit | undefined,
          signal: init?.signal ?? request?.signal,
          redirect: init?.redirect ?? request?.redirect,
        }),
      );
    }
    return request ? realFetch(request, init) : realFetch(input as RequestInfo, init);
  }) as typeof fetch;
}

const hookedFetch = redirectingFetch(fetch);
setModelFetchForTests(hookedFetch);
setConnectorFetchForTests(hookedFetch);

export { BotDO, HubDO };
export default worker;
`;
}

async function main() {
  const startedAt = Date.now();
  let tempRoot = null;
  let configDir = null;
  let homeDir = null;
  let binDir = null;
  let projectDir = null;
  let outsideDir = null;
  let chromeDir = null;
  let downloadsDir = null;
  let stateDir = null;
  const cloudflareGeneratedDir = path.join(CLOUD_DIR, ".cloudflare");
  let hadCloudflareGeneratedDir = false;
  const devVarsPath = path.join(CLOUD_DIR, DEV_VARS_FILE_NAME);
  const devEntryPath = path.join(CLOUD_DIR, DEV_ENTRY_FILE_NAME);
  let createdDevVars = false;
  let createdDevEntry = false;
  let cfDev = null;
  let cfLog = "";
  let logFd = null;
  let chrome = null;
  let chromeChild = null;
  let node = null;
  let modelServer = null;
  let mcpServer = null;
  let oauthServer = null;
  const oauthState = createFakeOAuthState();
  let page = null;
  let cookie = "";
  let webUrl = "";
  let nodeBinary = "";
  const results = [];
  let cleanupPromise = null;

  async function cleanup() {
    if (cleanupPromise) return cleanupPromise;
    cleanupPromise = (async () => {
      try {
        if (node) {
          try {
            await Promise.race([node.quit(), sleep(2000)]);
          } catch {
            // Best effort.
          }
          try {
            await node.kill("SIGKILL");
          } catch {
            // Best effort.
          }
          node = null;
        }
      } catch {
        // Best effort.
      }
      try {
        if (chrome) await Promise.race([chrome.close(), sleep(2500)]);
      } catch {
        // Best effort.
      }
      if (chromeChild && chromeChild.exitCode === null) {
        try {
          if (process.platform !== "win32") process.kill(-chromeChild.pid, "SIGKILL");
          else chromeChild.kill("SIGKILL");
        } catch {
          // Already gone.
        }
      }
      for (const server of [modelServer, mcpServer, oauthServer]) {
        try {
          if (server) await Promise.race([server.close(), sleep(1000)]);
        } catch {
          // Best effort.
        }
      }
      if (cfDev) {
        if (process.platform !== "win32") {
          try {
            process.kill(-cfDev.pid, "SIGTERM");
          } catch {
            // Already gone.
          }
        } else {
          try {
            cfDev.kill("SIGTERM");
          } catch {
            // Already gone.
          }
        }
        const deadline = Date.now() + 1200;
        while (cfDev.exitCode === null && Date.now() < deadline) await sleep(50);
        if (process.platform !== "win32") {
          try {
            process.kill(-cfDev.pid, "SIGKILL");
          } catch {
            // Already gone.
          }
        } else if (cfDev.exitCode === null) {
          try {
            cfDev.kill("SIGKILL");
          } catch {
            // Already gone.
          }
        }
      }
      if (logFd !== null) {
        try {
          fs.closeSync(logFd);
        } catch {
          // Ignore.
        }
        logFd = null;
      }
      if (createdDevVars) {
        try {
          fs.rmSync(devVarsPath, { force: true });
        } catch {
          // Best effort.
        }
        createdDevVars = false;
      }
      if (createdDevEntry) {
        try {
          fs.rmSync(devEntryPath, { force: true });
        } catch {
          // Best effort.
        }
        createdDevEntry = false;
      }
      try {
        if (!hadCloudflareGeneratedDir) {
          fs.rmSync(cloudflareGeneratedDir, { recursive: true, force: true });
        }
      } catch {
        // Best effort.
      }
      try {
        if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
      } catch {
        // Best effort.
      }
    })();
    return cleanupPromise;
  }

  async function startCloudDev() {
    const webPort = await freePort();
    // Use the localhost name so WebAuthn gets a valid RP ID; 127.0.0.1 is not
    // a valid relying party ID for passkeys. The server still listens on loopback.
    webUrl = `http://localhost:${webPort}`;
    const cfBin = path.join(
      ROOT,
      "node_modules",
      ".bin",
      process.platform === "win32" ? "cf.cmd" : "cf",
    );
    if (!fs.existsSync(cfBin)) throw new Error("cf CLI is missing; run pnpm install first.");
    const cfLogPath = path.join(tempRoot, "cf-dev.log");
    if (logFd === null) logFd = fs.openSync(cfLogPath, "a");
    const child = spawn(
      cfBin,
      [
        "dev",
        "--mode",
        DEV_VARS_MODE,
        "--",
        "--host",
        LOCAL_HOST,
        "--port",
        String(webPort),
        "--strictPort",
        "--mode",
        DEV_VARS_MODE,
      ],
      {
        cwd: CLOUD_DIR,
        env: {
          ...process.env,
          TINYBOTS_ENTRY: DEV_ENTRY_FILE_NAME,
          TINYBOTS_PERSIST_STATE: stateDir,
        },
        stdio: ["ignore", logFd, logFd],
        detached: process.platform !== "win32",
      },
    );
    cfDev = child;
    let cfExited = false;
    child.on("exit", () => {
      cfExited = true;
    });
    log(`starting Cloudflare Vite dev server on ${webUrl}`);
    const healthDeadline = Date.now() + 60000;
    let healthy = false;
    while (Date.now() < healthDeadline) {
      if (cfExited) break;
      try {
        const response = await fetch(`${webUrl}/healthz`, {
          signal: AbortSignal.timeout(2000),
        });
        if (response.ok) {
          healthy = true;
          break;
        }
      } catch {
        // Still starting.
      }
      await sleep(150);
    }
    if (!healthy) {
      cfLog = fs.existsSync(cfLogPath) ? fs.readFileSync(cfLogPath, "utf8") : "";
      throw new Error(`cf dev did not become healthy.\n${cfLog.slice(-3000)}`);
    }
  }

  async function stopCloudDev() {
    const child = cfDev;
    if (!child) return;
    cfDev = null;
    if (process.platform !== "win32") {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        // Already gone.
      }
    } else {
      try {
        child.kill("SIGTERM");
      } catch {
        // Already gone.
      }
    }
    const deadline = Date.now() + 1500;
    while (child.exitCode === null && Date.now() < deadline) await sleep(50);
    if (process.platform !== "win32") {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    } else if (child.exitCode === null) {
      try {
        child.kill("SIGKILL");
      } catch {
        // Already gone.
      }
    }
  }

  async function handleSignal(signal, exitCode) {
    if (interruptedBySignal) return;
    interruptedBySignal = signal;
    log(`received ${signal}; stopping child processes and cleaning up`);
    try {
      await cleanup();
    } finally {
      process.exit(exitCode);
    }
  }
  process.on("SIGINT", () => {
    void handleSignal("SIGINT", 130);
  });
  process.on("SIGTERM", () => {
    void handleSignal("SIGTERM", 143);
  });
  process.on("SIGHUP", () => {
    void handleSignal("SIGHUP", 129);
  });

  function record(step, status, note) {
    results.push({ step, status, note });
    log(`${step}: ${status} — ${note}`);
  }

  function api(pathname, { method = "GET", body } = {}) {
    return fetch(`${webUrl}${pathname}`, {
      method,
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }).then(async (response) => {
      const text = await response.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = text;
      }
      return { status: response.status, data };
    });
  }

  async function refreshCookie() {
    const cookies = await page.cookies();
    cookie = cookies
      .filter((entry) => entry.name !== "__cf_bm")
      .map((entry) => `${entry.name}=${entry.value}`)
      .join("; ");
  }

  async function assertHeaderFits(width) {
    await page.setViewport(width, 844, true);
    await sleep(150);
    const info = await page.evaluate(`(() => {
      const mobile = window.matchMedia('(max-width: 800px)').matches;
      const label = document.querySelector(mobile ? '.mobileChatHeader .mh-chat' : 'header .bot small');
      if (!label) return null;
      const range = document.createRange();
      range.selectNodeContents(label);
      return {
        // The mobile chat line is a nowrap flex row (title + dots), so judge by height.
        lines: mobile ? (label.getBoundingClientRect().height < 18 ? 1 : 2) : range.getClientRects().length,
        label: label.getBoundingClientRect().width,
        text: label.parentElement.getBoundingClientRect().width,
        bot: label.closest(mobile ? '.mh-slim' : '.bot').getBoundingClientRect().width,
        header: document.querySelector(mobile ? '.mobileChatHeader' : 'header').getBoundingClientRect().width,
        height: label.getBoundingClientRect().height,
        lineHeight: getComputedStyle(label).lineHeight,
      };
    })()`);
    log(`header at ${width}px: ${JSON.stringify(info)}`);
    assert(info?.lines === 1, `header status at ${width}px should be one line, got ${info?.lines}`);
  }
  async function shot(name, { bottom = false, dark = false } = {}) {
    if (!SCREENSHOTS_DIR) return;
    const scroll = bottom ? "scrollTo(0, element.scrollHeight)" : "scrollTo(0, 0)";
    await page.setViewport(1280, 900, false);
    await page.evaluate(
      `(() => { const element = document.querySelector('.appModal .content'); if (element) element.${scroll}; })()`,
    );
    await sleep(200);
    await page.screenshot(path.join(SCREENSHOTS_DIR, `${name}-desktop.png`));
    if (dark) {
      await page.send(
        "Emulation.setEmulatedMedia",
        { features: [{ name: "prefers-color-scheme", value: "dark" }] },
        page.sessionId,
      );
      await sleep(150);
      await page.screenshot(path.join(SCREENSHOTS_DIR, `${name}-dark-desktop.png`));
      await page.send(
        "Emulation.setEmulatedMedia",
        { features: [{ name: "prefers-color-scheme", value: "light" }] },
        page.sessionId,
      );
    }
    await page.setViewport(390, 844, true);
    await page.evaluate(
      `(() => { const element = document.querySelector('.appModal .content'); if (element) element.${scroll}; })()`,
    );
    await sleep(300);
    await page.screenshot(path.join(SCREENSHOTS_DIR, `${name}-phone.png`));
    await page.setViewport(1280, 900, false);
    await sleep(200);
  }
  async function waitToastGone() {
    await page.waitFor("!document.getElementById('toast')", {
      label: "toast gone",
      timeout: 6000,
    });
  }
  async function liveShot(name, { bottom = false } = {}) {
    if (!LIVE_SCREENSHOTS_DIR) return;
    const scroll = bottom ? "scrollTo(0, element.scrollHeight)" : "scrollTo(0, 0)";
    await page.setViewport(1280, 900, false);
    const scrollThread = `(() => { const element = document.getElementById('thread'); if (element) element.${scroll}; })()`;
    await page.evaluate(scrollThread);
    await sleep(250);
    await page.screenshot(path.join(LIVE_SCREENSHOTS_DIR, `${name}-desktop.png`));
    await page.setViewport(390, 844, true);
    await page.evaluate(scrollThread);
    await sleep(350);
    await page.screenshot(path.join(LIVE_SCREENSHOTS_DIR, `${name}-phone.png`));
    await page.setViewport(1280, 900, false);
    await sleep(200);
  }

  const threadText = () => page.evaluate("document.getElementById('thread')?.innerText || ''");

  async function assertComposerCentred(label) {
    await sleep(100);
    const geometry = await page.evaluate(`(() => {
      const textarea = document.getElementById('message');
      const send = document.querySelector('#composer .send');
      if (!textarea || !send) return null;
      const textRect = textarea.getBoundingClientRect();
      const sendRect = send.getBoundingClientRect();
      const style = getComputedStyle(textarea);
      const lineHeight = Number.parseFloat(style.lineHeight);
      const paddingTop = Number.parseFloat(style.paddingTop);
      const lineCenter = textRect.top + paddingTop + lineHeight / 2;
      const buttonCenter = sendRect.top + sendRect.height / 2;
      return { diff: lineCenter - buttonCenter };
    })()`);
    assert(geometry, `${label}: composer not found`);
    assert(
      Math.abs(geometry.diff) <= 1,
      `${label}: composer text centre is ${geometry.diff.toFixed(2)}px from the send button centre`,
    );
    log(`${label}: text is centred on the send button`);
  }

  async function sendMessage(question) {
    await page.fillByAria("Message", question);
    await page.clickByAria("Send message");
    await page.waitFor(
      `document.getElementById('thread')?.innerText.includes(${JSON.stringify(question)})`,
      { label: `message ${question}` },
    );
  }

  async function waitReply(expected, timeout = 25000) {
    await page.waitFor(
      `document.getElementById('thread')?.innerText.includes(${JSON.stringify(expected)}) && !document.querySelector('[aria-label="Task progress"]')`,
      { label: `reply containing ${expected}`, timeout },
    );
  }

  async function ask(question, expected, timeout = 25000) {
    // Measure only chat entries. An empty thread may show a static welcome
    // block that is not an entry, so it can never shift this window.
    const beforeEntries = await page.evaluate(
      "document.getElementById('thread')?.querySelectorAll('.entry').length ?? 0",
    );
    await sendMessage(question);
    await page.waitFor(
      `(() => {
        const thread = document.getElementById('thread');
        if (!thread) return false;
        const text = Array.from(thread.querySelectorAll('.entry'))
          .slice(${beforeEntries})
          .map((entry) => entry.innerText || '')
          .join('');
        const send = Array.from(document.querySelectorAll('button')).find(
          (button) => button.getAttribute('aria-label') === 'Send message',
        );
        return (
          text.includes(${JSON.stringify(expected)}) &&
          !document.querySelector('[aria-label="Task progress"]') &&
          (!send || !send.disabled)
        );
      })()`,
      { label: `reply containing ${expected}`, timeout },
    );
  }

  function lastModelRequest() {
    const requests = modelServer.requests();
    return requests.at(-1);
  }

  async function waitUntil(predicate, timeoutMs = 10000, interval = 80, label = "condition") {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const value = await predicate();
      if (value) return value;
      await sleep(interval);
    }
    throw new Error(`Timed out waiting for ${label}`);
  }

  async function openSettings() {
    await page.clickByAria("App settings");
    await page.waitFor(
      "document.body.innerText.includes('AI providers') && document.body.innerText.includes('Data & export')",
      { label: "app settings screen" },
    );
  }

  async function openComputersApp() {
    await openSettings();
    await page.clickByText("Computers", { exact: true });
    await page.waitFor("document.body.innerText.includes('Add computer')", {
      label: "computers screen",
      timeout: 15000,
    });
  }

  // Bot settings moved from the old mixed Settings sheet into the Bots panel.
  async function openBotPage(pageLabel) {
    await page.clickByAria("Bots");
    await page.waitFor(
      `!!document.querySelector('[aria-label="${BOT_NAME} settings"]')`,
      { label: "bots panel" },
    );
    await page.clickByAria(`${BOT_NAME} settings`);
    await page.waitFor(
      `!!document.querySelector('[aria-label="${BOT_NAME} settings pages"]')`,
      { label: "bot sub-pages" },
    );
    await page.clickByText(pageLabel, { exact: true });
    await sleep(150);
  }

  async function closeModal() {
    const hasClose = await page.evaluate(
      "!!Array.from(document.querySelectorAll('button')).find((b) => b.getAttribute('aria-label') === 'Close' && b.getBoundingClientRect().width > 0)",
    );
    if (hasClose) await page.clickByAria("Close");
    await sleep(150);
  }

  async function openChatRoot() {
    await closeModal();
    await page.waitFor(
      "!!document.getElementById('composer') && !document.getElementById('modal-title')",
      { label: "chat composer without an open modal" },
    );
  }

  async function openNotifications(expected = "Off for this device") {
    await openSettings();
    await page.clickByText("Notifications", { exact: false });
    await page.waitFor(
      `document.body.innerText.includes(${JSON.stringify(expected)}) && document.body.innerText.includes('Approval, finish and failure notifications name the bot')`,
      { label: `notifications screen (${expected})`, timeout: 15000 },
    );
    await sleep(150);
  }

  async function captureNotificationStates() {
    if (!SCREENSHOTS_DIR) return;
    // Off: the default browser permission, before the owner presses the switch.
    await openNotifications("Off for this device");
    await shot("22-notifications-off");

    // On: permission granted and a subscription stored for this device,
    // without a real push service.
    await page.send(
      "Browser.setPermission",
      { permission: { name: "notifications" }, setting: "granted", origin: webUrl },
      page.sessionId,
    );
    await refreshCookie();
    const subscription = await fakePushSubscription();
    const saved = await api("/api/push/subscription", {
      method: "POST",
      body: subscription,
    });
    assert(saved.status === 200, `saving a screenshot subscription returned ${saved.status}`);
    // There is no real push service in the rehearsal, so give this page the
    // same browser subscription the Hub now stores for the device.
    const injected = await page.send(
      "Page.addScriptToEvaluateOnNewDocument",
      {
        source: `(() => {
          const endpoint = ${JSON.stringify(subscription.endpoint)};
          ServiceWorkerContainer.prototype.getRegistration = async function () {
            return { pushManager: { getSubscription: async () => ({ endpoint }) } };
          };
        })();`,
      },
      page.sessionId,
    );
    await page.goto(`${webUrl}/`);
    await page.waitFor("!!document.getElementById('composer')", { label: "app after notification subscription" });
    await openNotifications("On for this device");
    await shot("23-notifications-on");
    await page.clickByAria("Routine and long-chat alerts");
    await page.waitFor("document.body.innerText.includes('Finish and failure alerts are off')", {
      label: "run notification switch off",
    });
    await shot("23b-notifications-run-alerts-off");
    const pushOff = await api("/api/push");
    assert(pushOff.data.runNotifications === false, "run notifications setting should be off");
    await page.clickByAria("Routine and long-chat alerts");
    await page.waitFor("document.body.innerText.includes('Notify when a routine finishes')", {
      label: "run notification switch on",
    });
    await page.send(
      "Page.removeScriptToEvaluateOnNewDocument",
      { identifier: injected.identifier },
      page.sessionId,
    );

    // Blocked: remove the row, deny permission, and reload.
    await refreshCookie();
    const removed = await api("/api/push/subscription", {
      method: "DELETE",
      body: { endpoint: subscription.endpoint },
    });
    assert(removed.status === 200, `removing the screenshot subscription returned ${removed.status}`);
    await page.send(
      "Browser.setPermission",
      { permission: { name: "notifications" }, setting: "denied", origin: webUrl },
      page.sessionId,
    );
    await page.goto(`${webUrl}/`);
    await page.waitFor("!!document.getElementById('composer')", { label: "app after permission denial" });
    await openNotifications("Blocked in this browser");
    await shot("24-notifications-blocked");
    await page.send(
      "Browser.setPermission",
      { permission: { name: "notifications" }, setting: "prompt", origin: webUrl },
      page.sessionId,
    );

    // Unsupported: a page where Web Push globals are absent.
    const noPushPage = await chrome.newPage({ width: 1280, height: 900 });
    await noPushPage.send(
      "Page.addScriptToEvaluateOnNewDocument",
      { source: "delete window.PushManager; delete window.Notification;" },
      noPushPage.sessionId,
    );
    await noPushPage.goto(`${webUrl}/`);
    await noPushPage.waitFor("!!document.getElementById('composer')", {
      label: "signed-in app without Web Push",
    });
    await noPushPage.clickByAria("App settings");
    await noPushPage.waitFor(
      "document.body.innerText.includes('AI providers') && document.body.innerText.includes('Data & export')",
      { label: "settings without Web Push" },
    );
    await noPushPage.clickByText("Notifications", { exact: false });
    await noPushPage.waitFor("document.body.innerText.includes('Not supported in this browser')", {
      label: "unsupported notification state",
    });
    if (SCREENSHOTS_DIR) {
      await noPushPage.setViewport(1280, 900, false);
      await noPushPage.screenshot(path.join(SCREENSHOTS_DIR, "25-notifications-unsupported-desktop.png"));
      await noPushPage.setViewport(390, 844, true);
      await noPushPage.screenshot(path.join(SCREENSHOTS_DIR, "25-notifications-unsupported-phone.png"));
    }

    // iPhone: push needs the installed Home Screen app.
    await page.send(
      "Network.setUserAgentOverride",
      {
        userAgent:
          "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
        platform: "iPhone",
      },
      page.sessionId,
    );
    await page.goto(`${webUrl}/`);
    await page.waitFor("!!document.getElementById('composer')", { label: "app after iPhone user agent" });
    await openNotifications("Add tinybots to the Home Screen");
    await shot("26-notifications-iphone");
    await page.send(
      "Network.setUserAgentOverride",
      {
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        platform: "MacIntel",
      },
      page.sessionId,
    );
    record(
      "11b",
      "pass",
      "notifications settings showed off, on, blocked, unsupported and iPhone Home Screen states at desktop and phone widths",
    );
  }

  try {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tinybots-rehearsal-"));
    configDir = path.join(tempRoot, "config");
    homeDir = path.join(tempRoot, "home");
    binDir = path.join(tempRoot, "bin");
    projectDir = path.join(tempRoot, "project");
    outsideDir = path.join(tempRoot, "outside");
    chromeDir = path.join(tempRoot, "chrome");
    downloadsDir = path.join(tempRoot, "downloads");
    stateDir = path.join(tempRoot, "cloudflare-state");
    hadCloudflareGeneratedDir = fs.existsSync(cloudflareGeneratedDir);
    for (const dir of [configDir, homeDir, binDir, projectDir, outsideDir, downloadsDir]) {
      fs.mkdirSync(dir, { recursive: true });
    }
    if (SCREENSHOTS_DIR) fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
    nodeBinary = path.join(
      process.env.CARGO_TARGET_DIR
        ? path.resolve(ROOT, process.env.CARGO_TARGET_DIR)
        : path.join(ROOT, "target"),
      "debug",
      "examples",
      process.platform === "win32" ? "headless.exe" : "headless",
    );
    if (!SKIP_BUILD) {
      log("building web app");
      runCommand("pnpm", ["--filter", "@tinybots/web", "build"], { timeout: 180000 });
      log("building headless Rust node example");
      runCommand("cargo", ["build", "-p", "tinybots-node", "--example", "headless"], {
        timeout: 300000,
      });
    }
    if (!fs.existsSync(nodeBinary)) {
      throw new Error(`Headless node binary not found at ${nodeBinary}; run without --skip-build.`);
    }

    // Fake helper executables: never the real cua-driver, codex or claude.
    writeExecutable(
      path.join(binDir, "codex"),
      "#!/bin/sh\necho \"fake codex: $*\"\n",
    );
    writeExecutable(
      path.join(binDir, "claude"),
      "#!/bin/sh\necho \"fake claude: $*\"\n",
    );
    writeExecutable(
      path.join(binDir, "cua-driver"),
      "#!/bin/sh\necho \"fake cua-driver must not start\" >&2\nexit 1\n",
    );
    writeExecutable(
      path.join(binDir, "tb-echo"),
      "#!/bin/sh\necho \"rehearsal-command-output:$*\"\n",
    );
    writeExecutable(
      path.join(binDir, "tb-slow"),
      "#!/bin/sh\necho $$ > \"$PWD/slow.pid\"\necho \"slow-start\"\n/bin/sleep \"${1:-5}\"\necho \"slow-done\"\n",
    );
    writeExecutable(
      path.join(binDir, "tb-blocked"),
      "#!/bin/sh\necho \"blocked command ran\"\n",
    );
    fs.writeFileSync(path.join(projectDir, "read-me.txt"), "hello from the fixture folder\n");
    fs.writeFileSync(path.join(outsideDir, "secret.txt"), "secret outside\n");

    // Never touch a developer's .dev.vars or dev-entry.ts. The rehearsal owns
    // only its own ignored mode-specific secrets file and entry file, created
    // exclusively so an existing file makes it refuse to start.
    for (const owned of [devVarsPath, devEntryPath]) {
      if (fs.existsSync(owned)) {
        throw new Error(
          `Refusing to overwrite existing ${path.relative(ROOT, owned)}. ` +
            `Remove it and run again; the rehearsal only creates its own ignored files.`,
        );
      }
    }
    const devSecrets = {
      SESSION_SIGNING_KEY: `rehearsal-session-${crypto.randomBytes(24).toString("hex")}`,
      CONNECTOR_MASTER_KEY: `rehearsal-connector-${crypto.randomBytes(24).toString("hex")}`,
      CUSTOM_API_KEY: `rehearsal-custom-${crypto.randomBytes(24).toString("hex")}`,
      BOOTSTRAP_CODE_HASH: sha256Hex(BOOTSTRAP_CODE),
      // As deploy --reset-passkeys stores it. Step 13 runs well within 15 minutes.
      PASSKEY_RESET_CODE: `v1.${Date.now() + 15 * 60 * 1000}.${sha256Hex(RESET_CODE)}`,
    };
    writeExclusive(
      devVarsPath,
      Object.entries(devSecrets)
        .map(([key, value]) => `${key}=${value}`)
        .join("\n") + "\n",
      0o600,
    );
    createdDevVars = true;

    modelServer = await startFakeModelServer();
    const authPort = await freePort();
    const authHttpPort = await freePort();
    AUTH_PUBLIC_ORIGIN = `https://${AUTH_PUBLIC_HOST}:${authPort}`;
    UNSUPPORTED_AUTH_ORIGIN = `${AUTH_PUBLIC_ORIGIN}/unsupported`;
    const tlsDir = path.join(tempRoot, "tls");
    fs.mkdirSync(tlsDir, { recursive: true });
    const tlsKey = path.join(tlsDir, "key.pem");
    const tlsCert = path.join(tlsDir, "cert.pem");
    runCommand("openssl", [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      tlsKey,
      "-out",
      tlsCert,
      "-days",
      "1",
      "-subj",
      `/CN=${AUTH_PUBLIC_HOST}`,
    ]);
    oauthServer = await startFakeOAuthServer({
      port: authPort,
      httpPort: authHttpPort,
      key: tlsKey,
      cert: tlsCert,
      issuer: AUTH_PUBLIC_ORIGIN,
      unsupportedIssuer: UNSUPPORTED_AUTH_ORIGIN,
      oauthState,
    });
    mcpServer = await startFakeMcpServer({
      publicOrigin: MCP_PUBLIC_ORIGIN,
      authOrigin: AUTH_PUBLIC_ORIGIN,
      unsupportedIssuer: UNSUPPORTED_AUTH_ORIGIN,
      oauth: { state: oauthState },
    });
    writeExclusive(
      devEntryPath,
      makeDevEntry({
        modelPort: modelServer.port,
        mcpPort: mcpServer.port,
        authPort: authHttpPort,
      }),
    );
    createdDevEntry = true;

    await startCloudDev();
    const chromePort = await freePort();

    log("starting headless Chrome");
    chrome = await launchChrome({
      port: chromePort,
      userDataDir: chromeDir,
      width: 1280,
      height: 900,
      onSpawn: (child) => {
        chromeChild = child;
      },
      hostResolverRules: `MAP ${AUTH_PUBLIC_HOST} 127.0.0.1`,
      ignoreCertificateErrors: true,
      disableProxy: true,
    });
    page = await chrome.newPage({ width: 1280, height: 900 });
    log("opening the setup link");
    // Chrome's virtual authenticator lets the local rehearsal exercise real
    // WebAuthn registration and sign-in without a physical Touch ID sensor.
    await page.send("WebAuthn.enable", {}, page.sessionId);
    const addAuthenticator = async (transport) => {
      const added = await page.send(
        "WebAuthn.addVirtualAuthenticator",
        {
          options: {
            protocol: "ctap2",
            transport,
            hasResidentKey: true,
            hasUserVerification: true,
            isUserVerified: true,
            automaticPresenceSimulation: true,
          },
        },
        page.sessionId,
      );
      if (!added?.authenticatorId) {
        throw new Error("Chrome did not create a virtual WebAuthn authenticator");
      }
    };
    await addAuthenticator("internal");

    // ---- Step 1: setup link sign-in and reload ----
    await page.goto(`${webUrl}/setup#${BOOTSTRAP_CODE}`);
    await page.waitFor("document.body.innerText.includes('One-time sign-in')", {
      label: "setup page",
    });
    await shot("01-setup");
    await page.fill("#label", "Rehearsal phone");
    const codeValue = await page.evaluate("document.getElementById('code')?.value ?? ''");
    if (codeValue !== BOOTSTRAP_CODE) await page.fill("#code", BOOTSTRAP_CODE);
    await page.clickByText("Sign in this device", { exact: true });
    // The passkey step comes before the first bot and has no way to skip it.
    await page.waitFor("document.querySelector('.passkeyStep h1')?.innerText === 'Add your passkey'", {
      label: "passkey step after link sign-in",
      timeout: 15000,
    });
    assert(
      !(await page.evaluate(
        "Array.from(document.querySelectorAll('button')).some((b) => /skip|later|not now|anyway/i.test(b.innerText))",
      )),
      "the first passkey step must not offer a way to skip it",
    );
    await shot("01b-passkey-step", { dark: true });
    await page.goto(`${webUrl}/`);
    await page.waitFor("document.querySelector('.passkeyStep h1')?.innerText === 'Add your passkey'", {
      label: "passkey step again after a reload",
    });
    await page.clickByText("Add passkey", { exact: false });
    await page.waitFor("document.querySelector('.passkeyStep h1')?.innerText === 'Passkey added'", {
      label: "first passkey added",
      timeout: 15000,
    });
    await shot("01c-passkey-added");
    await page.clickByText("Create your first bot", { exact: true });
    await page.waitFor("document.body.innerText.includes('Name your first bot')", {
      label: "onboarding",
    });
    await refreshCookie();
    await page.goto(`${webUrl}/`);
    await page.waitFor("document.body.innerText.includes('Name your first bot')", {
      label: "signed in after reload",
    });
    assert(
      !(await page.evaluate("document.body.innerText.includes('Sign in to tinybots')")),
      "reload must stay signed in",
    );
    record("1", "pass", "setup link signed in, the first passkey was added before anything else, and reload stayed signed in");

    // ---- Step 2: custom model connection, streamed reply, memory, new session ----
    log("creating bot with the custom connection");
    await page.fillByAria("Bot name", BOT_NAME);
    await page.clickByText("Custom OpenAI-compatible API", { exact: true });
    await page.clickByText("Create bot", { exact: true });
    await page.waitFor("!!document.getElementById('composer')", { label: "chat after onboarding" });
    await assertComposerCentred("desktop single-line composer");
    await page.setViewport(390, 844, true);
    await assertComposerCentred("phone single-line composer");
    await page.setViewport(1280, 900, false);
    await sleep(150);
    await openSettings();
    await page.waitFor("document.body.innerText.includes('Used by')", {
      label: "provider list",
    });
    await page.clickByText("Custom OpenAI-compatible API", { exact: false });
    await page.waitFor("!!document.querySelector('[aria-label=\"Base endpoint URL\"]')", {
      label: "custom connection form",
    });
    await page.fillByAria("Base endpoint URL", MODEL_BASE_URL);
    await page.fillByAria("Custom model ID", "fake-model");
    await page.clickByText("Save custom API", { exact: true });
    await page.waitFor("document.body.innerText.includes('Saved.')", {
      label: "custom connection saved",
    });
    await page.waitFor("!document.querySelector('[aria-label=\"Base endpoint URL\"]') || document.body.innerText.includes('Saved.')");
    const useForBot = await page.evaluate(
      `!!Array.from(document.querySelectorAll('button')).find((b) => b.innerText.trim() === ${JSON.stringify(`Use for ${BOT_NAME}`)})`,
    );
    if (useForBot) await page.clickByText(`Use for ${BOT_NAME}`, { exact: true });
    await closeModal();
    await page.waitFor("!!document.getElementById('composer')", { label: "chat after model settings" });

    // Give this bot its own soul and verify the settings editor shows limits.
    await openBotPage("Identity");
    await page.waitFor("!!document.querySelector('[aria-label=\"Soul instructions\"]')", {
      label: "identity settings",
    });
    await page.fillByAria("Bot personality", PERSONALITY_TEXT);
    await page.fillByAria("Soul instructions", SOUL_TEXT);
    await page.waitFor("document.body.innerText.includes('/ 4000')", {
      label: "soul character limit",
    });
    await page.clickByText("Save changes", { exact: true });
    await page.waitFor("document.body.innerText.includes('Identity saved.')", {
      label: "identity saved",
    });
    await shot("02a-soul-settings", { dark: true });
    await shot("02a-soul-save", { bottom: true });
    await closeModal();
    await page.waitFor("!!document.getElementById('composer')", {
      label: "chat after soul settings",
    });

    modelServer.reset();
    modelServer.queue([
      {
        kind: "text",
        text: "Hello from the fake model server, streamed in pieces.",
        chunks: ["Hello from ", "the fake model ", "server, streamed ", "in pieces."],
        chunkDelayMs: 120,
      },
    ]);
    await sendMessage("Hi there!");
    let sawPartial = false;
    const streamDeadline = Date.now() + 10000;
    while (Date.now() < streamDeadline) {
      const text = await threadText();
      if (text.includes("Hello from ") && !text.includes("in pieces.")) {
        sawPartial = true;
        break;
      }
      if (text.includes("in pieces.")) break;
      await sleep(25);
    }
    await waitReply("in pieces.");
    assert(sawPartial, "the answer should appear as a stream before the final message");
    const firstRequest = lastModelRequest();
    assert(firstRequest?.toolNames?.length > 0, "the fake model request should include tools");
    assert(
      firstRequest?.systemText?.includes(SOUL_TEXT) &&
        firstRequest?.systemText?.includes(PERSONALITY_TEXT) &&
        firstRequest?.systemText?.includes(BOT_NAME),
      "the model prompt should use this bot's name, personality and soul",
    );
    await shot("02-chat-streamed");

    // Save a bot memory and a shared memory from Bots, then start a new chat
    // and verify the bot memory is used and the groups are labelled.
    await openBotPage("Memory");
    await page.waitFor("!!document.querySelector('[aria-label=\"New memory\"]')", {
      label: "memory page",
    });
    await page.waitFor(
      `document.body.innerText.includes(${JSON.stringify(`Memories for ${BOT_NAME}`)}) && document.body.innerText.includes('Shared with all bots')`,
      { label: "memory sections" },
    );
    await page.fillByAria("New memory", MEMORY_TEXT);
    await page.clickByText("Save memory", { exact: true });
    await page.waitFor("document.body.innerText.includes('Memory saved.')", {
      label: "memory saved",
    });
    await page.waitFor(`document.body.innerText.includes(${JSON.stringify(MEMORY_TEXT)})`, {
      label: "memory listed",
    });
    await page.clickByText("Shared memory", { exact: true });
    await page.waitFor("!!document.querySelector('[aria-label=\"New shared memory\"]')", {
      label: "shared memory page",
    });
    await page.fillByAria("New shared memory", SHARED_MEMORY_TEXT);
    await page.clickByText("Save memory", { exact: true });
    await page.waitFor(`document.body.innerText.includes(${JSON.stringify(SHARED_MEMORY_TEXT)})`, {
      label: "shared memory listed",
    });
    await shot("02b-memory-settings", { dark: true });
    await shot("02b-memory-shared", { bottom: true, dark: true });
    await closeModal();
    await page.clickByAria(`New chat with ${BOT_NAME}`);
    await page.waitFor(
      `document.querySelector('#thread')?.getAttribute('aria-label') === ${JSON.stringify(`New chat with ${BOT_NAME}`)}`,
      { label: "new chat open" },
    );
    modelServer.reset();
    modelServer.queue([{ kind: "text", text: "I remember the rehearsal fact." }]);
    await ask("What do you remember about me?", "I remember the rehearsal fact.");
    const memoryRequest = lastModelRequest();
    assert(
      memoryRequest?.systemText?.includes(MEMORY_TEXT),
      "a new session's model prompt should include the saved memory",
    );
    assert(
      memoryRequest?.systemText?.includes(SHARED_MEMORY_TEXT),
      "a new session's model prompt should include shared memory",
    );
    await shot("03-memory-new-session");

    // A bot changes its own soul without approval. The Deck lists the change,
    // and undo puts back the exact earlier text.
    const PROPOSED_SOUL_TEXT =
      "You are Sunny, a concise travel planner. Always confirm details before booking.";
    modelServer.reset();
    modelServer.queue([
      {
        kind: "toolCall",
        name: "soul_propose",
        args: { soul: PROPOSED_SOUL_TEXT },
        id: "call_soul_propose_1",
      },
      { kind: "text", text: "My soul is shorter now." },
    ]);
    await sendMessage("Give yourself a shorter soul.");
    await waitReply("My soul is shorter now.");
    const soulBot = (await api("/api/bots")).data.bots[0];
    assert(soulBot?.soul === PROPOSED_SOUL_TEXT, "a bot's own soul change should apply at once");
    const learned = (await api(`/api/bots/${soulBot.id}/learned`)).data.items;
    const soulChange = learned.find((item) => item.type === "soul");
    assert(
      soulChange?.canUndo === true && soulChange.previousSoul === SOUL_TEXT,
      "Learned should list the soul change with the earlier text",
    );
    const undone = await api(`/api/bots/${soulBot.id}/soul-changes/${soulChange.id}/undo`, {
      method: "POST",
    });
    assert(undone.status === 200, `soul undo returned ${undone.status}`);
    assert(
      (await api("/api/bots")).data.bots[0]?.soul === SOUL_TEXT,
      "undo should put back the exact earlier soul",
    );
    // Artifacts through the real Worker, cookie, storage and static assets.
    modelServer.queue([
      {
        kind: "text",
        text: [
          "Here is a page and a diagram.",
          "```artifact Rehearsal page",
          "<p>hi</p><script>tinybots.suggestMessage('origin ' + self.origin)</script>",
          "```",
          "```mermaid Rehearsal diagram",
          "flowchart TD\n  A[One] --> B[Two] --> C[Three] --> D[Four] --> E[Five]",
          "```",
        ].join("\n"),
      },
    ]);
    await sendMessage("Show me an artifact.");
    await page.waitFor("document.querySelectorAll('.artifactViewer').length === 2", {
      label: "artifact viewers",
    });
    assert(
      !(await page.evaluate("!!document.querySelector('[data-kind=html] iframe')")),
      "an HTML artifact must wait for Run",
    );
    const userMessages = await page.evaluate("document.querySelectorAll('.entry.mine').length");
    await page.clickByText("Run", { exact: true });
    await page.waitFor("document.getElementById('message').value === 'origin null'", {
      label: "suggestion from the sandboxed page",
    });
    assert(
      (await page.evaluate("document.querySelectorAll('.entry.mine').length")) === userMessages,
      "an artifact suggestion must never be sent",
    );
    await page.waitFor(
      "(document.querySelector('[data-kind=mermaid] iframe')?.getBoundingClientRect().height ?? 0) > 300",
      { label: "drawn diagram" },
    );
    await shot("02e-artifacts", { dark: true });
    await page.clickByAria("Stop Rehearsal page");
    assert(
      !(await page.evaluate("!!document.querySelector('[data-kind=html] iframe')")),
      "Stop must remove the running artifact",
    );
    await page.fill("#message", "");
    record(
      "2",
      "pass",
      "custom connection accepted, reply streamed, artifacts ran sandboxed after Run without sending, bot soul used in the prompt, bot and shared memories saved and labelled separately, and a bot's own soul change applied at once, was listed in Learned and was undone exactly",
    );

    // ---- Step 3: pairing code in web app, pair node, see computer online ----
    await openChatRoot();
    await openComputersApp();
    await page.clickByText("Add computer", { exact: true });
    await page.waitFor(
      "Array.from(document.querySelectorAll('button')).some((b) => b.innerText.trim() === 'Show pairing code')",
      { label: "show pairing code button", timeout: 10000 },
    );
    await page.clickByText("Show pairing code", { exact: true });
    const pairingLinkPattern = /#pair=[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;
    await page.waitFor(
      "(() => { const text = (document.querySelector('.pairLinkItem code')?.innerText || '').trim(); return /#pair=[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(text); })()",
      { label: "pairing link", timeout: 15000 },
    );
    const pairingLink = (await page.evaluate("document.querySelector('.pairLinkItem code')?.innerText || ''")).trim();
    assert(
      pairingLink.startsWith(`${webUrl}/#pair=`),
      `pairing link should carry the Hub address, got ${pairingLink}`,
    );
    assert(
      pairingLinkPattern.test(pairingLink),
      `pairing link should end with a 12-character pairing code, got ${pairingLink}`,
    );
    await shot("04-pairing-link");
    const nodeOptions = {
      binary: nodeBinary,
      configDir,
      homeDir,
      binDir,
      hostname: MACHINE_NAME,
      cwd: tempRoot,
    };
    node = startHeadlessNode(nodeOptions);
    await node.ready;
    const paired = await node.call("pair", { hub: pairingLink, code: "" });
    assert(paired.snapshot.paired, "node should be paired after pasting the pairing link");
    const machineId = paired.snapshot.machine_id;
    await waitUntil(async () => {
      const machines = await api("/api/machines");
      return machines.data.machines.some((machine) => machine.id === machineId && machine.online);
    }, 10000, 100, "machine online in API");
    await waitUntil(async () => {
      const snapshot = await node.call("snapshot");
      return snapshot.snapshot.connected;
    }, 10000, 100, "node connected");
    // PairScreen polls machines every 2.5 seconds while open; wait for the
    // connected confirmation instead of just a silent list change.
    await page.waitFor(
      `document.body.innerText.includes(${JSON.stringify(`${MACHINE_NAME} is connected.`)})`,
      { label: "connected confirmation after pairing", timeout: 15000 },
    );
    await shot("05-computer-connected");
    await closeModal();
    await openComputersApp();
    await page.waitFor(
      `document.body.innerText.includes(${JSON.stringify(MACHINE_NAME)}) && document.body.innerText.includes('Connected')`,
      { label: "computer connected in UI" },
    );
    await shot("05-computer-online");
    record("3", "pass", "pairing link created in web app, node paired from the pasted link, connected confirmation shown and computer listed as connected");

    // ---- Step 4: defaults, deny lists, files and commands; refusals ----
    const settings = {
      limits: { concurrency: 1 },
      screen: { enabled: false },
      files: { enabled: true, deny: [outsideDir] },
      commands: { enabled: true, deny: ["tb-blocked"], timeout_min: 10 },
      agents: { codex: false, claude: false, timeout_min: 30 },
    };
    const settingsResult = await node.call("settings", { settings });
    assert(
      settingsResult.snapshot.settings.files.deny.includes(outsideDir),
      "denied folder saved",
    );
    await waitUntil(async () => {
      const machines = await api("/api/machines");
      const machine = machines.data.machines.find((entry) => entry.id === machineId);
      const names = machine?.tools?.map((tool) => tool.def.name) ?? [];
      return ["fs_list", "fs_read", "fs_write", "run_exec"].every((name) => names.includes(name));
    }, 10000, 100, "machine tools reported");
    await openChatRoot();

    modelServer.queue([
      { kind: "toolCall", name: "fs_read", args: { machine: MACHINE_NAME, path: path.join(projectDir, "read-me.txt") }, id: "call_read_1" },
      { kind: "text", text: "I read: hello from the fixture folder." },
    ]);
    await ask("Read the fixture file for me", "I read: hello from the fixture folder.");
    assert(
      lastModelRequest()?.toolResults?.at(-1)?.content?.includes("hello from the fixture folder"),
      "fs_read should return the fixture file",
    );

    modelServer.queue([
      { kind: "toolCall", name: "fs_write", args: { machine: MACHINE_NAME, path: path.join(projectDir, "written.txt"), content: "written by the bot\n" }, id: "call_write_1" },
      { kind: "text", text: "I wrote written.txt." },
    ]);
    await ask("Write written.txt for me", "I wrote written.txt.");
    assert(
      fs.readFileSync(path.join(projectDir, "written.txt"), "utf8") === "written by the bot\n",
      "fs_write should write the file",
    );

    modelServer.queue([
      { kind: "toolCall", name: "run_exec", args: { machine: MACHINE_NAME, cmd: "tb-echo", args: ["hello", "rehearsal"], cwd: projectDir }, id: "call_run_1" },
      { kind: "text", text: "The command printed its output." },
    ]);
    await ask("Run tb-echo hello rehearsal", "The command printed its output.");
    const runResult = lastModelRequest()?.toolResults?.at(-1)?.content ?? "";
    assert(
      runResult.includes("rehearsal-command-output:hello rehearsal"),
      `run_exec should return command output, got ${runResult}`,
    );

    modelServer.queue([
      { kind: "toolCall", name: "fs_read", args: { machine: MACHINE_NAME, path: path.join(outsideDir, "secret.txt") }, id: "call_denied_folder_abs" },
      { kind: "text", text: "The denied folder was refused." },
    ]);
    await ask("Read the denied folder", "The denied folder was refused.");
    let deniedResult = lastModelRequest()?.toolResults?.at(-1)?.content ?? "";
    assert(
      deniedResult.includes("forbidden") &&
        deniedResult.includes("another way") &&
        deniedResult.includes("rejected the call locally"),
      `denied folder should be refused clearly, got ${deniedResult}`,
    );

    const dotdotDenied = path.join(projectDir, "..", path.basename(outsideDir), "secret.txt");
    modelServer.queue([
      { kind: "toolCall", name: "fs_read", args: { machine: MACHINE_NAME, path: dotdotDenied }, id: "call_denied_dotdot" },
      { kind: "text", text: "The path through .. was refused." },
    ]);
    await ask("Read the denied folder through ..", "The path through .. was refused.");
    deniedResult = lastModelRequest()?.toolResults?.at(-1)?.content ?? "";
    assert(
      deniedResult.includes("forbidden") && deniedResult.includes("rejected the call locally"),
      `path through .. into denied folder should be refused clearly, got ${deniedResult}`,
    );

    modelServer.queue([
      { kind: "toolCall", name: "run_exec", args: { machine: MACHINE_NAME, cmd: "tb-blocked", args: [], cwd: projectDir }, id: "call_denied_cmd" },
      { kind: "text", text: "The denied command was refused." },
    ]);
    await ask("Run the denied command", "The denied command was refused.");
    deniedResult = lastModelRequest()?.toolResults?.at(-1)?.content ?? "";
    assert(
      deniedResult.includes("forbidden") &&
        deniedResult.includes("another way") &&
        deniedResult.includes("rejected the call locally"),
      `denied command should be refused clearly, got ${deniedResult}`,
    );
    await shot("06-tools-and-files");
    record(
      "4",
      "pass",
      "files and commands on by default; paths read/write and commands ran; denied folder (including through ..) and denied command were refused with clear messages",
    );

    // ---- Step 5: pause/resume while a command runs; Stop cancels a command ----
    const slowPidPath = path.join(projectDir, "slow.pid");
    if (fs.existsSync(slowPidPath)) fs.unlinkSync(slowPidPath);
    modelServer.queue([
      { kind: "toolCall", name: "run_exec", args: { machine: MACHINE_NAME, cmd: "tb-slow", args: ["4"], cwd: projectDir }, id: "call_pause_1" },
      { kind: "text", text: "Slow command finished after resume." },
    ]);
    await sendMessage("Pause test: run the slow command.");
    await page.waitFor("!!document.querySelector('[aria-label=\"Task progress\"]')", {
      label: "activity panel for slow command",
    });
    await waitUntil(() => fs.existsSync(slowPidPath), 5000, 50, "slow command pid file");
    await page.clickByAria("Pause");
    await page.waitFor(
      "document.body.innerText.includes('Paused') && Array.from(document.querySelectorAll('button')).some((b) => (b.getAttribute('aria-label') ?? b.innerText.trim()) === 'Resume')",
      { label: "paused state" },
    );
    await shot("07-paused");
    await page.clickByAria("Resume");
    await waitReply("Slow command finished after resume.");
    const pauseResult = lastModelRequest()?.toolResults?.at(-1)?.content ?? "";
    assert(
      pauseResult.includes("slow-start") && pauseResult.includes("slow-done"),
      `paused command should finish after Resume, got ${pauseResult}`,
    );

    if (fs.existsSync(slowPidPath)) fs.unlinkSync(slowPidPath);
    modelServer.queue([
      { kind: "toolCall", name: "run_exec", args: { machine: MACHINE_NAME, cmd: "tb-slow", args: ["30"], cwd: projectDir }, id: "call_stop_1" },
      { kind: "text", text: "This stopped answer must never appear." },
    ]);
    await sendMessage("Stop test: run the long command.");
    await page.waitFor("!!document.querySelector('[aria-label=\"Task progress\"]')", {
      label: "activity panel for stop test",
    });
    await waitUntil(() => fs.existsSync(slowPidPath), 5000, 50, "long command pid file");
    const slowPid = Number(fs.readFileSync(slowPidPath, "utf8").trim());
    await sleep(150);
    await page.clickByText("Stop", { exact: true });
    await page.waitFor(
      `document.getElementById('thread')?.innerText.includes('Stopped before an answer.') && !document.querySelector('[aria-label="Task progress"]')`,
      { label: "stopped run receipt", timeout: 15000 },
    );
    assert(
      !(await threadText()).includes("This stopped answer must never appear."),
      "a stopped run must not show a later answer",
    );
    await waitUntil(() => {
      try {
        process.kill(slowPid, 0);
        return false;
      } catch {
        return true;
      }
    }, 5000, 50, "stopped command process ended");
    const resumeVisibleAfterStop = await page.evaluate(
      "Array.from(document.querySelectorAll('button')).some((b) => (b.getAttribute('aria-label') ?? b.innerText.trim()) === 'Resume')",
    );
    assert(!resumeVisibleAfterStop, "Stop cancels the run and clears its controls; no Resume is shown");
    record(
      "5",
      "pass",
      "Pause then Resume held and finished a running command; Stop cancelled a running command, killed its process and left a stopped receipt (Resume is only offered for Paused runs per PRD)",
    );
    // The stopped run never asked for its queued second turn; clear it before
    // the next scenario so the scripted model starts from a clean queue.
    modelServer.reset();

    // ---- Step 6: stop node -> offline message; start node -> reconnects itself ----
    node.child.kill("SIGKILL");
    await node.exited;
    await waitUntil(async () => {
      const machines = await api("/api/machines");
      return machines.data.machines.every((machine) => !machine.online);
    }, 5000, 50, "machine offline in API");
    modelServer.queue([
      { kind: "toolCall", name: "fs_read", args: { machine: MACHINE_NAME, path: path.join(projectDir, "read-me.txt") }, id: "call_offline_1" },
      { kind: "echoLastToolResult", prefix: "Bot says: " },
    ]);
    await ask("Is the computer online?", "offline");
    const offlineResult = lastModelRequest()?.toolResults?.at(-1)?.content ?? "";
    assert(
      offlineResult.includes(`Computer '${MACHINE_NAME}' is offline`) &&
        offlineResult.includes("Nothing was queued"),
      `offline tool result should say the computer is offline, got ${offlineResult}`,
    );
    await shot("08-computer-offline");
    const reconnectStarted = Date.now();
    node = startHeadlessNode(nodeOptions);
    await node.ready;
    await waitUntil(async () => {
      const snapshot = await node.call("snapshot");
      return snapshot.snapshot.paired && snapshot.snapshot.connected;
    }, 10000, 100, "restarted node connected");
    await waitUntil(async () => {
      const machines = await api("/api/machines");
      return machines.data.machines.some((machine) => machine.id === machineId && machine.online);
    }, 5000, 100, "restarted machine online");
    record(
      "6",
      "pass",
      `offline state reported to the bot; restarted node reconnected by itself in ${Date.now() - reconnectStarted}ms without pairing`,
    );

    // ---- Step 7: routine create, run, chat result and usage tokens ----
    await closeModal();
    await openBotPage("Routines");
    await page.waitFor(`document.body.innerText.includes('New routine for ${BOT_NAME}')`, {
      label: "routines screen",
    });
    await page.clickByText(`New routine for ${BOT_NAME}`, { exact: false });
    await page.waitFor("!!document.querySelector('[aria-label=\"Routine name\"]')", {
      label: "routine form",
    });
    await page.fillByAria("Routine name", "Rehearsal morning");
    await page.fillByAria("Routine prompt", "Report the rehearsal status.");
    await page.fillByAria("Time zone", "UTC");
    await page.clickByText("Create routine", { exact: true });
    await page.waitFor("document.body.innerText.includes('Rehearsal morning')", {
      label: "routine listed",
    });
    modelServer.queue([{ kind: "text", text: "Routine rehearsal result: all clear." }]);
    await page.clickByAria("Run Rehearsal morning now");
    await page.waitFor("document.body.innerText.includes('Finished')", {
      label: "routine finished",
      timeout: 15000,
    });
    const routines = await api("/api/routines");
    const routine = routines.data.routines.find((entry) => entry.name === "Rehearsal morning");
    assert(routine?.lastOutcome === "finished", "routine should finish");
    const routineHistory = await api(
      `/api/bots/${routine.botId}/sessions/${routine.sessionId}/messages`,
    );
    assert(
      routineHistory.data.messages.some(
        (message) => message.role === "assistant" && message.text === "Routine rehearsal result: all clear.",
      ),
      "routine result should be stored in its chat",
    );
    await closeModal();
    // The new routine chat's title must appear without reloading the page.
    await page.waitFor(
      `Array.from(document.querySelectorAll('button')).some((b) => (b.getAttribute('aria-label') || '') === ${JSON.stringify(`Open Rehearsal morning with ${BOT_NAME}`)})`,
      { label: "routine chat in sidebar" },
    );
    await page.clickByAria(`Open Rehearsal morning with ${BOT_NAME}`);
    await page.waitFor(
      "document.getElementById('thread')?.innerText.includes('Routine rehearsal result: all clear.')",
      { label: "routine result in chat" },
    );
    await openSettings();
    await page.clickByText("Usage & budget", { exact: true });
    await page.waitFor("document.body.innerText.includes('From routines:')", {
      label: "usage screen with routine tokens",
    });
    const usage = await api("/api/usage?timeZone=UTC");
    assert(
      usage.data.usage.today.routineTotalTokens > 0 &&
        usage.data.usage.today.routineRecordCount >= 1,
      "routine tokens should appear in usage",
    );
    await shot("09-routine-usage");
    await page.clickByText("Tokens", { exact: true });
    await page.fillByAria("Daily limit amount", "99000000");
    await page.clickByAria("Hard stop at the daily limit");
    await page.evaluate(
      "document.querySelector('[aria-label=\"Hard stop at the daily limit\"]')?.scrollIntoView({ block: 'center' })",
    );
    await sleep(120);
    if (SCREENSHOTS_DIR) {
      await page.setViewport(1280, 900, false);
      await page.evaluate(
        "document.querySelector('[aria-label=\"Hard stop at the daily limit\"]')?.scrollIntoView({ block: 'center' })",
      );
      await sleep(120);
      await page.screenshot(path.join(SCREENSHOTS_DIR, "09c-usage-hardstop-desktop.png"));
      await page.setViewport(390, 844, true);
      await page.evaluate(
        "document.querySelector('[aria-label=\"Hard stop at the daily limit\"]')?.scrollIntoView({ block: 'center' })",
      );
      await sleep(200);
      await page.screenshot(path.join(SCREENSHOTS_DIR, "09c-usage-hardstop-phone.png"));
      await page.setViewport(1280, 900, false);
      await sleep(120);
    }
    await page.clickByText("Save usage settings", { exact: true });
    await page.waitFor("document.body.innerText.includes('Usage settings saved.')", {
      label: "usage hard stop saved",
    });
    const usageHardStop = await api("/api/usage?timeZone=UTC");
    assert(
      usageHardStop.data.usage.settings.hardStop === true,
      "the daily hard stop switch should save",
    );
    await closeModal();
    await openBotPage("Run limits");
    await page.waitFor("document.body.innerText.includes('Save limits')", {
      label: "limits screen",
    });
    await shot("09b-limits");
    await page.fillByAria("Turn limit", "60");
    await page.clickByText("Save limits", { exact: true });
    await page.waitFor("document.body.innerText.includes('Limits saved.')", {
      label: "limits saved",
    });
    const botsAfterLimits = await api("/api/bots");
    const savedBot = botsAfterLimits.data.bots.find((bot) => bot.id === routine.botId);
    assert(savedBot?.maxTurns === 60, "the bot turn limit should save from Settings");
    await closeModal();
    await page.clickByAria(`New chat with ${BOT_NAME}`);
    await page.waitFor(
      `document.querySelector('#thread')?.getAttribute('aria-label') === ${JSON.stringify(`New chat with ${BOT_NAME}`)}`,
      { label: "new chat before retry check" },
    );
    await page.waitFor("!document.querySelector('[aria-label=\"Task progress\"]')", {
      label: "idle before retry check",
    });
    modelServer.queue([
      { kind: "error", status: 429, message: "429 Too Many Requests: fake rate limit" },
      { kind: "error", status: 503, message: "503 Service Unavailable" },
      { kind: "text", text: "Recovered after retry." },
    ]);
    await sendMessage("Retry the rehearsal check.");
    await page.waitFor("document.body.innerText.includes('Retrying…')", {
      label: "retrying run state",
      timeout: 5000,
    });
    if (SCREENSHOTS_DIR) {
      await page.setViewport(1280, 900, false);
      await page.screenshot(path.join(SCREENSHOTS_DIR, "09d-retrying-desktop.png"));
      await page.setViewport(390, 844, true);
      await page.screenshot(path.join(SCREENSHOTS_DIR, "09d-retrying-phone.png"));
      await page.setViewport(1280, 900, false);
    }
    await waitReply("Recovered after retry.", 20000);
    record("7b", "pass", "retry state shown and a transient model error recovered");
    const capped = await api(`/api/bots/${routine.botId}`, {
      method: "PATCH",
      body: { runTokenLimit: 1 },
    });
    assert(capped.status === 200, "setting a small per-run token cap should work");
    modelServer.queue([
      { kind: "toolCall", name: "current_time", args: {}, id: "call_ceiling_1" },
      { kind: "text", text: "This answer must not appear after a ceiling." },
    ]);
    await sendMessage("Hit the run ceiling.");
    await page.waitFor(
      "document.getElementById('thread')?.innerText.includes('per-run token limit (1 tokens)') && !document.querySelector('[aria-label=\"Task progress\"]')",
      { label: "run ceiling message in chat", timeout: 15000 },
    );
    assert(
      !(await threadText()).includes("This answer must not appear after a ceiling."),
      "a ceiling must end the run before the next model answer",
    );
    if (SCREENSHOTS_DIR) {
      await page.setViewport(1280, 900, false);
      await page.screenshot(path.join(SCREENSHOTS_DIR, "09e-run-ceiling-desktop.png"));
      await page.setViewport(390, 844, true);
      await page.screenshot(path.join(SCREENSHOTS_DIR, "09e-run-ceiling-phone.png"));
      await page.setViewport(1280, 900, false);
    }
    const cleared = await api(`/api/bots/${routine.botId}`, {
      method: "PATCH",
      body: { runTokenLimit: null },
    });
    assert(cleared.status === 200, "clearing the per-run token cap should work");
    record("7c", "pass", "a per-run token ceiling stopped the run with a clear chat message");
    // The capped run never asked for its queued second turn.
    modelServer.reset();
    // Give the routine chat a long title so the sidebar clamp is exercised.
    const renamed = await api(
      `/api/bots/${routine.botId}/sessions/${routine.sessionId}`,
      { method: "PATCH", body: { title: LONG_SESSION_TITLE } },
    );
    assert(renamed.status === 200, "the routine session should accept a long title");
    record(
      "7",
      "pass",
      `routine created and run; result in chat and ${usage.data.usage.today.routineTotalTokens} routine tokens on Usage`,
    );

    // ---- Step 8: connector to fake MCP server; Ask approve once and deny once ----
    await closeModal();
    await page.clickByAria(`New chat with ${BOT_NAME}`);
    await page.waitFor(
      `document.querySelector('#thread')?.getAttribute('aria-label') === ${JSON.stringify(`New chat with ${BOT_NAME}`)}`,
      { label: "connector chat open" },
    );
    await openSettings();
    await page.clickByText("Connectors", { exact: false });
    await page.waitFor("document.body.innerText.includes('Add connector')", {
      label: "connectors screen",
    });
    await page.fillByAria("Connector name", "Local notes MCP");
    await page.fillByAria("Connector address", MCP_PUBLIC_URL);
    await page.clickByText("Add connector", { exact: true });
    await page.waitFor(
      "document.body.innerText.includes('Local notes MCP') && document.body.innerText.includes('echo_note')",
      { label: "connector detail with tools", timeout: 20000 },
    );
    await page.clickByAria("Enable Local notes MCP for Sunny");
    await page.waitFor("document.body.innerText.includes('Connector on for this bot')", {
      label: "connector enabled",
    });
    await closeModal();
    // Adding and enabling the connector opened the 5-minute approval window;
    // reload so this first approval card starts closed and asks for the passkey.
    await page.goto(`${webUrl}/`);
    await page.waitFor("!!document.getElementById('composer')", { label: "connector chat" });
    mcpServer.reset();
    modelServer.queue([
      { kind: "toolCall", name: "echo_note", args: { text: "approved hello" }, id: "call_connector_1" },
      { kind: "text", text: "The connector replied." },
    ]);
    await sendMessage("Use the connector with approval.");
    await page.waitFor("document.body.innerText.includes('Approval needed')", {
      label: "approval card",
      timeout: 15000,
    });
    assert(
      await page.evaluate("document.body.innerText.includes('Needs your passkey')"),
      "a waiting card should say it needs the passkey",
    );
    // The signed-in cookie alone must not be able to allow anything.
    const waitingBot = (await api("/api/bots")).data.bots[0].id;
    const [waitingApproval] = (await api(`/api/bots/${waitingBot}/approvals?status=pending`)).data
      .approvals;
    const unproven = await page.evaluate(
      `fetch(${JSON.stringify(`/api/bots/${waitingBot}/approvals/${waitingApproval.id}`)}, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ decision: "allow_once" }),
      }).then((response) => response.status)`,
    );
    assert(unproven === 403, `an allow without a passkey should be refused, got ${unproven}`);
    assert(
      (await threadText()).includes("rehearsal-mcp.tinybots.test"),
      "approval card should show the connector host",
    );
    const waitingState = () =>
      page.evaluate(`(() => {
        const activity = document.querySelector('[aria-label="Task progress"]');
        return {
          headline: activity?.querySelector('h2')?.textContent ?? '',
          waiting: activity?.getAttribute('data-waiting-approval') ?? null,
          header: document.querySelector('header .bot small')?.textContent ?? '',
          botCount: document.querySelector('.botWaiting')?.textContent ?? '',
          sessionMark: document.querySelector('.sessionWaiting')?.textContent ?? '',
        };
      })()`);
    let waiting = await waitingState();
    assert(waiting.waiting === "true", "the activity card should be in the waiting state");
    assert(waiting.headline === "Waiting for you", `activity headline was ${waiting.headline}`);
    assert(
      waiting.header === "Approval needed",
      `header under the bot name was ${waiting.header}`,
    );
    await assertHeaderFits(390);
    await assertHeaderFits(360);
    if (SCREENSHOTS_DIR) {
      await page.screenshot(
        path.join(SCREENSHOTS_DIR, "10f-connector-approval-phone-360.png"),
      );
    }
    await page.setViewport(1280, 900, false);
    assert(waiting.botCount === "1", `the bot card counted ${waiting.botCount} waiting`);
    assert(
      waiting.sessionMark === "Approval needed",
      `session waiting mark was ${waiting.sessionMark}`,
    );
    await shot("10-connector-approval");

    // Reloading while the tool waits must restore the same state from the Hub.
    await page.goto(webUrl);
    await page.waitFor("!!document.getElementById('composer')", {
      label: "chat after reload while waiting",
      timeout: 30000,
    });
    await page.waitFor(
      `document.querySelector('[aria-label="Task progress"]')?.getAttribute('data-waiting-approval') === 'true'`,
      { label: "waiting state after reload", timeout: 15000 },
    );
    waiting = await waitingState();
    assert(waiting.headline === "Waiting for you", `reload headline was ${waiting.headline}`);
    assert(waiting.header === "Approval needed", `reload header was ${waiting.header}`);
    assert(waiting.sessionMark === "Approval needed", `reload session mark was ${waiting.sessionMark}`);
    await shot("10b-connector-approval-reload");

    // Another chat stays idle and usable while the approval waits in its own chat.
    await page.clickByAria(`New chat with ${BOT_NAME}`);
    await page.waitFor(
      `document.querySelector('#thread')?.getAttribute('aria-label') === ${JSON.stringify(`New chat with ${BOT_NAME}`)}`,
      { label: "another chat while waiting", timeout: 10000 },
    );
    assert(
      await page.evaluate(`!document.querySelector('[aria-label="Task progress"]')`),
      "another chat should stay idle while a different chat waits for approval",
    );
    assert(
      !(await threadText()).includes("Task from"),
      "another chat should not show the waiting task from a different chat",
    );
    assert(
      await page.evaluate(
        `document.querySelector('button[aria-label="Send message"]')?.disabled === false`,
      ),
      "another chat should keep its composer usable while a different chat waits",
    );
    assert(
      await page.evaluate("!!document.querySelector('.sessionWaiting')"),
      "the waiting session should stay marked while another chat is open",
    );
    await shot("10c-connector-approval-other-chat");

    await page.clickByAria(`Show all sessions for ${BOT_NAME}`);
    await page.waitFor(
      `Array.from(document.querySelectorAll('button')).some((b) => (b.getAttribute('aria-label') || '') === ${JSON.stringify(`Open ${LONG_SESSION_TITLE} with ${BOT_NAME}`)})`,
      { label: "long routine title in the sidebar", timeout: 10000 },
    );
    const rowLayout = await page.evaluate(`(() => {
      const longTitle = ${JSON.stringify(LONG_SESSION_TITLE)};
      const buttons = Array.from(document.querySelectorAll('.session'));
      const routine = buttons.find(
        (b) => (b.getAttribute('aria-label') || '') === 'Open ' + longTitle + ' with ' + ${JSON.stringify(BOT_NAME)},
      );
      const waiting = buttons.find((b) => b.querySelector('.sessionWaiting'));
      const title = waiting?.querySelector('.sessionTitle');
      const badge = waiting?.querySelector('.sessionWaiting');
      const routineTitle = routine?.querySelector('.sessionTitle');
      const lineHeight = routineTitle
        ? parseFloat(getComputedStyle(routineTitle).lineHeight)
        : 0;
      return {
        hasRoutineClock: !!routine?.querySelector('.routineMark'),
        routineLines: routineTitle ? Math.round(routineTitle.getBoundingClientRect().height / lineHeight) : 0,
        routineClamped: routineTitle ? routineTitle.scrollHeight > routineTitle.clientHeight + 1 : false,
        badgeBelowTitle:
          !!(title && badge) &&
          badge.getBoundingClientRect().top >= title.getBoundingClientRect().bottom - 1,
        badgeOwnLine:
          !!(title && badge) &&
          badge.getBoundingClientRect().left <= title.getBoundingClientRect().left + 1,
      };
    })()`);
    log(`sidebar rows: ${JSON.stringify(rowLayout)}`);
    assert(rowLayout.hasRoutineClock, "the routine session should keep its clock mark");
    assert(rowLayout.routineLines === 2, `the long title should use two lines, got ${rowLayout.routineLines}`);
    assert(rowLayout.routineClamped, "the long title should be clamped with an ellipsis");
    assert(rowLayout.badgeBelowTitle, "the waiting label should sit under the session title");
    assert(rowLayout.badgeOwnLine, "the waiting label should start its own line");
    await shot("10e-connector-approval-sidebar-rows");

    if (SCREENSHOTS_DIR) {
      // On a phone the sidebar is hidden, so the same bot and session marks
      // must be visible in the Bots and sessions sheet.
      await page.setViewport(390, 844, true);
      await page.evaluate("document.querySelector('header .bot')?.click()");
      await page.waitFor(
        "document.querySelector('.appModal')?.innerText.includes('Bots and sessions')",
        { label: "bots sheet on a phone", timeout: 10000 },
      );
      assert(
        await page.evaluate("!!document.querySelector('.appModal .sessionWaiting')"),
        "the phone bots sheet should mark the waiting session",
      );
      assert(
        await page.evaluate("!!document.querySelector('.appModal .botWaiting')"),
        "the phone bots sheet should mark the waiting bot",
      );
      await sleep(250);
      await page.screenshot(
        path.join(SCREENSHOTS_DIR, "10d-connector-approval-phone-bots.png"),
      );
      await page.setViewport(1280, 900, false);
      await closeModal();
      await sleep(150);
    }

    await page.evaluate("document.querySelector('.sessionWaiting')?.closest('button')?.click()");
    await page.waitFor(
      `document.querySelector('#thread')?.innerText.includes('Approval needed')`,
      { label: "back on the waiting approval", timeout: 10000 },
    );
    // Reloading loses the approval key, so the card asks for the passkey again.
    await page.goto(`${webUrl}/`);
    await page.waitFor("!!document.querySelector('.sessionWaiting')", {
      label: "waiting session after a reload",
      timeout: 15000,
    });
    await page.evaluate("document.querySelector('.sessionWaiting')?.closest('button')?.click()");
    await page.waitFor("document.body.innerText.includes('Needs your passkey')", {
      label: "passkey needed again after a reload",
      timeout: 15000,
    });
    await page.clickByText("Allow once", { exact: true });
    await waitReply("The connector replied.");
    await page.waitFor(
      "!document.querySelector('.botWaiting') && !document.querySelector('.sessionWaiting')",
      { label: "waiting state cleared after Allow once", timeout: 10000 },
    );
    assert((await threadText()).includes("Allowed once"), "approval card should show Allowed once");
    assert(mcpServer.calls().length === 1 && mcpServer.calls()[0].name === "echo_note", "only echo_note should run");
    assert(
      lastModelRequest()?.toolResults?.at(-1)?.content?.includes("fake-mcp-result: approved hello"),
      "approved connector tool result should reach the model",
    );

    modelServer.queue([
      { kind: "toolCall", name: "deny_me", args: {}, id: "call_connector_2" },
      { kind: "text", text: "The owner declined." },
    ]);
    await sendMessage("Use the denied connector tool.");
    await page.waitFor("document.body.innerText.includes('Approval needed')", {
      label: "second approval card",
      timeout: 15000,
    });
    await page.waitFor(
      "/No passkey needed on this .+ for [0-5]:[0-5][0-9]/.test(document.body.innerText)",
      { label: "countdown on a card inside the window", timeout: 10000 },
    );
    await shot("10g-approval-window", { bottom: true, dark: true });
    await page.clickByText("Deny", { exact: true });
    await waitReply("The owner declined.");
    assert((await threadText()).includes("Denied"), "approval card should show Denied");
    assert(mcpServer.calls().length === 1, "the denied tool must never reach the fake MCP server");
    assert(
      lastModelRequest()?.toolResults?.at(-1)?.content?.includes("owner denied permission"),
      "denied connector result should tell the model it was denied",
    );

    // The Deck's Inbox answers the same approval with the same passkey check.
    modelServer.queue([
      { kind: "toolCall", name: "echo_note", args: { text: "from the deck" }, id: "call_connector_3" },
      { kind: "text", text: "The Deck said yes." },
    ]);
    await sendMessage("Use the connector tool, and I will answer in the Deck.");
    await page.waitFor("document.body.innerText.includes('Approval needed')", {
      label: "third approval card",
      timeout: 15000,
    });
    // A reload forgets the approval window, so the Deck has to ask for the passkey.
    await page.goto(`${webUrl}/`);
    await page.waitFor("!!document.querySelector('.sessionWaiting')", {
      label: "waiting session after a second reload",
      timeout: 15000,
    });
    await page.evaluate("document.querySelector('.sessionWaiting')?.closest('button')?.click()");
    await page.clickByAria(`${BOT_NAME}’s Deck`);
    await page.waitFor(
      "document.querySelector('.dkAsk')?.innerText.includes('Needs your passkey')",
      { label: "the approval in the Deck's Inbox", timeout: 15000 },
    );
    await shot("10h-deck-inbox-approval");
    await shot("10i-deck-inbox-approval-dark", { dark: true });
    await page.clickByText("Allow once", { exact: true });
    await page.waitFor("document.querySelector('.dkDone')?.innerText.includes('Allowed once')", {
      label: "the Deck's receipt",
      timeout: 15000,
    });
    await waitUntil(() => mcpServer.calls().length === 2, 10000, 100, "the call allowed in the Deck");
    const deckBot = (await api("/api/bots")).data.bots.find(({ name }) => name === BOT_NAME);
    assert(
      (await api(`/api/bots/${deckBot.id}/inbox`)).data.items.length === 0,
      "the Inbox should be empty after the answer",
    );
    await page.goto(`${webUrl}/`);
    await page.waitFor("!!document.getElementById('composer')", { label: "back in the chat" });
    record(
      "8",
      "pass",
      "fake local MCP connector tested, enabled with Ask; approve once ran in the chat and from the Deck with a passkey, deny did not",
    );

    // ---- Step 9: export and open the zip ----
    await openSettings();
    await page.clickByText("Data & export", { exact: true });
    await page.waitFor("!!document.querySelector('a.exportDownload')", { label: "export screen" });
    await shot("11-export");
    await page.send(
      "Page.setDownloadBehavior",
      { behavior: "allow", downloadPath: downloadsDir },
      page.sessionId,
    );
    await page.clickByText("Download export", { exact: false });
    const downloadedZip = await waitUntil(() => {
      const files = fs.readdirSync(downloadsDir).filter((file) => file.endsWith(".zip"));
      return files.length > 0 ? path.join(downloadsDir, files[0]) : null;
    }, 10000, 100, "export download");
    const zip = readZip(fs.readFileSync(downloadedZip));
    for (const required of [
      "README.txt",
      "bots.json",
      "memories.json",
      "routines.json",
      "machine-notes.json",
    ]) {
      assert(zip.has(required), `export should contain ${required}`);
    }
    const chatEntries = zip.names.filter((name) => name.startsWith("chats/"));
    assert(chatEntries.length > 0, "export should contain chat files");
    assert(zip.text("memories.json").includes(MEMORY_TEXT), "export should include the saved memory");
    assert(zip.text("routines.json").includes("Rehearsal morning"), "export should include the routine");
    const allExportText = zip.entries.map((entry) => entry.bytes.toString("utf8")).join("\n");
    assert(!allExportText.includes("rehearsal-session-"), "export must not contain secrets");
    assert(!allExportText.includes("Rehearsal phone"), "export must not contain device data");
    assert(!allExportText.includes("rehearsal-setup-code"), "export must not contain the setup code");
    record(
      "9",
      "pass",
      `export downloaded (${zip.entries.length} files) and opened; chats, memories, routines present and secrets/devices absent`,
    );

    // ---- Step 10: unpair the computer ----
    await closeModal();
    await openComputersApp();
    await page.waitFor(`document.body.innerText.includes(${JSON.stringify(MACHINE_NAME)})`, {
      label: "computer listed for unpair",
    });
    await page.clickAriaByPrefix(`${MACHINE_NAME},`);
    await page.waitFor("document.body.innerText.includes('Remove computer')", {
      label: "machine detail",
    });
    await page.clickByText("Remove computer", { exact: true });
    await waitUntil(async () => {
      const machines = await api("/api/machines");
      return machines.data.machines.length === 0;
    }, 10000, 100, "machine removed from Hub");
    await waitUntil(async () => {
      const snapshot = await node.call("snapshot");
      return snapshot.snapshot.paired === false && snapshot.snapshot.connected === false;
    }, 5000, 100, "node revoked locally");
    await waitUntil(
      () => !fs.existsSync(path.join(configDir, "credentials.json")) &&
        !fs.existsSync(path.join(configDir, "node.key")),
      5000,
      50,
      "local pairing files removed",
    );
    const localUnpair = await node.call("unpair");
    assert(
      localUnpair.snapshot.paired === false && localUnpair.snapshot.connected === false,
      "local unpair should leave the node unpaired",
    );
    await closeModal();
    await openComputersApp();
    await page.waitFor("document.body.innerText.includes('Add computer')", {
      label: "computers screen with no paired computer",
    });
    await shot("12-unpaired");
    record("10", "pass", "computer removed in web app; node revoked itself and deleted local credentials/key");
    await node.quit();
    node = null;

    // ---- Step 11: add a passkey, sign out, and sign back in with it ----
    await openSettings();
    await page.clickByText("Sign-in & security", { exact: true });
    await page.waitFor("document.body.innerText.includes('Passkeys')", {
      label: "devices passkeys section",
    });
    assert(
      await page.evaluate(
        "document.body.innerText.includes('Your passkey signs you in and says yes to your bots.')",
      ),
      "the passkeys section explains what passkeys are for",
    );
    // Like plugging in a security key; the built-in one already has a passkey.
    await addAuthenticator("usb");
    await page.fillByAria("Passkey name", "Rehearsal passkey");
    await page.clickByText("Add passkey", { exact: true });
    // A second passkey needs the first one to say yes.
    await page.waitFor(
      "document.body.innerText.includes('Confirm with a passkey you have')",
      { label: "second passkey waits for the first", timeout: 15000 },
    );
    await page.clickByText("Confirm with a passkey you have", { exact: true });
    await page.waitFor("document.body.innerText.includes('Passkey added.')", {
      label: "passkey added",
    });
    assert(
      await page.evaluate(
        "document.body.innerText.includes('It also works on devices that share your passkey manager.')",
      ),
      "the added message should mention keychain/passkey-manager sync",
    );
    assert(
      await page.evaluate("document.body.innerText.includes('Rehearsal passkey')"),
      "the added passkey should be listed with its name",
    );
    assert(
      await page.evaluate(
        "document.body.innerText.includes('Removing a passkey does not sign out devices that used it. Removing another device asks for a passkey too, and can remove the passkeys it added.')",
      ),
      "the passkeys section should explain passkey removal and that removing a device can remove its passkeys",
    );
    await shot("13-passkeys");
    if (SCREENSHOTS_DIR) {
      await page.send(
        "Emulation.setEmulatedMedia",
        { features: [{ name: "prefers-color-scheme", value: "dark" }] },
        page.sessionId,
      );
      await sleep(200);
      await page.screenshot(path.join(SCREENSHOTS_DIR, "13-passkeys-dark-desktop.png"));
      await page.send(
        "Emulation.setEmulatedMedia",
        { features: [{ name: "prefers-color-scheme", value: "light" }] },
        page.sessionId,
      );
    }
    const passkeysBeforeSignOut = await api("/api/auth/passkeys");
    assert(
      passkeysBeforeSignOut.data.passkeys.length === 2 &&
        passkeysBeforeSignOut.data.passkeys[1].name === "Rehearsal passkey",
      "the Hub should list the first passkey and the added one by name",
    );
    // How often this device asks is itself a passkey change.
    await page.evaluate(
      "Array.from(document.querySelectorAll('.radioRow')).find((row) => row.innerText.includes('Every time'))?.click()",
    );
    await waitUntil(async () => {
      const current = await api("/api/auth/passkeys");
      return current.data.device?.approvalWindowMinutes === 0;
    }, 15000, 200, "approval setting saved after a passkey check");

    await page.clickByText("Sign out", { exact: true });
    await page.waitFor(
      "document.body.innerText.includes('This device added these passkeys') && document.body.innerText.includes('Sign out only')",
      { label: "sign-out passkey question", timeout: 10000 },
    );
    await page.clickByText("Sign out only", { exact: true });
    await page.waitFor("document.body.innerText.includes('Sign in to tinybots')", {
      label: "sign-in page after logout",
    });
    await page.waitFor(
      "Array.from(document.querySelectorAll('button')).some((b) => b.innerText.trim() === 'Sign in with passkey' && !b.disabled)",
      { label: "passkey sign-in button", timeout: 15000 },
    );
    await shot("14-passkey-signin");
    if (SCREENSHOTS_DIR) {
      await page.send(
        "Emulation.setEmulatedMedia",
        { features: [{ name: "prefers-color-scheme", value: "dark" }] },
        page.sessionId,
      );
      await sleep(200);
      await page.screenshot(path.join(SCREENSHOTS_DIR, "14-passkey-signin-dark-desktop.png"));
      await page.send(
        "Emulation.setEmulatedMedia",
        { features: [{ name: "prefers-color-scheme", value: "light" }] },
        page.sessionId,
      );
    }

    // A browser without WebAuthn gets an explanation, not a dead button.
    const unsupportedPage = await chrome.newPage({ width: 1280, height: 900 });
    await unsupportedPage.send(
      "Page.addScriptToEvaluateOnNewDocument",
      { source: "delete window.PublicKeyCredential; delete window.CredentialsContainer;" },
      unsupportedPage.sessionId,
    );
    await unsupportedPage.goto(`${webUrl}/`);
    await unsupportedPage.waitFor(
      "document.body.innerText.includes('This browser can’t use passkeys.')",
      { label: "unsupported browser explanation" },
    );
    if (SCREENSHOTS_DIR) {
      await unsupportedPage.screenshot(
        path.join(SCREENSHOTS_DIR, "15-passkeys-unsupported-desktop.png"),
      );
    }

    await page.clickByText("Sign in with passkey", { exact: true });
    await page.waitFor(
      "!!document.getElementById('composer') && !document.body.innerText.includes('Sign in to tinybots')",
      { label: "signed in with passkey", timeout: 20000 },
    );
    await refreshCookie();
    await shot("16-passkey-signed-in");
    const devicesAfterPasskey = await api("/api/auth/devices");
    const passkeyDevice = devicesAfterPasskey.data.devices.find(
      (device) =>
        device.current && /^(Chrome|Chromium) on (Mac|Linux|Windows)$/.test(device.label),
    );
    assert(
      passkeyDevice,
      `passkey sign-in should create a device row with a short browser label, got ${devicesAfterPasskey.data.devices.map((device) => device.label).join(", ")}`,
    );
    const passkeysAfterSignIn = await api("/api/auth/passkeys");
    assert(
      passkeysAfterSignIn.data.passkeys.some((passkey) => passkey.lastUsedAt !== null),
      "using a passkey should record its last-used time",
    );

    // Every signed-in device hears about passkey changes, this new one too.
    const noticeTitle = "document.querySelector('.passkeyNotice b')?.innerText ?? ''";
    await page.waitFor(`${noticeTitle}.startsWith('Passkey added')`, {
      label: "notice about the added passkey",
    });
    await shot("16b-passkey-notice", { dark: true });
    await openSettings();
    await page.clickByText("Sign-in & security", { exact: false });
    await page.waitFor(
      "Array.from(document.querySelectorAll('.item')).some((item) => item.querySelector('b')?.innerText === 'Rehearsal passkey' && !!item.querySelector('.links button'))",
      { label: "passkeys to remove one from" },
    );
    await page.evaluate(
      "Array.from(document.querySelectorAll('.item')).find((item) => item.querySelector('b')?.innerText === 'Rehearsal passkey')?.querySelector('.links button')?.click()",
    );
    await page.waitFor("document.body.innerText.includes('Remove this passkey?')", {
      label: "passkey removal question",
    });
    await page.clickByText("Remove passkey", { exact: true });
    await waitUntil(async () => {
      const listed = await api("/api/auth/passkeys");
      return listed.data.passkeys.length === 1;
    }, 15000, 200, "passkey removed after a check");
    await closeModal();
    await page.waitFor(`${noticeTitle}.startsWith('Passkey removed')`, {
      label: "notice about the removed passkey",
    });
    const removedNotice = (await api("/api/auth/passkeys")).data.notices[0];
    const unchecked = await page.evaluate(`fetch('/api/auth/passkey-changes', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ change: { kind: 'undo', noticeId: ${JSON.stringify(removedNotice.id)}, passkeyIds: [], deviceIds: [] } }),
    }).then((response) => response.status)`);
    assert(unchecked === 403, `an undo without a passkey should be refused, got ${unchecked}`);
    await page.clickByText("Undo", { exact: true });
    await page.waitFor(`${noticeTitle}.startsWith('Passkey is back')`, {
      label: "passkey restored by Undo",
      timeout: 15000,
    });
    const restored = (await api("/api/auth/passkeys")).data.passkeys;
    assert(
      restored.length === 2 && restored.some((passkey) => passkey.name === "Rehearsal passkey"),
      "Undo should bring the removed passkey back",
    );
    await shot("16c-passkey-restored");
    // Taking a passkey away names everything first, and Cancel changes nothing.
    await page.clickByText("Undo", { exact: true });
    await page.waitFor(
      "document.querySelector('[aria-label=\"Passkeys to remove\"]')?.innerText.trim() === 'Rehearsal passkey'",
      { label: "what an undo would remove" },
    );
    await shot("16d-passkey-undo-list");
    await page.clickByText("Cancel", { exact: true });
    assert(
      (await api("/api/auth/passkeys")).data.passkeys.length === 2,
      "looking at the list should change nothing",
    );
    for (let left = 5; left > 0 && (await page.evaluate(noticeTitle)); left -= 1) {
      const title = await page.evaluate("document.querySelector('.passkeyNotice')?.innerText");
      await page.clickByText("Dismiss", { exact: true });
      await page.waitFor(
        `document.querySelector('.passkeyNotice')?.innerText !== ${JSON.stringify(title)}`,
        { label: "notice dismissed" },
      );
    }
    assert(!(await page.evaluate(noticeTitle)), "dismissed notices should stay away");
    record(
      "11",
      "pass",
      "second passkey added with Chrome's virtual authenticator only after the first confirmed it, and the approval setting changed with a passkey check; sign out then passkey sign-in created a normal device row and cookie; unsupported browser showed an explanation; the new device was told about the added passkey, and a removed one came back through Undo only with a passkey check",
    );

    await captureNotificationStates();

    // ---- Step 12: browser sign-in for a remote connector ----
    const oauthConnectorUrl = `${MCP_PUBLIC_ORIGIN}/oauth-mcp`;
    const oauthHost = new URL(oauthConnectorUrl).host;
    await openSettings();
    await page.clickByText("Connectors", { exact: false });
    await page.waitFor("document.body.innerText.includes('Add connector')", {
      label: "connectors screen for sign-in",
    });
    await page.fillByAria("Connector name", "OAuth notes");
    await page.fillByAria("Connector address", oauthConnectorUrl);
    await page.clickByText("Add connector", { exact: true });
    const signInPrefix = "Sign in to rehearsal-mcp.tinybots.";
    await page.waitFor(
      `document.body.innerText.includes(${JSON.stringify(signInPrefix)})`,
      { label: "sign-in button", timeout: 20000 },
    );
    await shot("17-connector-sign-in");

    await page.clickByText(signInPrefix, { exact: false });
    await page.waitFor(
      "document.body.innerText.includes('Sign in to tinybots') && document.body.innerText.includes('Approve')",
      { label: "service sign-in page", timeout: 20000 },
    );
    await page.clickByText("Approve", { exact: true });
    await page.waitFor(
      "document.body.innerText.includes('oauth_note') && document.body.innerText.includes('Sign out')",
      { label: "connector ready after sign-in", timeout: 25000 },
    );
    await shot("18-connector-ready");

    // The owner revokes access at the service, then checks the connection.
    oauthState.revoked = true;
    await page.clickByText("Edit connection", { exact: true });
    await page.clickByText("Test and refresh tools", { exact: false });
    await sleep(800);
    await page.clickByText("Cancel", { exact: true });
    await page.waitFor(
      `document.body.innerText.includes("Sign in again") && document.body.innerText.includes(${JSON.stringify(oauthHost)})`,
      { label: "sign in again state", timeout: 20000 },
    );
    await waitToastGone();
    await shot("19-connector-sign-in-again");

    await page.clickByText("Sign in again", { exact: true });
    await page.waitFor("document.body.innerText.includes('Cancel')", {
      label: "service sign-in page for cancel",
      timeout: 20000,
    });
    await page.clickByText("Cancel", { exact: true });
    await page.waitFor("document.body.innerText.includes('Sign-in was cancelled.')", {
      label: "cancelled sign-in message",
      timeout: 20000,
    });
    await shot("20-connector-cancelled");

    await closeModal();
    await openSettings();
    await page.clickByText("Connectors", { exact: false });
    await page.waitFor("document.body.innerText.includes('Add connector')", {
      label: "connectors screen for unsupported service",
    });
    await page.fillByAria("Connector name", "Unsupported service");
    await page.fillByAria("Connector address", `${MCP_PUBLIC_ORIGIN}/oauth-unsupported`);
    await page.clickByText("Add connector", { exact: true });
    await page.waitFor("document.body.innerText.includes('This service is not supported yet.')", {
      label: "unsupported service message",
      timeout: 20000,
    });
    await waitToastGone();
    await shot("21-connector-not-supported");
    record(
      "12",
      "pass",
      "connector sign-in opened the service page in the same tab, returned Ready with tools, showed Sign in again after access expired, returned cleanly from Cancel, and said plainly when a service is not supported",
    );

    if (LIVE_CONNECTORS) {
      if (LIVE_SCREENSHOTS_DIR) fs.mkdirSync(LIVE_SCREENSHOTS_DIR, { recursive: true });
      const bots = await api("/api/bots");
      assert(
        bots.status === 200 && Array.isArray(bots.data.bots) && bots.data.bots.length > 0,
        "live check needs the rehearsal bot",
      );
      const botId = bots.data.bots[0].id;

      async function accessChangeProof(change) {
        const result = await page.evaluate(`(async () => {
          const toBuf = (b64u) => {
            const pad = '='.repeat((4 - (b64u.length % 4)) % 4);
            const raw = atob((b64u + pad).replace(/-/g, '+').replace(/_/g, '/'));
            return Uint8Array.from(raw, (c) => c.charCodeAt(0));
          };
          const toB64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)))
            .replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
          const begunRes = await fetch('/api/auth/access-changes/options', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ change: ${JSON.stringify(change)} }),
          });
          const begun = await begunRes.json();
          if (!begunRes.ok) throw new Error('access-changes/options failed: ' + JSON.stringify(begun));
          if (begun.mode === 'free') return null;
          if (begun.mode !== 'passkey') throw new Error('unexpected mode: ' + begun.mode);
          const opts = begun.options;
          const cred = await navigator.credentials.get({
            publicKey: {
              challenge: toBuf(opts.challenge),
              rpId: opts.rpId,
              timeout: opts.timeout,
              userVerification: opts.userVerification,
              allowCredentials: (opts.allowCredentials || []).map((c) => ({
                id: toBuf(c.id),
                type: c.type,
                transports: c.transports,
              })),
            },
          });
          return {
            type: 'passkey',
            response: {
              id: cred.id,
              rawId: toB64u(cred.rawId),
              type: cred.type,
              authenticatorAttachment: cred.authenticatorAttachment,
              response: {
                clientDataJSON: toB64u(cred.response.clientDataJSON),
                authenticatorData: toB64u(cred.response.authenticatorData),
                signature: toB64u(cred.response.signature),
                userHandle: cred.response.userHandle ? toB64u(cred.response.userHandle) : null,
              },
              clientExtensionResults: cred.getClientExtensionResults(),
            },
          };
        })()`);
        return result;
      }

      async function liveAddConnector(server) {
        const body = { name: server.name, url: server.url, authKind: "none" };
        const proof = await accessChangeProof({ kind: "connector-create", ...body });
        const response = await api("/api/connectors", {
          method: "POST",
          body: proof ? { ...body, proof } : body,
        });
        assert(
          response.status === 201,
          `add ${server.name} failed: ${response.status} ${JSON.stringify(response.data)}`,
        );
        return response.data.connector;
      }

      async function liveTestConnector(connector) {
        const response = await api(`/api/connectors/${connector.id}/test`, { method: "POST" });
        assert(
          response.status === 200,
          `test ${connector.name} failed: ${response.status} ${JSON.stringify(response.data)}`,
        );
        return response.data.connector;
      }

      async function liveEnableConnector(connector) {
        const proof = await accessChangeProof({
          kind: "connector-bot-enable",
          connectorId: connector.id,
          botId,
        });
        const response = await api(`/api/connectors/${connector.id}/bots/${botId}`, {
          method: "PUT",
          body: proof ? { enabled: true, proof } : { enabled: true },
        });
        assert(
          response.status === 200,
          `enable ${connector.name} failed: ${response.status} ${JSON.stringify(response.data)}`,
        );
        return response.data.connector;
      }

      function toolStats(connector) {
        const sizes = connector.tools.map((tool) =>
          Buffer.byteLength(JSON.stringify(tool.inputSchema)),
        );
        return {
          count: connector.tools.length,
          maxBytes: sizes.length > 0 ? Math.max(...sizes) : 0,
          names: connector.tools.map((tool) => tool.name),
          readonly: connector.tools.filter((tool) => tool.readonly).length,
        };
      }

      // Public servers are reached from the rehearsal Worker itself, not from a
      // test double. This small probe only records what the vendor returns.
      for (const server of LIVE_MCP_SERVERS) {
        const response = await fetch(server.url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2025-03-26",
              capabilities: {},
              clientInfo: { name: "tinybots-rehearsal", version: "0.1.0" },
            },
          }),
        });
        assert(response.status === 200, `${server.name} initialize returned HTTP ${response.status}`);
        const contentType = response.headers.get("content-type") ?? "";
        const sessionId = response.headers.get("mcp-session-id");
        const body = await response.text();
        const version = body.match(/"protocolVersion"\s*:\s*"([^"]+)"/)?.[1] ?? "unknown";
        record(
          "L1",
          "pass",
          `${server.name}: initialize HTTP 200, protocol ${version}, ${contentType.includes("text/event-stream") ? "event-stream" : "JSON"} reply, session id ${sessionId ?? "none"}`,
        );
      }

      // Add one connector through the owner UI. The other is added through the
      // same API the UI calls, so both paths are exercised.
      await openSettings();
      await page.clickByText("Connectors", { exact: false });
      await page.waitFor("document.body.innerText.includes('Add connector')", {
        label: "connectors screen for live check",
      });
      await page.fillByAria("Connector name", LIVE_MCP_SERVERS[0].name);
      await page.fillByAria("Connector address", LIVE_MCP_SERVERS[0].url);
      await page.clickByText("Add connector", { exact: true });
      await page.waitFor(
        `document.body.innerText.includes(${JSON.stringify(LIVE_MCP_SERVERS[0].tool)})`,
        { label: `${LIVE_MCP_SERVERS[0].name} tools listed`, timeout: 60000 },
      );
      const listed = await api("/api/connectors");
      assert(listed.status === 200, "connector list unavailable after UI add");
      const deepwiki = listed.data.connectors.find(
        (entry) => entry.name === LIVE_MCP_SERVERS[0].name,
      );
      assert(deepwiki && deepwiki.status === "ready", "DeepWiki connector should be ready");
      const deepwikiStats = toolStats(deepwiki);
      assert(
        deepwikiStats.names.includes(LIVE_MCP_SERVERS[0].tool),
        `DeepWiki tool list should include ${LIVE_MCP_SERVERS[0].tool}`,
      );
      await page.clickByAria(`Enable ${deepwiki.name} for ${BOT_NAME}`);
      await page.waitFor("document.body.innerText.includes('Connector on for this bot')", {
        label: "live DeepWiki connector enabled",
      });

      const cloudflare = await liveTestConnector(await liveAddConnector(LIVE_MCP_SERVERS[1]));
      await liveEnableConnector(cloudflare);
      const cloudflareReady = (await api(`/api/connectors/${cloudflare.id}`)).data.connector;
      const cloudflareStats = toolStats(cloudflareReady);
      assert(
        cloudflareReady.status === "ready" &&
          cloudflareStats.names.includes(LIVE_MCP_SERVERS[1].tool),
        `Cloudflare docs tool list should include ${LIVE_MCP_SERVERS[1].tool}`,
      );
      record(
        "L2",
        "pass",
        `DeepWiki ready with ${deepwikiStats.count} tools (${deepwikiStats.readonly} read-only, largest schema ${deepwikiStats.maxBytes} B, no paging cursor); Cloudflare docs ready with ${cloudflareStats.count} tools (${cloudflareStats.readonly} read-only, largest schema ${cloudflareStats.maxBytes} B, no paging cursor)`,
      );

      await closeModal();
      await page.clickByAria(`New chat with ${BOT_NAME}`);
      await page.waitFor(
        `document.querySelector('#thread')?.getAttribute('aria-label') === ${JSON.stringify(`New chat with ${BOT_NAME}`)}`,
        { label: "live connector chat" },
      );
      modelServer.queue([{ kind: "text", text: "Live connector tools are present." }]);
      await sendMessage("Check which connector tools you have.");
      await waitReply("Live connector tools are present.");
      const offered = lastModelRequest()?.toolNames ?? [];
      for (const server of LIVE_MCP_SERVERS) {
        assert(
          offered.includes(server.tool),
          `${server.tool} should be offered to the model, got ${offered.join(", ")}`,
        );
      }

      // A read-only call, approved once.
      modelServer.queue([
        {
          kind: "toolCall",
          name: LIVE_MCP_SERVERS[0].tool,
          args: { repoName: "cloudflare/workers-sdk" },
          id: "call_live_deepwiki_1",
        },
        { kind: "echoLastToolResult", prefix: "", suffix: "\n\nDeepWiki result received." },
      ]);
      await sendMessage("Use the DeepWiki connector with approval.");
      await page.waitFor("document.body.innerText.includes('Approval needed')", {
        label: "DeepWiki approval card",
        timeout: 20000,
      });
      const approvalText = await threadText();
      assert(
        approvalText.includes("mcp.deepwiki.com"),
        "approval card should show the DeepWiki host",
      );
      assert(
        approvalText.includes(LIVE_MCP_SERVERS[0].tool),
        "approval card should show the DeepWiki tool name",
      );
      await liveShot("live-deepwiki-approval");
      await page.clickByText("Allow once", { exact: true });
      await waitReply("DeepWiki result received.", 60000);
      assert((await threadText()).includes("Allowed once"), "approval should show Allowed once");
      assert(
        (await threadText()).includes("Available pages for cloudflare/workers-sdk"),
        "the real DeepWiki result should appear in chat",
      );
      const deepwikiResult = lastModelRequest()?.toolResults?.at(-1)?.content ?? "";
      assert(
        deepwikiResult.includes("Available pages for cloudflare/workers-sdk"),
        "the real DeepWiki result should reach the model",
      );
      await liveShot("live-deepwiki-result", { bottom: true });
      record(
        "L3",
        "pass",
        "DeepWiki read_wiki_structure approved once; real result shown in chat and handed to the model",
      );

      // Approval refused: the tool must not run.
      modelServer.queue([
        {
          kind: "toolCall",
          name: LIVE_MCP_SERVERS[0].tool,
          args: { repoName: "facebook/react" },
          id: "call_live_deepwiki_2",
        },
        { kind: "echoLastToolResult", prefix: "", suffix: "\n\nDeepWiki denial received." },
      ]);
      await sendMessage("Try another DeepWiki read, which I will deny.");
      await page.waitFor("document.body.innerText.includes('Approval needed')", {
        label: "second DeepWiki approval card",
        timeout: 20000,
      });
      await page.clickByText("Deny", { exact: true });
      await waitReply("DeepWiki denial received.", 20000);
      assert((await threadText()).includes("Denied"), "approval should show Denied");
      const deniedResult = lastModelRequest()?.toolResults?.at(-1)?.content ?? "";
      assert(
        deniedResult.includes("owner denied permission"),
        "a refused approval should tell the model the tool did not run",
      );
      record("L4", "pass", "DeepWiki approval refused; the tool did not run and the model was told so");

      // A real tool error result (MCP isError), still approved.
      modelServer.queue([
        {
          kind: "toolCall",
          name: LIVE_MCP_SERVERS[0].tool,
          args: { repoName: "" },
          id: "call_live_deepwiki_3",
        },
        { kind: "echoLastToolResult", prefix: "", suffix: "\n\nDeepWiki error received." },
      ]);
      await sendMessage("Ask DeepWiki about an empty repository name.");
      await page.waitFor("document.body.innerText.includes('Approval needed')", {
        label: "DeepWiki error approval card",
        timeout: 20000,
      });
      await page.clickByText("Allow once", { exact: true });
      await waitReply("DeepWiki error received.", 20000);
      assert(
        (await threadText()).includes("Invalid repoName"),
        "the real DeepWiki tool error should appear in chat",
      );
      const errorResult = lastModelRequest()?.toolResults?.at(-1)?.content ?? "";
      assert(
        errorResult.includes("Invalid repoName"),
        "the real DeepWiki tool error should reach the model",
      );
      record("L5", "pass", "DeepWiki returned a real tool error; chat and model both received it");

      // A read-only call to the second real server, approved once.
      modelServer.queue([
        {
          kind: "toolCall",
          name: LIVE_MCP_SERVERS[1].tool,
          args: { query: "cloudflare/workers-sdk" },
          id: "call_live_cloudflare_1",
        },
        { kind: "echoLastToolResult", prefix: "", suffix: "\n\nCloudflare docs result received." },
      ]);
      await sendMessage("Search the Cloudflare docs for cloudflare/workers-sdk with approval.");
      await page.waitFor("document.body.innerText.includes('Approval needed')", {
        label: "Cloudflare approval card",
        timeout: 20000,
      });
      const cloudflareApprovalText = await threadText();
      assert(
        cloudflareApprovalText.includes("docs.mcp.cloudflare.com"),
        "approval card should show the Cloudflare docs host",
      );
      await page.clickByText("Allow once", { exact: true });
      await waitReply("Cloudflare docs result received.", 90000);
      const cloudflareResult = lastModelRequest()?.toolResults?.at(-1)?.content ?? "";
      assert(
        cloudflareResult.includes("developers.cloudflare.com"),
        "the real Cloudflare docs result should reach the model",
      );
      assert(
        (await threadText()).includes("developers.cloudflare.com"),
        "the real Cloudflare docs result should appear in chat",
      );
      record(
        "L6",
        "pass",
        "Cloudflare docs search_cloudflare_documentation approved once; real result shown in chat and handed to the model",
      );

      // A large real result is bounded before it reaches the model.
      modelServer.queue([
        {
          kind: "toolCall",
          name: "read_wiki_contents",
          args: { repoName: "cloudflare/workers-sdk" },
          id: "call_live_deepwiki_large",
        },
        {
          kind: "echoLastToolSnippet",
          maxChars: 240,
          prefix: "",
          suffix: "\n\nLarge DeepWiki result received.",
        },
      ]);
      await sendMessage("Read the full DeepWiki contents with approval.");
      await page.waitFor("document.body.innerText.includes('Approval needed')", {
        label: "large DeepWiki approval card",
        timeout: 20000,
      });
      await page.clickByText("Allow once", { exact: true });
      await waitReply("Large DeepWiki result received.", 90000);
      const largeResult = lastModelRequest()?.toolResults?.at(-1)?.content ?? "";
      log(
        `live large result: ${Buffer.byteLength(largeResult)} bytes; starts ${JSON.stringify(largeResult.slice(0, 160))}; ends ${JSON.stringify(largeResult.slice(-160))}`,
      );
      assert(
        largeResult.includes("[Output truncated.]"),
        "a result over 64 KB should be truncated before the model",
      );
      assert(
        Buffer.byteLength(largeResult) < 70 * 1024,
        `truncated result should stay bounded, got ${Buffer.byteLength(largeResult)} bytes`,
      );
      assert(
        (await threadText()).includes("Large DeepWiki result received."),
        "the assistant should still answer after a large result",
      );
      record(
        "L7",
        "pass",
        `DeepWiki read_wiki_contents returned a large real result; the model received ${Buffer.byteLength(largeResult)} bytes with the truncation marker`,
      );

      // Restart the local Worker (which restarts its Durable Objects) and make
      // another real connector call from the signed-in page.
      await stopCloudDev();
      await startCloudDev();
      await page.goto(webUrl);
      await page.waitFor("!!document.getElementById('composer')", {
        label: "signed in after Worker restart",
        timeout: 30000,
      });
      await refreshCookie();
      await page.clickByAria(`New chat with ${BOT_NAME}`);
      await page.waitFor(
        `document.querySelector('#thread')?.getAttribute('aria-label') === ${JSON.stringify(`New chat with ${BOT_NAME}`)}`,
        { label: "chat after Worker restart" },
      );
      modelServer.queue([
        {
          kind: "toolCall",
          name: LIVE_MCP_SERVERS[0].tool,
          args: { repoName: "cloudflare/workers-sdk" },
          id: "call_live_after_restart",
        },
        {
          kind: "echoLastToolResult",
          prefix: "",
          suffix: "\n\nAfter restart result received.",
        },
      ]);
      await sendMessage("Use DeepWiki again after the restart.");
      await page.waitFor("document.body.innerText.includes('Approval needed')", {
        label: "approval after Worker restart",
        timeout: 20000,
      });
      await page.clickByText("Allow once", { exact: true });
      await waitReply("After restart result received.", 60000);
      assert(
        (await threadText()).includes("Available pages for cloudflare/workers-sdk"),
        "the connector should still work after the Bot object restarted",
      );
      assert(
        (lastModelRequest()?.toolResults?.at(-1)?.content ?? "").includes(
          "Available pages for cloudflare/workers-sdk",
        ),
        "the restarted Bot should hand the real result to the model",
      );
      record(
        "L8",
        "pass",
        "after restarting the Worker (and its Bot object) the saved connector still listed and called DeepWiki",
      );

      // Public address rules reject bad addresses before any network call.
      for (const [url, expected] of [
        ["http://mcp.deepwiki.com/mcp", "HTTPS"],
        ["https://127.0.0.1/mcp", "public HTTPS address"],
        ["https://mcp.deepwiki.com/mcp#fragment", "fragment"],
      ]) {
        const response = await api("/api/connectors", {
          method: "POST",
          body: { name: "Rejected address", url, authKind: "none" },
        });
        const message = JSON.stringify(response.data);
        assert(response.status === 400, `${url} should be rejected, got ${response.status}`);
        assert(
          message.includes(expected),
          `${url} should be rejected with "${expected}", got ${message}`,
        );
      }
      record("L9", "pass", "bad addresses (plain HTTP, loopback, fragment) were rejected before any call");

      // Removing the connectors takes their tools away from the model.
      for (const connector of [deepwiki, cloudflare]) {
        const response = await api(`/api/connectors/${connector.id}`, { method: "DELETE" });
        assert(response.status === 200, `remove ${connector.name} failed: ${response.status}`);
      }
      const remaining = await api("/api/connectors");
      assert(
        remaining.status === 200 &&
          !remaining.data.connectors.some((entry) =>
            LIVE_MCP_SERVERS.some((server) => server.name === entry.name),
          ),
        "removed live connectors should be gone from the Hub",
      );
      modelServer.queue([{ kind: "text", text: "Live connectors removed." }]);
      await sendMessage("Check the connector tools again.");
      await waitReply("Live connectors removed.");
      const afterRemoval = lastModelRequest()?.toolNames ?? [];
      for (const server of LIVE_MCP_SERVERS) {
        assert(
          !afterRemoval.includes(server.tool),
          `${server.tool} should be gone after removing its connector`,
        );
      }
      record("L10", "pass", "both live connectors were removed; their tools left the model tool list");
    }

    // ---- Step 13: invited devices, and starting again with a reset link ----
    async function joinByInvite(label) {
      const invite = await api("/api/auth/invites", { method: "POST", body: {} });
      assert(invite.status === 201 || invite.status === 200, `invite failed: ${invite.status}`);
      const response = await fetch(`${webUrl}/api/auth/invite`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: webUrl },
        body: JSON.stringify({ code: invite.data.code, label }),
      });
      assert(response.status === 200, `joining by invite failed: ${response.status}`);
      const own = response.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
      const { device } = await response.json();
      const status = async () =>
        (await fetch(`${webUrl}/api/auth/me`, { headers: { cookie: own } })).status;
      return { id: device.id, status };
    }
    await page.goto(webUrl);
    await page.waitFor("!!document.getElementById('composer')", { label: "app before invites" });
    const spare = await joinByInvite("Old tablet");
    const helper = await joinByInvite("New phone");
    await page.waitFor(`${noticeTitle}.startsWith('2 new devices signed in')`, {
      label: "one notice for both invited devices",
    });
    assert(
      await page.evaluate(
        "!document.querySelector('.passkeyNotice').innerText.includes('Undo')",
      ),
      "a sign-in by invite has no Undo",
    );
    await shot("22-invite-notice", { dark: true });
    const uncheckedRemoval = await api(`/api/auth/devices/${spare.id}`, { method: "DELETE" });
    assert(
      uncheckedRemoval.status === 403 && (await spare.status()) === 200,
      `removing a device without a passkey should be refused, got ${uncheckedRemoval.status}`,
    );
    await page.clickByText("Check devices and passkeys", { exact: true });
    await page.waitFor("document.body.innerText.includes('Old tablet')", {
      label: "devices to remove one from",
    });
    await page.evaluate(
      "Array.from(document.querySelectorAll('.item')).find((item) => item.querySelector('b')?.innerText.includes('Old tablet'))?.querySelector('.links button')?.click()",
    );
    await page.waitFor("document.body.innerText.includes('This device has no passkeys.')", {
      label: "device removal question",
    });
    await page.clickByText("Remove device", { exact: true });
    await waitUntil(
      async () => (await spare.status()) === 401,
      15000,
      200,
      "device removed after a passkey check",
    );
    assert((await helper.status()) === 200, "only the chosen device should be signed out");

    const passkeysBefore = (await api("/api/auth/passkeys")).data.passkeys.length;
    await page.goto(`${webUrl}/reset-passkeys#${RESET_CODE}`);
    await page.waitFor("document.body.innerText.includes('Every passkey is removed.')", {
      label: "reset page explains itself",
    });
    await shot("23-reset-passkeys");
    assert(
      (await api("/api/auth/passkeys")).data.passkeys.length === passkeysBefore &&
        (await helper.status()) === 200,
      "loading the reset link must change nothing",
    );
    const botsBefore = (await api("/api/bots")).data.bots.map((bot) => bot.id);
    await page.clickByText("Reset passkeys and sign in here", { exact: true });
    await page.waitFor("document.querySelector('.passkeyStep h1')?.innerText === 'Add your passkey'", {
      label: "passkey step after the reset",
      timeout: 20000,
    });
    assert((await api("/api/auth/me")).status === 401, "the old session should have ended");
    assert((await helper.status()) === 401, "every other device should be signed out");
    await refreshCookie();
    assert(
      (await api("/api/auth/passkeys")).data.passkeys.length === 0,
      "the reset should remove every passkey",
    );
    // Headless Chrome drops the focus on this redirect, and WebAuthn needs it.
    await page.send("Page.bringToFront", {}, page.sessionId);
    await page.clickByText("Add passkey", { exact: false });
    await page.waitFor("document.querySelector('.passkeyStep h1')?.innerText === 'Passkey added'", {
      label: "new passkey after the reset",
      timeout: 15000,
    });
    const after = (await api("/api/auth/passkeys")).data;
    assert(
      after.passkeys.length === 1 && after.notices.length === 0,
      "only the new passkey should be left, with nothing to undo",
    );
    assert(
      JSON.stringify((await api("/api/bots")).data.bots.map((bot) => bot.id)) ===
        JSON.stringify(botsBefore),
      "the bots should still be there",
    );
    const reused = await fetch(`${webUrl}/api/auth/passkey-reset`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: webUrl },
      body: JSON.stringify({ code: RESET_CODE, label: "Second try" }),
    });
    assert(reused.status === 401, `a used reset link should not work, got ${reused.status}`);
    record(
      "13",
      "pass",
      "invited devices showed one notice without Undo; removing one needed a passkey; a reset link changed nothing until confirmed, then signed every other device out, removed every passkey, kept the bots and did not work twice",
    );

    const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
    const liveChecks = results.filter((entry) => String(entry.step).startsWith("L")).length;
    log(
      `all thirteen steps passed in ${elapsed}s${liveChecks > 0 ? `; ${liveChecks} live connector checks passed` : ""}`,
    );
    if (SCREENSHOTS_DIR) log(`screenshots written to ${SCREENSHOTS_DIR}`);
    for (const entry of results) log(`${entry.step}. ${entry.status}: ${entry.note}`);
  } finally {
    await cleanup();
  }
}

main().catch((error) => {
  if (interruptedBySignal) return;
  console.error(`[rehearsal] FAILED: ${error.message}`);
  if (process.env.TINYBOTS_REHEARSAL_DEBUG && error.stack) console.error(error.stack);
  process.exitCode = 1;
});
