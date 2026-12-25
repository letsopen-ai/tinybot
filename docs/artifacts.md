# Sandboxed artifacts

A reply can carry two things the [card catalog](json-render-cards.md) cannot
draw: a small interactive HTML/JS page, and a Mermaid diagram. Both hold
model-written content, so both run in a sandbox with no access to the app.

The system prompt tells bots to use these only when no
[card component](json-render-cards.md) fits.

## Format

````markdown
```artifact Tip calculator height=420
<h1>Split the bill</h1>
<script>…</script>
```

```mermaid How a request is handled
flowchart TD
  A[Message] --> B[Answer]
```
````

- Only the exact tags `artifact` and `mermaid` count. ` ```html ` stays an
  ordinary code example. The [spec fence rules](json-render-cards.md) for
  indentation, blockquotes, nesting and closing apply here too.
- The title is the text after the tag, or `title="…"`. Without one, a first line
  of `<!-- title: … -->` or `%% title: …` is used. Titles are cut at 120
  characters.
- `height=N` is the starting height, clamped to 120–1200 px.
- At most 128 KB (UTF-8) each. Larger or empty ones become a `broken` block. An
  artifact past the six-block cap is kept as a code block.
- While a reply streams, a fixed line ("Making something interactive…") stands in
  for the source.
- Mermaid replies stored before this feature stay code blocks.

The message holds only `{ type: "artifact", artifactId, title, kind, height? }`.
The content is in the Bot DO table `bot_artifacts`. The newest 200 per chat and
25 MB per bot are kept, and deleting a chat deletes its artifacts. The data
export includes them as `.txt`, because an exported page opened directly would
run outside the sandbox.

## Routes

| Route | Returns |
| --- | --- |
| `GET /api/bots/:botId/artifacts/:artifactId?scheme=light\|dark` | The sandboxed document |
| `GET /api/bots/:botId/artifacts/:artifactId/source` | The source as `text/plain` |

Both use the normal device cookie (`HttpOnly`, `SameSite=Strict`). The app and
the frame's address share an origin, so the browser sends the cookie with the
frame request and no token in the address is needed. The document gets an opaque
origin, so its own requests never carry the cookie.

- Signed out: 401. Unknown bot, or an artifact of another bot: 404.
- `Sec-Fetch-Dest` other than `iframe`: 403, so a link cannot open an artifact as
  its own page and skip Run. Browsers that do not send the header are let through;
  the CSP sandbox still applies.

## Headers

HTML artifacts:

```
sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline';
style-src 'unsafe-inline'; img-src data: blob:; font-src data:;
connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none';
frame-ancestors 'self'; webrtc 'block';
require-trusted-types-for 'script'; trusted-types default
```

Diagrams use `script-src 'nonce-…'` and no Trusted Types: only our own scripts
run, so script smuggled through Mermaid's output does not.

Also set: `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`,
a `Permissions-Policy` that denies everything, and `X-Frame-Options: SAMEORIGIN`.
That last one is the only exemption from the app-wide `DENY`, and it applies only
to a successful response on the frame route.

The app's own CSP is unchanged apart from an explicit `frame-src 'self'`. That
also stops an artifact from navigating its frame to another site.

Never add `allow-same-origin`, `allow-top-navigation`, `allow-popups` or
`allow-forms`, in the header or on the iframe.

## Lockdown script

CSP alone does not stop all network use. Measured in Chromium: `webrtc 'block'`
is ignored, `connect-src` does not cover WebRTC, and `<link rel=preconnect>`
opens a connection. Removing `RTCPeerConnection` is not enough, because a nested
`srcdoc` frame gets a fresh copy.

`packages/cloud/src/http/artifact-lockdown.ts` therefore runs before the artifact
and removes WebRTC, nested frames and link elements. Trusted Types forces every
HTML string made by script through its filter. As a result, these do not work in
an artifact: `<iframe>`, `<object>`, `<embed>`, `<link>`, `document.write`, XML
parsing and customized built-in elements.

## Viewer

- HTML runs only after **Run**. Nothing is fetched before that.
- Diagrams draw on their own when close to the screen. Their frame runs our
  Mermaid code; the bot supplies only diagram text.
- **Stop** removes the frame. **Full screen** uses a popover, because moving an
  iframe in the page would restart it.
- The header always says who made it. The Run panel warns against typing
  passwords, because a page can still imitate a sign-in form.

## Messages between app and frame

| Direction | Message | Handling |
| --- | --- | --- |
| App → frame | `{ type: "theme", scheme }` | Sets `data-scheme` on `<html>` and fires `tinybots:theme` on `window` |
| Frame → app | `{ type: "ready" }` | Sent before artifact code; without it in 4 s the viewer offers "Try again" |
| Frame → app | `{ type: "resize", height }` | Clamped to 120–1200 px, 20 per second |
| Frame → app | `{ type: "suggestMessage", text }` | Up to 1500 characters, 1 per second. Fills the composer and **never sends**. Ignored from diagrams |

The app accepts a message only from its own frame's `contentWindow` with origin
`null`, and only in exactly these shapes. A suggestion keeps what the owner has
typed and replaces the artifact's previous suggestion. Artifacts call
`tinybots.suggestMessage(text)`.

## Mermaid

`mermaid` 13.0.0's own browser bundle is published as the static file
`/vendor/mermaid.min.js` (2.66 MB, 937 KB gzipped) by
`packages/web/vite-mermaid.ts`. Only a diagram frame loads it, with a nonce. A
plain `<script src>` needs no CORS header from an opaque origin. It is not in the
Worker script, which grew from 749 KB to 756 KB gzipped with this feature, or in
the app bundle. No CDN is used.

Mermaid runs with `securityLevel: "strict"`. A diagram it cannot parse shows its
source.

## Tests

- `pnpm run test:artifacts` (in CI) runs headless Chromium against the real
  headers, frame and viewer. A canary server and UDP socket record anything that
  escapes, and control pages prove they would notice. Add
  `-- --screenshots <dir>` for images.
- `scripts/rehearse.mjs` runs an artifact through the real Worker and cookie.
- `scripts/fixtures/artifacts/escapes.html` tries 109 routes back to a nested
  frame, WebRTC or a link element. Add new ideas there.
- `node scripts/check-artifacts.mjs --serve` prints addresses for checking other
  browsers by hand.

Checked by hand on 25 December 2026 with Playwright's Firefox 162 and WebKit
27.2: the probe and escape pages gave the same results, and pages and diagrams
drew. Unsandboxed control pages reached the canary in both, except that Firefox
sent no STUN packet even there, so its WebRTC result rests on the API being absent
rather than on observed traffic. Not yet checked: Safari itself, iOS and Android devices.

## Known limits

- **Host names can leak.** When an artifact tries to leave for another site,
  Chromium opens a connection before `frame-src` cancels it. No request is sent,
  but the DNS lookup and connection reveal the host name, which a hostile artifact
  could use to carry a little data. Page script cannot prevent this.
- **The lockdown is script, not a browser guarantee.** A route it does not know
  about would reopen WebRTC. Browsers without Trusted Types get a weaker version,
  because HTML strings set by script are not filtered there.
- **Endless loops.** Chromium runs sandboxed frames in another process, so the app
  stays responsive and Stop works. Other artifacts share that process and may not
  load for a few seconds afterwards. A browser without that isolation would freeze
  the tab.
- **Same site.** Artifacts share the app's host. A separate artifact domain would
  isolate better but complicates self-hosting.
