// JSON-lines driver for the headless Rust desktop-node example.

import { spawn } from "node:child_process";
import readline from "node:readline";

export function startHeadlessNode({
  binary,
  configDir,
  homeDir,
  binDir,
  hostname = "rehearsal-mac",
  cwd,
}) {
  const child = spawn(
    binary,
    ["--config-dir", configDir, "--home", homeDir, "--bin-dir", binDir, "--hostname", hostname],
    {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
    },
  );
  const lines = [];
  let stderr = "";
  let nextId = 1;
  let readyResolve;
  let readyReject;
  const ready = new Promise((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  const waiters = new Map();
  const readlineInterface = readline.createInterface({ input: child.stdout });
  readlineInterface.on("line", (line) => {
    lines.push(line);
    if (lines.length > 100) lines.shift();
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message.ready) {
      readyResolve(message);
      return;
    }
    const waiter = waiters.get(message.id);
    if (!waiter) return;
    waiters.delete(message.id);
    if (message.ok) waiter.resolve(message);
    else waiter.reject(new Error(message.error || "headless node command failed"));
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });
  const exited = new Promise((resolve) => {
    child.on("exit", (code, signal) => {
      for (const waiter of waiters.values()) {
        waiter.reject(
          new Error(`headless node exited (code=${code}, signal=${signal}) stderr=${stderr.slice(-500)}`),
        );
      }
      waiters.clear();
      readyReject(new Error(`headless node exited during startup: ${stderr.slice(-500)}`));
      resolve({ code, signal });
    });
  });
  ready.catch(() => undefined);

  async function call(cmd, extra = {}, timeoutMs = 20000) {
    if (child.exitCode !== null) throw new Error("headless node is not running");
    const id = nextId++;
    const response = new Promise((resolve, reject) => waiters.set(id, { resolve, reject }));
    child.stdin.write(`${JSON.stringify({ id, cmd, ...extra })}\n`);
    let timer;
    try {
      return await Promise.race([
        response,
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            waiters.delete(id);
            reject(
              new Error(
                `headless node command timed out: ${cmd}; recent stdout=${lines.slice(-3).join(" | ")} stderr=${stderr.slice(-500)}`,
              ),
            );
          }, timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  function killGroup(signal) {
    if (process.platform !== "win32") {
      try {
        process.kill(-child.pid, signal);
        return;
      } catch {
        // Process group is already gone; fall through to the direct child.
      }
    }
    try {
      child.kill(signal);
    } catch {
      // Already gone.
    }
  }

  async function kill(signal = "SIGKILL") {
    if (child.exitCode === null) {
      killGroup(signal);
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 1500))]);
      if (child.exitCode === null) {
        killGroup("SIGKILL");
        await exited;
      }
    }
  }

  async function quit() {
    if (child.exitCode !== null) return;
    try {
      await call("quit", {}, 5000);
    } catch {
      // Fall through to a forced kill.
    }
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 1500))]);
    if (child.exitCode === null) {
      killGroup("SIGKILL");
      await exited;
    }
  }

  return {
    child,
    ready,
    exited,
    call,
    kill,
    quit,
    stderr: () => stderr,
    stdoutLines: () => lines.slice(),
  };
}
