# Local pre-deployment rehearsal

This guide explains how to run the cloud Worker, the web app and the real Rust
desktop node together on localhost before a first real deployment. It is a
twelve-step walk-through as a new user; see the pull request for the latest result
table and screenshots.

## What the script runs

`pnpm run rehearse` starts everything on loopback (`localhost` / `127.0.0.1`)
only:

- the Worker and web app through `cf dev` in its own `rehearsal` mode, with
  throwaway development secrets written to the ignored
  `packages/cloud/.dev.vars.rehearsal` file;
- a small fake OpenAI-compatible model server on a loopback port, returning
  scripted text and tool calls;
- a small fake remote MCP server on a loopback port, with one no-auth
  endpoint and one endpoint that needs sign-in;
- a small fake authorization server and sign-in page on a loopback HTTPS port,
  reached through a Chrome host-resolver rule for a public-shaped rehearsal
  host (self-signed certificate, ignored only by this headless Chrome);
- the real Rust `DesktopApp` code through the headless
  `crates/tinybots-node/examples/headless.rs` example, using a temporary config
  directory, temporary home and file key store;
- headless Chrome driven over the DevTools protocol for the web steps.

The production address checks are not weakened. A temporary dev entry file at
`packages/cloud/rehearsal-dev-entry.ts`, selected with `TINYBOTS_ENTRY`, uses
the existing test fetch hooks to redirect two placeholder public HTTPS test
origins (`https://rehearsal-model.tinybot.test` and
`https://rehearsal-mcp.tinybot.test` and
`https://rehearsal-auth.tinybot.test:<port>`) to the loopback fake servers.
The fake sign-in page refuses a client metadata document or redirect URI that
does not match exactly, and its token endpoint checks PKCE and the resource
parameter. Production
keeps `src/index.ts` and its public HTTPS-only checks, and its `production`
mode still ignores `TINYBOTS_ENTRY`.
`TINYBOTS_PERSIST_STATE` points the Cloudflare Vite plugin at a temporary state
directory so the repository's `.cloudflare/state` is untouched.

The rehearsal never reads, overwrites or restores a developer's own
`packages/cloud/.dev.vars` or `dev-entry.ts`. Its secrets and entry files are
ignored by git, owned only by the rehearsal, and created exclusively; if either
one already exists the script refuses to start with a clear message instead of
overwriting it. Cleanup removes only files this run created.

`SIGINT` (Ctrl-C), `SIGTERM` and `SIGHUP` (a closed terminal) run the same
idempotent cleanup as a normal exit: child process groups (Vite/workerd,
headless Chrome and the Rust node) are stopped, the rehearsal's own secrets and
entry files and temporary directory are removed, and the script exits
non-zero.

The script never launches the tray app, touches the real OS keychain or real
tinybots settings folder, starts the real `cua-driver`, installs a login item,
or runs real Codex/Claude. Fake executables (`codex`, `claude`, `cua-driver`,
`tb-echo`, `tb-slow`) live in the temporary `bin` folder and are the only
programs on the node's `PATH`. No process is left behind and the temporary
directory is removed at exit.

## Prerequisites

- macOS or Linux with Node.js 22+, pnpm 10+, and the Rust toolchain
- Chrome or Chromium (set `CHROME_PATH` if it is not in a standard location)
- Tauri v2 Linux system dependencies if you are on Linux (the same packages as
  the Rust job in CI; the headless example links the desktop crate)

## Run it

```sh
pnpm install --frozen-lockfile
pnpm run rehearse
```

The first run builds `@tinybots/web` and the headless Rust example, then walks
all twelve steps and exits non-zero on the first failure. With a warm build it
takes about half a minute; allow a couple of minutes for a cold build. To skip
the build after building once:

```sh
pnpm run rehearse -- --skip-build
```

The opt-in live check runs the same stack against two public remote MCP
servers. It is off by default because it needs outbound network access; CI
never runs it:

```sh
pnpm run rehearse -- --skip-build --live-connectors
```

Add `--live-screenshots <dir>` to save desktop and phone-width screenshots of
the real approval card and result.

Chrome's virtual WebAuthn authenticator (CDP `WebAuthn`) answers every passkey
prompt: the first passkey after the setup link, approvals, a second passkey, the
approval setting, signing back in and starting again after a reset. This is not a test of real Face ID or
Touch ID hardware.

To refresh the committed desktop and phone-size screenshots from headless
Chrome:

```sh
pnpm run rehearse -- --screenshots docs/rehearsal/screenshots
```

The screenshots under [docs/rehearsal/screenshots](rehearsal/screenshots) use
only test data (bot "Sunny", computer "rehearsal-mac", the fake model and MCP
servers, and the temporary localhost port).

## What it walks through

1. Open the one-time setup link, sign in, and add the first passkey. Check that
   the step cannot be skipped and returns after a reload; then stay signed in.
2. Set up the custom model connection and this bot's soul, send a message and
   see a streamed answer; save a bot memory and a shared memory, start a new
   chat and verify both are in the model prompt; then have the bot change its
   own soul, find the change in Learned, and undo it.
3. Create a pairing code in the web app, pair the node and see the computer
   online.
4. Confirm Files and Commands work under the deny-list defaults: read and write
   a file, run a command, and confirm a denied folder (including through `..`)
   and a denied command are refused clearly.
5. Pause and Resume while a command runs. Stop also cancels a running command,
   kills its process and leaves a stopped receipt. The web app's Resume is only
   offered for a Paused run, matching the PRD; Stop is terminal for that run.
6. Kill the node process, verify the bot reports the computer offline, restart
   the node and verify it reconnects by itself without pairing again.
7. Create a routine, run it, see the result in its chat and see its tokens on
   the Usage screen.
8. Add a connector to the fake local MCP server and enable it with Ask. Check
   that the cookie alone cannot allow a call, approve one with the passkey and
   deny another. A reload asks for the passkey again, and the
   next card counts down the time without one. Then allow one from the Inbox on
   the Deck, which asks for the passkey too.
9. Download the export from the web app, open the zip and check its contents
   and that secrets and device data are absent.
10. Remove the computer in the web app; verify the node is revoked and deletes
    its local key and credentials.
11. Add a second passkey in **Settings → Sign-in & security**, confirmed with
    the first, and change how often approving asks. Sign out and sign in with a
    passkey. Check the new device row and cookie with a short browser label, the
    sync message, and the explanation shown in a browser without WebAuthn. The
    new device shows a notice about the added passkey. Remove that passkey,
    check that Undo is refused without a passkey, then undo. Check that undoing
    its return names it first, cancel, and dismiss.
12. Add a connector to the fake sign-in endpoint. Check the one **Sign in to
    <host>** button and the separate sign-in-host line, the same-tab service
    page, and the returned connector Ready with its tools. Revoke access at the
    fake service, use **Edit connection** to test, check **Sign in again** and
    the plain message, cancel a sign-in and return to the connector, then add
    the fake service that offers no supported registration and check the
    unsupported message and its access-token fallback.
13. Let two devices in by invite and see one notice for both, without Undo. Check
    that a device cannot be removed with the cookie alone, then remove one with
    the passkey. Open a passkey reset link: loading it changes nothing;
    confirming it signs out the other device, removes every passkey and asks this
    one for a new passkey. The bot and its chats are still there, and the link
    does not work twice.

## Live public MCP servers (opt-in)

Last run: 2026-12-20, from the local rehearsal stack with the fake model
provider. Both servers were confirmed public and sign-in free from the
vendor's own documentation before the run:

- **DeepWiki** — `https://mcp.deepwiki.com/mcp`. The vendor describes the
  server as "a free, remote, no-authentication-required service" for public
  repositories: <https://docs.devin.ai/work-with-devin/deepwiki-mcp>.
- **Cloudflare docs** — `https://docs.mcp.cloudflare.com/mcp`. The vendor's
  server README says "This public documentation server does not require
  authentication" and "does not require OAuth":
  <https://github.com/cloudflare/mcp-server-cloudflare/tree/main/apps/docs-ai-search>.

What passed on both servers:

- add through the owner UI for DeepWiki and through the same API the UI calls
  for Cloudflare docs; both reached Ready;
- `initialize` negotiated protocol `2025-03-26` and both servers answered with
  an event-stream (`text/event-stream`) reply; neither server sent an
  `mcp-session-id`, so both are stateless in this version;
- DeepWiki listed 3 tools (`ask_wiki_question`, `read_wiki_contents`,
  `read_wiki_structure`), largest input schema 356 bytes, no paging cursor;
  Cloudflare docs listed 2 tools (`search_cloudflare_documentation`,
  `migrate_pages_to_workers_guide`), largest input schema 136 bytes, no paging
  cursor. DeepWiki does not mark its tools read-only; Cloudflare marks both;
- an Ask approval was shown, allowed once, and the real result appeared in chat
  and in the model tool result (`read_wiki_structure` for
  `cloudflare/workers-sdk`, and `search_cloudflare_documentation` for
  `cloudflare/workers-sdk`);
- a second approval was refused and the model was told the tool did not run;
- a real tool error was returned and shown to the model (an empty `repoName`);
- a large real result (`read_wiki_contents`, about 816 KB from the server) was
  bounded to 64 KB with the connector's own `[Output truncated.]` marker;
- plain HTTP, loopback and fragment addresses were rejected before any call;
- after restarting the local Worker (and therefore its Bot object) the saved
  connector still listed and called DeepWiki;
- removing both connectors removed their tools from the next model request.

Not tested live:

- Signing in to a real third-party service. The rehearsal uses its own fake
  authorization server; the opt-in live check still uses only public servers
  that need no sign-in.
- Paging and session-id expiry: neither public server returned a
  `nextCursor` or an `mcp-session-id`. The local fake server covers both.
- A slow or dropped real server: the public servers did not offer a way to
  induce that safely. The local fake server tests cover timeout, cancellation
  and a dropped `tools/call` connection.
- Read-only annotations for DeepWiki: the vendor does not send
  `readOnlyHint`, so tinybots treats those tools as unsafe for replay, which is
  the conservative choice.
- A real model provider and a real phone browser; the live check uses the
  rehearsal's scripted model and Chrome at 390×844 for the phone screenshot.

## What this does not cover

- A real Cloudflare deployment, custom domain, `PUBLIC_HOST` or Cloudflare
  sign-in.
- Real model providers, real ChatGPT sign-in, or real AI Gateway.
- A real remote MCP server requiring OAuth. The local fake server and its fake
  authorization server cover the flow; a token or custom header connector is
  covered by the local tests.
- Real `cua-driver` screen control, macOS Full Disk Access or
  Accessibility/Screen Recording permission prompts, the tray app settings
  window or OS login items.
- Screenshots shown in chat with `show_image`; the rehearsal has no fake
  screen tool, so the cloud, web and endpoint tests and the pull-request
  screenshots use neutral sample images instead.
- Real Codex or Claude CLI runs.
- A real phone browser; phone screenshots are Chrome with a 390×844 viewport.
