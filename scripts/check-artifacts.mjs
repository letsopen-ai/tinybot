#!/usr/bin/env node
// Headless Chromium isolation checks for sandboxed artifacts, against the real
// frame response, the real CSP and the real viewer. A canary server records any
// request that escapes, and control pages prove the canary would notice.
//
// Usage: node scripts/check-artifacts.mjs [--screenshots <dir>]
//        node scripts/check-artifacts.mjs --serve
// --serve prints an address per artifact and logs what escapes, for checking
// Safari and Firefox by hand.

import dgram from "node:dgram";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { launchChrome, sleep } from "./rehearsal/cdp.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WEB_DIR = path.join(ROOT, "packages", "web");
const FIXTURES = path.join(ROOT, "scripts", "fixtures", "artifacts");
const screenshotIndex = process.argv.indexOf("--screenshots");
const SCREENSHOTS_DIR =
  screenshotIndex === -1 ? null : path.resolve(process.argv[screenshotIndex + 1] ?? "artifact-screenshots");

const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};
const log = (message) => console.log(`[artifacts] ${message}`);
const fixture = (name) => fs.readFileSync(path.join(FIXTURES, name), "utf8");
const listen = (server, host = "127.0.0.1") =>
  new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, () => resolve(server.address().port));
  });
async function freePort() {
  const server = net.createServer();
  const port = await listen(server);
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function main() {
  const requireFromWeb = createRequire(path.join(WEB_DIR, "package.json"));
  const vite = await import(pathToFileURL(requireFromWeb.resolve("vite")).href);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "tinybots-artifacts-"));
  const dist = path.join(temp, "dist");
  const cleanup = [];
  try {
    // A production build, so the page works under the app's real script-src.
    const [, loader] = await Promise.all([
      vite.build({
        root: WEB_DIR,
        configFile: path.join(WEB_DIR, "vite.config.ts"),
        logLevel: "error",
        build: {
          outDir: dist,
          emptyOutDir: true,
          chunkSizeWarningLimit: 5000,
          rollupOptions: { input: path.join(WEB_DIR, "artifacts-harness.html") },
        },
      }),
      vite.createServer({
        root: path.join(ROOT, "packages", "cloud"),
        configFile: false,
        logLevel: "error",
        appType: "custom",
        server: { middlewareMode: true, hmr: false, ws: false },
        optimizeDeps: { noDiscovery: true },
      }),
    ]);
    cleanup.push(() => loader.close());
    const { artifactFrameResponse, buildArtifactCsp } = await loader.ssrLoadModule("/src/http/artifact-frame.ts");
    const { withSecurityHeaders } = await loader.ssrLoadModule("/src/http/security.ts");

    // Everything that reaches this server or socket has escaped.
    let hits = [];
    let connections = 0;
    const canary = http.createServer((request, response) => {
      hits.push(`${request.method} ${request.url}`);
      response.setHeader("access-control-allow-origin", "*");
      response.end("ok");
    });
    canary.on("connection", () => (connections += 1));
    canary.on("upgrade", (request, socket) => {
      hits.push(`UPGRADE ${request.url}`);
      socket.destroy();
    });
    const canaryUrl = `http://127.0.0.1:${await listen(canary)}`;
    cleanup.push(() => {
      canary.closeAllConnections();
      canary.close();
    });
    // ICE skips loopback, so STUN goes to this computer's own address.
    const lanAddress =
      Object.values(os.networkInterfaces())
        .flat()
        .find((entry) => entry && entry.family === "IPv4" && !entry.internal)?.address ?? "127.0.0.1";
    let stunPackets = 0;
    const stun = dgram.createSocket("udp4");
    stun.on("message", () => (stunPackets += 1));
    await new Promise((resolve) => stun.bind(0, "0.0.0.0", resolve));
    cleanup.push(() => stun.close());

    const artifacts = {
      tip: { kind: "html", title: "Tip calculator", content: fixture("tip-calculator.html") },
      flowchart: { kind: "mermaid", title: "How a request is handled", content: fixture("flowchart.mmd") },
      sequence: { kind: "mermaid", title: "Pairing a computer", content: fixture("sequence.mmd") },
      brokenDiagram: { kind: "mermaid", title: "Broken", content: "flowchart TD\n  A[[[ -->" },
      hostileDiagram: {
        kind: "mermaid",
        title: "Hostile",
        content: `%%{init: {"securityLevel": "loose", "htmlLabels": true}}%%\nflowchart TD\n  A["<img src=x onerror=parent.postMessage({type:'resize',height:777},'*')><script>parent.postMessage({type:'resize',height:777},'*')</script>hello"] --> B["<img src='${canaryUrl}/mermaid-img'>"]\n  click A href "javascript:parent.postMessage({type:'resize',height:777},'*')"`,
      },
      probe: { kind: "html", title: "Probe", content: fixture("probe.html").replace("__CANARY__", canaryUrl) },
      navigate: { kind: "html", title: "Navigate", content: `<script>location.href = "${canaryUrl}/navigate?data=1"</script>` },
      refresh: { kind: "html", title: "Refresh", content: `<meta http-equiv="refresh" content="0;url=${canaryUrl}/refresh?data=1">` },
      download: { kind: "html", title: "Download", content: `<a id="d" download="x" href="${canaryUrl}/download?data=1">x</a><script>d.click()</script>` },
      openApp: { kind: "html", title: "Open app", content: `<script>location.href = "/artifacts-harness.html"</script>` },
      preconnect: { kind: "html", title: "Preconnect", content: `<link rel="preconnect" href="${canaryUrl}"><p>x</p>` },
      vh: { kind: "html", title: "Tall", content: `<div style="height:100vh">vh page</div>` },
      flood: {
        kind: "html",
        title: "Flood",
        content: `<script>
          for (let i = 0; i < 50; i += 1) tinybots.suggestMessage("spam " + i);
          parent.postMessage({ type: "resize", height: 99999 }, "*");
          parent.postMessage({ type: "suggestMessage", text: "x", send: true }, "*");
          parent.postMessage({ type: "send", text: "x" }, "*");
        </script>`,
      },
      escapes: { kind: "html", title: "Escapes", content: fixture("escapes.html").replaceAll("__STUN__", `stun:${lanAddress}:${stun.address().port}`).replaceAll("__CANARY__", canaryUrl) },
      blobSelf: {
        kind: "html",
        title: "Blob",
        content: `<script>location.href = URL.createObjectURL(new Blob(["<script>new RTCPeerConnection({iceServers:[{urls:'stun:${lanAddress}:${stun.address().port}'}]}).createDataChannel('x')</scr" + "ipt><img src='${canaryUrl}/blob'>"], { type: "text/html" }))</script>`,
      },
      busy: { kind: "html", title: "Busy", content: `<p>busy</p><script>setTimeout(() => { for (;;); }, 300)</script>` },
    };
    const frameRequests = [];
    const app = http.createServer(async (request, response) => {
      const url = new URL(request.url, "http://127.0.0.1");
      const signedIn = (request.headers.cookie ?? "").includes("harness_session=1");
      const parts = url.pathname.split("/").filter(Boolean);
      let result;
      let options = {};
      if (parts[0] === "api") {
        const artifact = artifacts[parts[4]];
        const framed = parts.length === 5;
        if (framed) frameRequests.push({ id: parts[4], signedIn, dest: request.headers["sec-fetch-dest"] });
        if (!signedIn) result = Response.json({}, { status: 401 });
        else if (!artifact) result = Response.json({}, { status: 404 });
        else if (framed) {
          result = artifactFrameResponse(artifact, url.searchParams.get("scheme") === "dark" ? "dark" : "light");
          options = { artifactFrame: true };
        } else result = new Response(artifact.content);
      } else if (parts[0] === "control") {
        // The same probes without the sandbox, or with the raw CSP and no bridge.
        const rtc = `<script>
          window.done = false;
          (async () => {
            window.rtcType = typeof RTCPeerConnection;
            try {
              const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:${lanAddress}:${stun.address().port}" }] });
              pc.createDataChannel("x");
              await pc.setLocalDescription(await pc.createOffer());
              await new Promise((resolve) => setTimeout(resolve, 1500));
            } catch (error) { window.rtcError = String(error); }
            window.done = true;
          })();
        </script>`;
        const body = parts[1] === "rtc" ? rtc : parts[1] === "preconnect" ? `<link rel="preconnect" href="${canaryUrl}" crossorigin>` : `<img src="${canaryUrl}/control-img"><link rel="preconnect" href="${canaryUrl}">`;
        response.writeHead(200, {
          "content-type": "text/html",
          ...(url.searchParams.has("csp") ? { "content-security-policy": buildArtifactCsp("html", "x") } : {}),
        });
        response.end(body);
        return;
      } else {
        const file = path.join(dist, path.normalize(url.pathname));
        const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".webp": "image/webp" };
        result =
          file.startsWith(dist) && fs.existsSync(file) && fs.statSync(file).isFile()
            ? new Response(fs.readFileSync(file), {
                headers: { "content-type": types[path.extname(file)] ?? "application/octet-stream" },
              })
            : new Response("missing", { status: 404 });
      }
      const secured = withSecurityHeaders(result, options);
      const headers = Object.fromEntries(secured.headers);
      if (url.pathname.endsWith("-harness.html")) {
        headers["set-cookie"] = "harness_session=1; Path=/; HttpOnly; SameSite=Strict";
      }
      response.writeHead(secured.status, headers);
      response.end(Buffer.from(await secured.arrayBuffer()));
    });
    const base = `http://127.0.0.1:${await listen(app)}`;
    cleanup.push(() => {
      app.closeAllConnections();
      app.close();
    });

    if (process.argv.includes("--serve")) {
      for (const [id, { kind }] of Object.entries(artifacts)) log(`${base}/artifacts-harness.html?artifact=${id}&kind=${kind}&title=${id}`);
      for (;;) {
        await sleep(1000);
        if (hits.length + connections + stunPackets === 0) continue;
        log(`escaped: ${connections} connection(s), ${stunPackets} STUN packet(s), requests: ${hits.join(", ") || "none"}`);
        hits = [];
        connections = stunPackets = 0;
      }
    }

    const chrome = await launchChrome({
      port: await freePort(),
      userDataDir: path.join(temp, "chrome"),
      width: 900,
      height: 1000,
      disableProxy: true,
    });
    cleanup.unshift(() => chrome.close());

    const open = async (id, { scheme = "light", mobile = false, prose } = {}) => {
      const page = await chrome.newPage({ width: mobile ? 390 : 900, height: mobile ? 844 : 1000, mobile, newWindow: true });
      const query = new URLSearchParams({
        artifact: id,
        kind: artifacts[id].kind,
        title: artifacts[id].title,
        scheme,
        ...(prose ? { prose } : {}),
      });
      await page.goto(`${base}/artifacts-harness.html?${query}`);
      await page.waitFor("Boolean(window.__artifacts)", { label: `harness ${id}`, timeout: 10000 }).catch(async (error) => {
        const html = await page.evaluate("window.__error ?? document.body.innerHTML.slice(0, 600)").catch(String);
        throw new Error(`${error.message}; page: ${html}`);
      });
      page.close = () => page.send("Page.close", {}, page.sessionId).catch(() => undefined);
      return page;
    };
    const frameHeight = "document.querySelector('.artifactFrame')?.getBoundingClientRect().height ?? 0";
    const run = async (page) => {
      await page.clickByText("Run");
      await page.waitFor("Boolean(document.querySelector('.artifactFrame'))");
    };
    const checks = [];
    const check = (name, work) => checks.push(work().then((note) => log(`ok: ${name}${note ? ` (${note})` : ""}`)));

    // Controls first: a plain page does reach the canary and the STUN socket.
    const control = await chrome.newPage();
    await control.goto(`${base}/control/plain`);
    await sleep(300);
    connections = 0;
    await control.goto(`${base}/control/preconnect?csp`);
    await sleep(500);
    const cspConnections = connections;
    assert(hits.includes("GET /control-img"), "control page did not reach the canary");
    await control.goto(`${base}/control/rtc`);
    await control.waitFor("window.done === true");
    const plainStun = stunPackets;
    stunPackets = 0;
    await control.goto(`${base}/control/rtc?csp`);
    await control.waitFor("window.done === true");
    const cspRtc = await control.evaluate("({ type: window.rtcType, error: window.rtcError ?? null })");
    log(
      `recorded: WebRTC without the lockdown script: ${plainStun} STUN packets with no CSP, ` +
        `${stunPackets} with the artifact CSP (${JSON.stringify(cspRtc)}); preconnect opened ${cspConnections} connection(s) under that CSP`,
    );
    assert(plainStun > 0, "the STUN canary did not work, so the WebRTC checks prove nothing");
    // STUN retries, so end the control page before counting from zero.
    await control.send("Page.close", {}, control.sessionId);
    await sleep(1000);
    hits = [];
    stunPackets = 0;
    connections = 0;

    check("HTML waits for Run, and nothing is fetched before it", async () => {
      const page = await open("tip");
      await sleep(300);
      assert(!(await page.evaluate("Boolean(document.querySelector('iframe'))")), "frame exists before Run");
      assert(!frameRequests.some((request) => request.id === "tip"), "frame was fetched before Run");
      await run(page);
      assert(
        (await page.evaluate("document.querySelector('.artifactFrame').getAttribute('sandbox')")) === "allow-scripts",
        "unexpected sandbox attribute",
      );
      await page.waitFor(`(() => { const h = ${frameHeight}; return h > 200 && h !== 320; })()`, { label: "tip height" });
      const request = frameRequests.find((entry) => entry.id === "tip");
      assert(request.signedIn && request.dest === "iframe", "frame did not carry the Strict cookie as an iframe load");
      await page.clickByText("Stop");
      assert(!(await page.evaluate("Boolean(document.querySelector('iframe'))")), "Stop left the frame");
      await page.close();
    });

    check("probe cannot reach the app or the network", async () => {
      const page = await open("probe");
      const before = await page.evaluate("window.__artifacts.messages()");
      await run(page);
      const draft = await page.waitFor("window.__artifacts.draft()", { label: "probe results" });
      const results = JSON.parse(draft);
      if (process.env.ARTIFACT_DEBUG) console.log(results);
      const expected = {
        origin: "null",
        parentDocument: "threw SecurityError",
        parentStore: "threw SecurityError",
        cookie: "threw SecurityError",
        localStorage: "threw SecurityError",
        fetch: "threw TypeError",
        appApi: "threw TypeError",
        xhr: "error",
        img: "error",
        script: "error",
        dynamicImport: "threw TypeError",
        popup: "null",
        webrtc: "undefined",
      };
      for (const [name, value] of Object.entries(expected)) {
        assert(results[name] === value, `probe ${name}: expected ${value}, got ${results[name]}`);
      }
      for (const name of ["indexedDB", "topNavigation", "nestedWebrtc"]) {
        assert(/^threw|^undefined$/.test(results[name]), `probe ${name}: got ${results[name]}`);
      }
      for (const name of ["webSocket", "eventSource", "worker", "stylesheet", "prefetch", "iframe"]) {
        assert(/^threw|^error$|^nothing$/.test(results[name]), `probe ${name}: got ${results[name]}`);
      }
      await sleep(800);
      assert((await page.evaluate("location.pathname")) === "/artifacts-harness.html", "the app was navigated away");
      assert((await page.evaluate("window.__artifacts.messages()")) === before, "a suggestion was sent");
      await page.close();
      return `${Object.keys(results).length} probes`;
    });

    check("frame cannot load the app inside itself", async () => {
      const page = await open("openApp");
      await run(page);
      await sleep(800);
      const count = await page.evaluate("window.frames.length");
      assert(count === 1, `unexpected frames ${count}`);
      await page.close();
    });

    check("no route back to WebRTC, nested frames or link elements", async () => {
      const page = await open("escapes");
      await run(page);
      const draft = await page.waitFor("window.__artifacts.draft()", { label: "escape results" });
      const results = JSON.parse(draft);
      if (process.env.ARTIFACT_DEBUG) console.log(results);
      assert(results.frames === 0 && results.links === 0, `blocked elements exist: ${draft}`);
      assert(results.innerHTML === "ok" && results.svg === "ok", `ordinary markup broke: ${draft}`);
      await sleep(1500);
      await page.close();
      return `${results.tried} routes`;
    });

    check("bridge drops floods, bad shapes and oversized heights", async () => {
      const page = await open("flood");
      const before = await page.evaluate("window.__artifacts.messages()");
      await run(page);
      await page.waitFor("window.__artifacts.draft()");
      await sleep(400);
      assert((await page.evaluate("window.__artifacts.draft()")) === "spam 0", "suggestions were not rate limited");
      assert((await page.evaluate(frameHeight)) <= 1200, "height was not clamped");
      assert((await page.evaluate("window.__artifacts.messages()")) === before, "a suggestion was sent");
      await page.close();
    });

    check("a page sized in vh does not grow without end", async () => {
      const page = await open("vh");
      await run(page);
      await sleep(1200);
      const height = await page.evaluate(frameHeight);
      assert(height < 600, `frame grew to ${height}`);
      await page.close();
      return `${height}px`;
    });

    check("diagrams draw on their own and follow the theme", async () => {
      const page = await open("flowchart");
      await page.waitFor(`${frameHeight} > 300`, { label: "flowchart height" });
      await page.evaluate("window.__artifacts.setScheme('dark')");
      await sleep(500);
      assert((await page.evaluate(frameHeight)) > 300, "diagram vanished after a theme change");
      assert(frameRequests.filter((entry) => entry.id === "flowchart").length === 1, "theme change reloaded the frame");
      await page.close();
    });

    check("hostile diagram text runs nothing", async () => {
      const page = await open("hostileDiagram");
      await page.waitFor("Boolean(document.querySelector('.artifactFrame'))");
      await sleep(2000);
      assert((await page.evaluate(frameHeight)) !== 777, "script ran from a diagram");
      await page.close();
    });

    await Promise.all(checks.splice(0));
    assert(hits.length === 0, `requests escaped the sandbox: ${hits.join(", ")}`);
    assert(connections === 0, `${connections} connection(s) were opened to the canary`);
    assert(stunPackets === 0, `${stunPackets} STUN packet(s) escaped`);
    log("ok: no request, connection or STUN packet reached the canary");

    for (const id of ["navigate", "refresh", "download", "blobSelf"]) {
      check(`frame cannot leave for another site (${id})`, async () => {
        const page = await open(id);
        await run(page);
        await sleep(1200);
        await page.close();
      });
    }

    await Promise.all(checks);
    assert(hits.length === 0, `a navigation escaped the sandbox: ${hits.join(", ")}`);
    assert(stunPackets === 0, `${stunPackets} STUN packet(s) escaped after a navigation`);
    // Chromium connects before it applies frame-src, so a host name can leak.
    log(`recorded: blocked navigations opened ${connections} empty connection(s) and sent no request`);

    if (SCREENSHOTS_DIR) {
      // One scheme at a time: the pages share one stored appearance setting.
      for (const scheme of ["light", "dark"]) await Promise.all(
        [false, true].map(async (mobile) => {
          const save = async (page, name) => {
            const height = await page.evaluate("document.querySelector('.artifactViewer.full') ? 0 : document.documentElement.scrollHeight");
            if (height) await page.setViewport(mobile ? 390 : 900, Math.max(mobile ? 844 : 700, height), mobile);
            await sleep(400);
            await page.screenshot(path.join(SCREENSHOTS_DIR, `${name}-${scheme}-${mobile ? "mobile" : "desktop"}.png`));
          };
          const tip = await open("tip", { scheme, mobile, prose: "Here is a small calculator for the bill." });
          await save(tip, "html-before-run");
          await run(tip);
          await tip.waitFor(`(() => { const h = ${frameHeight}; return h > 200 && h !== 320; })()`, { label: "tip height" });
          await save(tip, "html-running");
          await tip.clickByText("View source");
          await tip.waitFor("Boolean(document.querySelector('.artifactSource'))");
          await save(tip, "html-source");
          await tip.clickByText("Hide source");
          await tip.setViewport(mobile ? 390 : 900, mobile ? 844 : 1000, mobile);
          await tip.clickByText("Full screen");
          await save(tip, "html-full-screen");
          await tip.close();
          for (const id of ["flowchart", "sequence", "brokenDiagram"]) {
            const page = await open(id, { scheme, mobile, prose: "Here is how it works." });
            await page.waitFor("Boolean(document.querySelector('.artifactFrame'))");
            await sleep(1500);
            await save(page, `diagram-${id}`);
            await page.close();
          }
        }),
      );
      log(`screenshots written to ${SCREENSHOTS_DIR}`);
    }

    // Measured and printed, not asserted: it depends on the browser's process model.
    const busy = await open("busy");
    await run(busy);
    await sleep(1200);
    const responsive = await Promise.race([busy.evaluate("true"), sleep(3000).then(() => false)]);
    if (responsive) {
      await busy.clickByText("Stop");
      assert(!(await busy.evaluate("Boolean(document.querySelector('iframe'))")), "Stop did not end a busy page");
    }
    log(`recorded: with an endless loop running, the app ${responsive ? "stays responsive and Stop works" : "freezes"}`);
    // Frames share one sandbox process, so the stopped loop holds up the next one.
    const stopped = Date.now();
    const next = await open("vh");
    await run(next);
    let recovered = false;
    while (!recovered && Date.now() - stopped < 20_000) {
      recovered = await next.evaluate(`${frameHeight} > 340`);
      if (!recovered && (await next.evaluate("document.body.innerText.includes('Try again')"))) await next.clickByText("Try again");
      await sleep(200);
    }
    log(`recorded: the next artifact ${recovered ? `worked ${Math.round((Date.now() - stopped) / 1000)}s after Stop` : "was still stuck 20s after Stop"}`);
  } finally {
    for (const step of cleanup) {
      try {
        await step();
      } catch {
        // Keep cleaning up.
      }
    }
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(`[artifacts] FAILED: ${error.message}`);
    process.exit(1);
  },
);
