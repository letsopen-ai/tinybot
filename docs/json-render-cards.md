# Interactive reply cards (json-render)

This document is the single reference for the interactive cards a bot can put in
a chat reply. The model instructions (`packages/cloud/src/bot/system-prompt.ts`),
the parser/validator (`packages/protocol/src/reply.ts`), the web renderer
(`packages/web/src/components/ReplyContent.tsx` + `packages/web/src/lib/json-render.tsx`),
the golden fixtures (`packages/protocol/test/fixtures/cards.ts`) and the eval
script all use the same catalog and format below.

## Supported format: one ```spec fence with JSONL JSON Patch

A card is sent as **one** fenced code block whose opening line is exactly
```` ```spec ```` (case-insensitive tag). The simplified fence rule is:

- a spec fence may be indented by any amount of whitespace, but is never
  recognised inside a blockquote (a leading `>` is not whitespace);
- it closes only on a line holding just a matching fence of the same character
  and at least the same length (a `> ``` ` line inside the body does not close
  it);
- inside an open fence, nothing is stripped except the opening indentation.

The body contains **only** JSON Patch `add` operations, one JSON object per
line (json-render's JSONL streaming format):

````markdown
Here is your card.

```spec
{"op":"add","path":"/root","value":"card"}
{"op":"add","path":"/elements/card","value":{"type":"Card","props":{"title":"Trip"},"children":["seat","action"]}}
{"op":"add","path":"/elements/seat","value":{"type":"KeyValue","props":{"label":"Seat","value":"14A"},"children":[]}}
{"op":"add","path":"/elements/action","value":{"type":"ActionButton","props":{"label":"Check in"},"children":[],"on":{"press":{"action":"REPLY_ACTION","params":{"message":"Check me in"}}}}}
```
````

Rules:

- Only a real fenced code block tagged `spec` counts. Inline backticks, a
  ``` mentioned inside prose, blockquoted fences, bare fences
  (```` ``` ````), ```` ```json ```` and a ```spec line inside another code
  fence are ordinary prose. They never become a card and never become the
  fallback's raw JSON.
- At most one `spec` fence per reply. Every real spec block is found
  independently; two real fences always fail with `multiple spec fences (2)`
  and show the fallback with both specs.
- Every non-blank line inside the fence must be one JSON Patch operation with
  `op: "add"` and a path of exactly `/root` or `/elements/<id>`. `replace`,
  `remove`, `move`, `copy`, `test`, unknown ops, nested paths and unsupported
  fields are rejected explicitly. Blank lines between operations are allowed;
  pretty-printed multi-line JSON, prose, comments and a whole JSON spec object
  are not accepted.
- Limits are checked before scanning fences/applying patches: at most 160
  patch lines (blank lines count), 32,768 characters per line, 256 characters
  per path and bounded total reply/patch text.
- The root must be a `Card` or `Stack`. Only `Card` and `Stack` may have child
  ids; every other component is a leaf and must have an empty/omitted
  `children`. Unknown components, leaf children, invalid props, disallowed
  actions/keys, multiple parents, cycles, depth beyond 12 and more than 80
  elements fail strictly.
- Safe tree-shape mistakes are repaired first: missing child ids and duplicate
  child ids are dropped from a parent's `children`. An unreachable element is
  rescued only when it was clearly forgotten (never listed in any current or
  earlier patch `children`) and its intended `Card`/`Stack` container can be
  inferred unambiguously from its declared neighbours; removed/unlinked
  elements, containers next to a sibling and empty-container cases are left for
  strict validation and show the fallback.
- On any failure the parser removes the real spec fence from the prose, keeps
  the **actual inner spec text** as `rawSpec`, and the web client shows the
  fallback with a "Show raw JSON" panel containing that text. A reply with one
  valid card renders the card and removes only the spec fence from the prose.
- During streaming the server hides real spec fences (including an unclosed
  fence) and holds a trailing partial opening fence, so raw JSON never
  flickers into the chat. Prose mentions/inline backticks are never hidden.
  The hidden fence text is streamed separately as `run.spec` events (and
  `activeRun.streamSpec` in history), which the web client shows in a
  collapsed live preview until the finished card replaces it. `run.delta`
  stays prose-only, so clients that ignore `run.spec` never show raw JSON.

### Why JSONL JSON Patch (and not a whole JSON spec object)

json-render's own streaming format is JSONL JSON Patch (`parseSpecStreamLine`,
`applySpecPatch`, `splitSpecText` in `@json-render/core`). Models already emit
one `{"op":"add","path":...,"value":...}` object per line naturally, the format
can be validated and streamed incrementally, and repairs can be applied to the
tree after all patches. Supporting a second "whole JSON object" format would
create two ways to write every card, two failure modes and two sets of
instructions for the model. We therefore support exactly the JSONL JSON Patch
format and the prompt firmly tells the model to use only ```` ```spec ````.
The prompt also states explicitly that the renderer is on in every chat, so the
model never asks whether it is enabled or tells the owner to turn it on.

## Components and props

Components are presentational only. The root element must be `Card` or `Stack`,
and only `Card`/`Stack` may have children; every other component is a leaf that
rejects non-empty children in both the parser/validator and renderer.

| Component | Props | Children | Notes |
| --- | --- | --- | --- |
| `Card` | `title?: string` (max 120) | yes | Card surface / grouping container; may be root. |
| `Stack` | `gap?: "sm" \| "md" \| "lg"` | yes | Vertical layout; may be root. |
| `Text` | `text: string` (max 2000) | no | Paragraph of prose. |
| `Badge` | `label: string` (max 120) | no | Small status label. |
| `KeyValue` | `label: string` (max 120), `value: string` (max 500) | no | Labelled value / metric row. |
| `List` | `items: string[]` (max 20 items, each max 500 chars) | no | Bulleted list. |
| `Divider` | `{}` (no props) | no | Visual separator. |
| `ActionButton` | `label: string` (1–80), `variant?: "primary" \| "subtle"` | no | Requires `on.press = {action:"REPLY_ACTION", params:{message: string (1–1500)}}`. The click sends `message` as an ordinary user message. Reserved authority labels (approve, deny, pause, resume, stop, undo, restore, retry, pin, unpin, reconnect, receipt) are rejected. |
| `ConnectorSecret` | `provider: "github"` | no | Typed allowlisted setup card; masked token field saves directly to the Hub, never through chat. No token, URL, connector id, field name, header, state or action binding is allowed. |

Every element object is `{"type": ..., "props": {...}, "children": [...]}`;
only `ActionButton` may add `"on"`. Forbidden keys (`watch`, `onSuccess`,
`onError`, `__proto__`, `constructor`, `prototype`, arbitrary spec state) are
rejected. Limits: 80 elements, depth 12, 160 patch lines, 32,768 characters per
patch line, 256 characters per patch path.

### Supported card set / golden fixtures

The golden fixtures in `packages/protocol/test/fixtures/cards.ts` cover every
component and the common card combinations:

- `card_basic`: Card + Text + Badge + Divider.
- `stack_layout`: Stack root + nested Stack + Text + Badge.
- `list_card`: Card + List.
- `metrics_rows`: Card + Badge + KeyValue metric rows (the table/metric row
  presentation; there is no separate Table or Metric component in the catalog).
- `actions_card`: Card + Text + primary/subtle ActionButtons.
- `connector_secret`: Card + ConnectorSecret (GitHub).
- `plan_report`: plan/report card with sections: Badge, Text headings, Divider,
  Lists and KeyValue timeline rows.
- `chinese_report`: Chinese text, list, badge, divider and metric row.
- `long_content`: long Text and a large List that must wrap safely.

## Tests and evals

- Protocol parser/validator tests: `pnpm --filter @tinybots/protocol test`
  (`packages/protocol/test/json-render-cards.test.ts` covers every golden
  fixture, multiple accepted reply shapes, prose/inline backticks, fence
  mentions, CRLF, any-indentation/list fences, ignored blockquote fences,
  quoted lines inside bodies, two real blocks in one list, unclosed and
  streaming partial fences (including never hiding an ordinary closing fence),
  every-character streaming split checks, Chinese, long content, strict patch
  ops/paths/limits (blank lines counted), root/leaf rules, orphan repair
  restrictions, shared reserved labels, HTML-safe fallback raw text and
  removed-orphan fallback).
- Web render tests: `pnpm --filter @tinybots/web test`
  (`packages/web/test/json-render-cards.test.tsx` renders every golden fixture
  and fallback cases against the real `ReplyContent`).
- Headless Chrome light/dark checks and screenshots:
  `pnpm run test:cards` (add `-- --screenshots <dir>` to write PNGs).
- Real-model eval (on demand, not CI): `node scripts/eval-reply-cards.mjs`.
  See `node scripts/eval-reply-cards.mjs --help` for provider environment
  variables for the ChatGPT/Codex connection and the AI Gateway default. The
  latest recorded results are in `docs/validation/json-render-card-eval.md`.
