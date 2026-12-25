// Minimal Chrome DevTools Protocol driver for headless Chrome (Node 22+ global
// WebSocket, no extra npm dependencies).

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function chromeBinary() {
  const candidates = [
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/opt/google/chrome/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/snap/bin/chromium",
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error("No Chrome or Chromium found. Set CHROME_PATH to run the rehearsal.");
}

export async function launchChrome({
  port,
  userDataDir,
  width = 1280,
  height = 900,
  onSpawn,
  hostResolverRules = null,
  ignoreCertificateErrors = false,
  disableProxy = false,
}) {
  const binary = chromeBinary();
  fs.mkdirSync(userDataDir, { recursive: true });
  // Give Chrome a file for stderr instead of a pipe. A pipe stays open in this
  // Node process for as long as any Chrome child process (renderer, GPU) holds
  // it, which can keep the rehearsal from exiting promptly.
  const stderrPath = path.join(userDataDir, "chrome-stderr.log");
  const stderrFd = fs.openSync(stderrPath, "a");
  const child = spawn(
    binary,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-sync",
      "--disable-extensions",
      "--disable-features=Translate,MediaRouter",
      "--hide-scrollbars",
      "--mute-audio",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDir}`,
      `--window-size=${width},${height}`,
      ...(hostResolverRules ? [`--host-resolver-rules=${hostResolverRules}`] : []),
      ...(ignoreCertificateErrors ? ["--ignore-certificate-errors"] : []),
      ...(disableProxy ? ["--no-proxy-server"] : []),
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", stderrFd], detached: process.platform !== "win32" },
  );
  fs.closeSync(stderrFd);
  onSpawn?.(child);
  let version;
  for (let attempt = 0; attempt < 200; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`, {
        signal: AbortSignal.timeout(1000),
      });
      if (response.ok) {
        version = await response.json();
        break;
      }
    } catch {
      // Chrome is still starting.
    }
    await sleep(100);
  }
  if (!version) {
    const stderr = fs.existsSync(stderrPath) ? fs.readFileSync(stderrPath, "utf8") : "";
    throw new Error(`Chrome did not start: ${stderr.slice(-1000)}`);
  }

  const socket = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("Chrome DevTools WebSocket did not open within 20s")),
      20_000,
    );
    socket.onopen = () => {
      clearTimeout(timer);
      resolve();
    };
    socket.onerror = () => {
      clearTimeout(timer);
      reject(new Error("Chrome DevTools WebSocket failed"));
    };
  });
  let nextId = 1;
  const pending = new Map();
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (!message.id || !pending.has(message.id)) return;
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(JSON.stringify(message.error)));
    else resolve(message.result);
  };
  function send(method, params = {}, sessionId, timeoutMs = 30_000) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`DevTools ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      try {
        socket.send(
          JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }),
        );
      } catch (error) {
        clearTimeout(timer);
        pending.delete(id);
        reject(error);
      }
    });
  }

  async function newPage({ width: w = width, height: h = height, mobile = false, newWindow = false } = {}) {
    // A background tab does not paint; its own window does.
    const { targetId } = await send("Target.createTarget", { url: "about:blank", newWindow });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    await send("Page.enable", {}, sessionId);
    await send("Runtime.enable", {}, sessionId);
    await send("Network.enable", {}, sessionId);
    await send("Emulation.setDeviceMetricsOverride", {
      width: w,
      height: h,
      deviceScaleFactor: 1,
      mobile,
    }, sessionId);

    async function evaluate(expression) {
      const result = await send(
        "Runtime.evaluate",
        { expression, awaitPromise: true, returnByValue: true, userGesture: true },
        sessionId,
      );
      if (result.exceptionDetails) {
        const description =
          result.exceptionDetails.exception?.description ?? result.exceptionDetails.text;
        throw new Error(`evaluate failed: ${description}`);
      }
      return result.result?.value;
    }

    async function waitFor(expression, { timeout = 15000, interval = 60, label = expression } = {}) {
      const deadline = Date.now() + timeout;
      let lastError;
      while (Date.now() < deadline) {
        try {
          const value = await evaluate(expression);
          if (value) return value;
        } catch (error) {
          lastError = error;
        }
        await sleep(interval);
      }
      throw new Error(
        `Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ""}`,
      );
    }

    async function goto(url) {
      await send("Page.navigate", { url }, sessionId);
      await sleep(100);
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        try {
          const ready = await evaluate("document.readyState === 'complete'");
          const href = await evaluate("location.href");
          if (ready && href !== "about:blank") break;
        } catch {
          // Navigation replaced the execution context.
        }
        await sleep(60);
      }
      await sleep(100);
    }

    async function screenshot(file) {
      const { data } = await send(
        "Page.captureScreenshot",
        { format: "png", captureBeyondViewport: false },
        sessionId,
      );
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, Buffer.from(data, "base64"));
    }

    async function setViewport(vw, vh, isMobile = false) {
      await send("Emulation.setDeviceMetricsOverride", {
        width: vw,
        height: vh,
        deviceScaleFactor: 1,
        mobile: isMobile,
      }, sessionId);
      await send("Emulation.setTouchEmulationEnabled", { enabled: isMobile }, sessionId);
      await sleep(180);
    }

    async function click(description, matcherExpression) {
      const clicked = await evaluate(`(() => {
        const matcher = ${matcherExpression};
        const candidates = Array.from(
          document.querySelectorAll('button, a, [role="button"], [role="tab"], [role="switch"]'),
        );
        const element = candidates.find((candidate) => {
          if (candidate.disabled || candidate.getAttribute('aria-disabled') === 'true') return false;
          const rect = candidate.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) return false;
          return matcher(candidate);
        });
        if (!element) return false;
        element.scrollIntoView({ block: 'center' });
        element.click();
        return true;
      })()`);
      if (!clicked) throw new Error(`Could not find clickable element: ${description}`);
      await sleep(100);
    }

    async function clickByText(text, { exact = true } = {}) {
      const json = JSON.stringify(text);
      return click(
        `text ${json}`,
        `(el) => ${exact ? `el.innerText.trim() === ${json} || el.textContent.trim() === ${json}` : `(el.innerText || el.textContent || '').includes(${json})`}`,
      );
    }

    async function clickByAria(label, { exact = true } = {}) {
      const json = JSON.stringify(label);
      return click(
        `aria-label ${json}`,
        `(el) => { const value = el.getAttribute('aria-label') || ''; return ${exact ? `value === ${json}` : `value.includes(${json})`}; }`,
      );
    }

    async function clickAriaByPrefix(prefix) {
      return click(
        `aria-label starting ${JSON.stringify(prefix)}`,
        `(el) => (el.getAttribute('aria-label') || '').startsWith(${JSON.stringify(prefix)})`,
      );
    }

    async function fill(selector, value) {
      const ok = await evaluate(`(() => {
        const element = document.querySelector(${JSON.stringify(selector)});
        if (!element) return false;
        element.focus();
        const prototype = element instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
        const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value');
        descriptor.set.call(element, ${JSON.stringify(value)});
        element.dispatchEvent(new Event('input', { bubbles: true }));
        element.dispatchEvent(new Event('change', { bubbles: true }));
        element.blur();
        return true;
      })()`);
      if (!ok) throw new Error(`Could not fill ${selector}`);
      await sleep(60);
    }

    async function fillByAria(label, value) {
      return fill(`[aria-label=${JSON.stringify(label)}]`, value);
    }

    async function cookies() {
      const result = await send(
        "Network.getCookies",
        { urls: ["http://127.0.0.1", "http://localhost"] },
        sessionId,
      );
      return result.cookies;
    }

    return {
      sessionId,
      evaluate,
      waitFor,
      goto,
      screenshot,
      setViewport,
      clickByText,
      clickByAria,
      clickAriaByPrefix,
      fill,
      fillByAria,
      cookies,
      send,
    };
  }

  async function close() {
    try {
      await send("Browser.close");
    } catch {
      // Browser already gone.
    }
    await sleep(150);
    if (child.exitCode === null) {
      try {
        if (process.platform !== "win32") process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        try {
          child.kill("SIGKILL");
        } catch {
          // Already gone.
        }
      }
    }
  }

  return { newPage, close, child, stderr: () => stderr };
}
