import { randomBase64Url } from "../auth/crypto";

function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

export function renderSetupPage(): { html: string; nonce: string } {
  const nonce = randomBase64Url(18);
  const safeNonce = escapeAttribute(nonce);
  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="theme-color" content="#17A673" />
    <meta name="referrer" content="no-referrer" />
    <title>tinybots — Sign in</title>
    <style>
      :root {
        --accent: #17A673;
        --ink: #1D2228;
        --paper: #FFFFFF;
        --frost: #F3F5F7;
        --grey: #6E7781;
        --line: #E5E9ED;
        --tint: #E4F5EE;
      }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        min-height: 100dvh;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 24px;
        background: var(--frost);
        color: var(--ink);
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      }
      main {
        width: 100%;
        max-width: 420px;
        background: var(--paper);
        border: 1px solid var(--line);
        border-radius: 28px;
        padding: 28px;
      }
      header { display: flex; align-items: center; gap: 14px; }
      .mark {
        width: 44px;
        height: 44px;
        border-radius: 14px;
        background: var(--accent);
        color: var(--ink);
        display: grid;
        place-items: center;
        font-size: 26px;
        font-weight: 900;
        line-height: 1;
      }
      h1 { margin: 0; font-size: 22px; letter-spacing: -0.02em; }
      h1 strong { font-weight: 800; }
      .tag { margin: 2px 0 0; font-size: 13px; color: var(--grey); font-weight: 600; }
      p.lead { margin: 22px 0 16px; font-size: 14px; line-height: 1.5; color: var(--grey); }
      label { display: block; margin: 14px 0 6px; font-size: 12px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; color: var(--grey); }
      input {
        width: 100%;
        padding: 12px 14px;
        border-radius: 14px;
        border: 1px solid var(--line);
        background: var(--frost);
        color: var(--ink);
        font-size: 15px;
      }
      input:focus { outline: 2px solid var(--accent); outline-offset: 1px; background: var(--paper); }
      button {
        width: 100%;
        margin-top: 22px;
        padding: 13px 16px;
        border: 0;
        border-radius: 16px;
        background: var(--accent);
        color: var(--ink);
        font-size: 15px;
        font-weight: 800;
        cursor: pointer;
      }
      button:disabled { opacity: 0.6; cursor: default; }
      #status { min-height: 20px; margin: 14px 0 0; font-size: 13px; font-weight: 600; color: var(--grey); }
    </style>
  </head>
  <body>
    <main>
      <header>
        <div class="mark" aria-hidden="true">b</div>
        <div>
          <h1>tiny<strong>Bot</strong></h1>
          <p class="tag">Your agent. Your machine.</p>
        </div>
      </header>
      <p class="lead">One-time sign-in for this device. The code stays in this page until you submit it.</p>
      <form id="sign-in-form">
        <label for="label">Device name</label>
        <input id="label" name="label" autocomplete="off" placeholder="e.g. My phone" maxlength="64" />
        <label for="code">One-time code</label>
        <input id="code" name="code" autocomplete="off" spellcheck="false" placeholder="Paste code if missing" />
        <button id="submit" type="submit">Sign in this device</button>
      </form>
      <p id="status" role="status" aria-live="polite"></p>
    </main>
    <script nonce="${safeNonce}">
      (() => {
        const isInvite = location.pathname.startsWith("/invite");
        const endpoint = isInvite ? "/api/auth/invite" : "/api/auth/bootstrap";
        const codeInput = document.getElementById("code");
        const labelInput = document.getElementById("label");
        const status = document.getElementById("status");
        const submit = document.getElementById("submit");
        const form = document.getElementById("sign-in-form");
        const fromHash = decodeURIComponent(location.hash.slice(1));
        if (fromHash && !codeInput.value) codeInput.value = fromHash;
        form.addEventListener("submit", async (event) => {
          event.preventDefault();
          const code = codeInput.value.trim();
          if (!code) {
            status.textContent = "Enter the one-time code from your link.";
            return;
          }
          submit.disabled = true;
          status.textContent = "Signing in…";
          try {
            const response = await fetch(endpoint, {
              method: "POST",
              credentials: "same-origin",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ code, label: labelInput.value.trim() || "Device" }),
            });
            if (!response.ok) {
              const data = await response.json().catch(() => ({}));
              if (response.status === 429) status.textContent = "Too many attempts. Try again shortly.";
              else if (response.status === 401) status.textContent = isInvite
                ? "That invite is invalid, expired or already used."
                : "That setup code is invalid or already used.";
              else if (response.status === 403) status.textContent = "Open this page on the tinybots address.";
              else status.textContent = "Sign-in failed. Try again.";
              submit.disabled = false;
              return;
            }
            status.textContent = "Signed in. Opening tinybots…";
            location.replace("/?passkey=offer");
          } catch (error) {
            status.textContent = "Network error. Try again.";
            submit.disabled = false;
          }
        });
      })();
    </script>
  </body>
</html>`;
  return { html, nonce };
}
