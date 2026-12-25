import { randomBase64Url } from "../auth/crypto";

function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

interface Page {
  html: string;
  nonce: string;
}

/** The signed-out pages: one card, no app bundle, scripts only by nonce. */
function renderPage(title: string, content: string, script: string): Page {
  const nonce = randomBase64Url(18);
  const safeNonce = escapeAttribute(nonce);
  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="theme-color" content="#05CA47" />
    <meta name="referrer" content="no-referrer" />
    <title>tinybots — ${title}</title>
    <style>
      @font-face {
        font-family: "Plus Jakarta Sans";
        src: url("/fonts/jakarta.woff2") format("woff2");
        font-weight: 200 800;
        font-style: normal;
        font-display: swap;
      }
      :root {
        --brand: #05CA47;
        --brand-ink: #0A110C;
        --brand-text: #00822B;
        --ink: #131815;
        --muted: #545E68;
        --paper: #FFFFFF;
        --frost: #F3F5F7;
        --line: #E5E9ED;
        --tint: color-mix(in srgb, var(--brand) 12%, var(--paper));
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
        font-family: "Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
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
        display: block;
        width: 44px;
        height: 44px;
        flex: none;
        border-radius: 14px;
      }
      h1 {
        margin: 0;
        font-size: 22px;
        font-weight: 750;
        letter-spacing: -0.03em;
        line-height: 1.1;
      }
      .word-tiny { color: var(--ink); font-weight: 750; }
      .word-bots { color: var(--brand-text); font-weight: 800; }
      .tag { margin: 3px 0 0; font-size: 13px; color: var(--muted); font-weight: 600; }
      p.lead { margin: 22px 0 16px; font-size: 14px; line-height: 1.5; color: var(--muted); }
      label { display: block; margin: 14px 0 6px; font-size: 12px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; color: var(--muted); }
      input {
        width: 100%;
        padding: 12px 14px;
        border-radius: 14px;
        border: 1px solid var(--line);
        background: var(--frost);
        color: var(--ink);
        font-size: 15px;
        font-weight: 600;
      }
      input, button { font-family: inherit; }
      input::placeholder { color: #5A655F; opacity: 1; }
      input:focus {
        outline: 2px solid var(--brand-text);
        outline-offset: 1px;
        border-color: var(--brand);
        background: var(--paper);
      }
      button {
        width: 100%;
        margin-top: 22px;
        padding: 13px 16px;
        border: 0;
        border-radius: 16px;
        background: var(--brand);
        color: var(--brand-ink);
        font-size: 15px;
        font-weight: 800;
        cursor: pointer;
        transition: background-color 0.12s ease, transform 0.12s ease;
      }
      button:hover:not(:disabled) { background: #04BD42; }
      button:active:not(:disabled) { background: #049F38; transform: translateY(1px); }
      button:focus-visible { outline: 3px solid var(--brand-text); outline-offset: 2px; }
      button:disabled {
        opacity: 1;
        cursor: default;
        background: #A6E8BD;
        color: var(--brand-ink);
      }
      p.lead b { color: var(--ink); }
      ul { margin: 0 0 16px; padding-left: 20px; font-size: 14px; line-height: 1.5; color: var(--ink); }
      li { margin: 6px 0; }
      #status { min-height: 20px; margin: 14px 0 0; font-size: 13px; font-weight: 600; color: var(--muted); }
    </style>
  </head>
  <body>
    <main>
      <header>
        <img class="mark" src="/assets/app-icon.png" width="44" height="44" alt="" decoding="async" />
        <div>
          <h1 aria-label="tinybots"><span class="word-tiny">tiny</span><span class="word-bots">bots</span></h1>
          <p class="tag">Your bots. Your machines.</p>
        </div>
      </header>
${content}      <p id="status" role="status" aria-live="polite"></p>
    </main>
    <script nonce="${safeNonce}">
${script}    </script>
  </body>
</html>`;
  return { html, nonce };
}

/** /setup and /invite. */
export function renderSetupPage(): Page {
  return renderPage(
    "Sign in",
    `      <p class="lead">One-time sign-in for this device. The code stays in this page until you submit it.</p>
      <form id="sign-in-form">
        <label for="label">Device name</label>
        <input id="label" name="label" autocomplete="off" placeholder="e.g. My phone" maxlength="64" />
        <label for="code">One-time code</label>
        <input id="code" name="code" autocomplete="off" spellcheck="false" placeholder="Paste code if missing" />
        <button id="submit" type="submit">Sign in this device</button>
      </form>
`,
    `      (() => {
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
            location.replace("/");
          } catch (error) {
            status.textContent = "Network error. Try again.";
            submit.disabled = false;
          }
        });
      })();
`,
  );
}

/**
 * /reset-passkeys. Loading it only explains; the code stays in the address
 * until the owner presses the button.
 */
export function renderPasskeyResetPage(): Page {
  return renderPage(
    "Reset passkeys",
    `      <p class="lead"><b>Reset your passkeys?</b> Use this when someone else may have one, or you lost them all.</p>
      <ul>
        <li>Every passkey is removed.</li>
        <li>Every device is signed out. Open invites and setup links stop working.</li>
        <li>This device is signed in, and you add a new passkey.</li>
        <li>Your bots, chats, settings, memories and computers stay.</li>
      </ul>
      <form id="reset-form">
        <label for="label">Device name</label>
        <input id="label" name="label" autocomplete="off" placeholder="e.g. My phone" maxlength="64" />
        <button id="submit" type="submit">Reset passkeys and sign in here</button>
        <button id="reload" type="button" hidden>Reload</button>
      </form>
`,
    `      (() => {
        const status = document.getElementById("status");
        const submit = document.getElementById("submit");
        const reload = document.getElementById("reload");
        reload.addEventListener("click", () => location.reload());
        const code = decodeURIComponent(location.hash.slice(1)).trim();
        if (!code) {
          submit.disabled = true;
          status.textContent = "Open the whole link from your terminal.";
        }
        document.getElementById("reset-form").addEventListener("submit", async (event) => {
          event.preventDefault();
          if (!code) return;
          submit.disabled = true;
          status.textContent = "Resetting…";
          try {
            const label = document.getElementById("label").value.trim() || "Device";
            const response = await fetch("/api/auth/passkey-reset", {
              method: "POST",
              credentials: "same-origin",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ code, label }),
            });
            if (response.ok) {
              status.textContent = "Done. Now add your passkey…";
              location.replace("/");
              return;
            }
            if (response.status === 401) {
              // A new link needs a few seconds to reach every server.
              status.textContent =
                "This link was not accepted. A new one can take a few seconds to work, so reload and try again. It works once, for 15 minutes.";
              submit.hidden = true;
              reload.hidden = false;
              return;
            }
            status.textContent =
              response.status === 429
                ? "Too many attempts. Try again shortly."
                : "That didn’t work. Try again.";
          } catch (error) {
            status.textContent = "Network error. Try again.";
          }
          submit.disabled = false;
        });
      })();
`,
  );
}
