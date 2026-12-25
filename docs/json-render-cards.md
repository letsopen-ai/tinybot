# Interactive reply cards (json-render)

This document is the single reference for the interactive cards a bot can put in
a chat reply. The model instructions (`packages/cloud/src/bot/system-prompt.ts`),
the parser/validator (`packages/protocol/src/reply.ts`), the web renderer
(`packages/web/src/components/ReplyContent.tsx` + `packages/web/src/lib/json-render.tsx`),
the golden fixtures (`packages/protocol/test/fixtures/cards.ts`) and the eval
script all use the same catalog and format below.

## Supported format: ```spec fences with JSONL JSON Patch

Each card is sent as its own fenced code block whose opening line is exactly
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
- A reply may hold several `spec` fences. Each is parsed on its own (see
  [Reply blocks](#reply-blocks)). The model prompt allows up to 6.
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
- A failed fence becomes a "broken" block: the **actual inner spec text** is
  kept (up to 64,000 characters) behind a "Show raw JSON" panel, and the prose
  and other cards around it are unaffected.
- During streaming the server hides real spec fences (including an unclosed
  fence) and holds a trailing partial opening fence, so raw JSON never appears
  as prose. See [Live rendering](#live-rendering).

## When a bot uses a card

The model instructions are UI first: options, comparisons, steps, plans, status,
numbers, dates and questions for the owner are drawn as cards; greetings, quick
facts, yes/no answers and short opinions stay plain text. A reply leads with one
short sentence, has at most one primary button and never imitates a component,
approval or secret field with text. `node scripts/eval-reply-cards.mjs --suite
ui-choice` measures this with prompts that never name a component; results are
in `docs/validation/ui-first-eval.md`.

## Live rendering

- The fence text is streamed separately as `run.spec` events (and
  `activeRun.streamSpec` in history). `run.delta` stays prose-only, so clients
  that ignore `run.spec` never show raw JSON.
- In that stream each fence starts with a header line: U+001E followed by the
  number of prose characters before the fence. The stream stays append-only, and
  the client uses the headers to draw prose and cards in the finished order with
  the finished block ids (`parseStreamingReply`).
- Each complete line is drawn as it arrives. An element is shown only if it
  passes the finished card's per-element rules; a listed child that has not
  arrived is a placeholder; bad lines are skipped. The stored reply is still
  decided by the full parser.
- Nothing can act while streaming: buttons are disabled and the connector token
  field is a placeholder.
- The raw JSON is behind a collapsed "View source" toggle.
- The stored message takes over the streaming bubble's element (keyed by run
  id), so cards are updated in place.

## Repair and degradation

Line repairs (a line that does not parse as JSON):

- one extra closing brace is removed;
- otherwise up to three closing braces are appended. The completed line is
  accepted only if the whole card then validates with no element degraded.
  Lines carrying an `ActionButton`, a `ConnectorSecret` or an `on` binding are
  never completed this way.

Per element, for the presentational components (`Card`, `Stack`, `Text`,
`Badge`, `KeyValue`, `List`, `Divider`):

- unknown props are dropped;
- numbers and booleans become strings where a string is expected (including
  `List` items);
- an unreadable optional prop on a container is dropped;
- a leaf that still cannot be read becomes a muted "Part of this card couldn't
  be shown." line. A card with no readable leaf at all fails.

These stay strict and fail the whole card: `ActionButton` and
`ConnectorSecret` props, `on` bindings (including `on`, `action` or `params`
misplaced in props), dangerous keys, unknown component types or element fields,
leaf children, cycles, multiple parents, and every length, count, line, path and
depth limit.

## Reply blocks

A reply with at least one fence is stored as ordered `blocks` on the message:

| Block | Fields |
| --- | --- |
| `text` | `markdown`: prose between fences, rendered as Markdown |
| `ui` | `spec`, `repaired?` |
| `artifact` | `artifactId`, `title`, `kind`, `height?`: see [Sandboxed artifacts](artifacts.md) |
| `broken` | `raw`, `reason`, `source?` |

- Each assistant turn of a run is split separately, so a fence left open before
  a tool call cannot swallow the text after it.
- At most 6 blocks per run. From the sixth block on, the rest is kept as one
  `text` block (cards become plain text there, with no live buttons).
- `message.text` holds the prose plus a plain-text projection of each card, so
  a card-only reply still has text for previews and notifications.
- A click posts `{blockId, elementId}` and is validated against that stored
  block of that message.
- Older messages have `rich` / `richFallback` instead of `blocks`. They are
  still read as stored (no migration), and their clicks post only `elementId`.

## Button clicks

- The button shows its label. When `message` differs from the label (ignoring
  case and surrounding space), the exact message is shown under it.
- A tap is stored as an ordinary user message with `via: "button"`, and the
  model is told it came from its own button and is never approval. The chat
  bubble shows only the message. Retrying a failed run re-sends the text
  without this mark.
- Approvals come only from their own controls, never from chat text.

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

Components are presentational only (except `ActionButton` and `ConnectorSecret`). The root element must be `Card` or `Stack`,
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
| `ActionButton` | `label: string` (1–80), `variant?: "primary" \| "subtle"` | no | Requires `on.press = {action:"REPLY_ACTION", params:{message: string (1–1500)}}`. The click sends `message` as an ordinary user message. Reserved authority labels are rejected (see below). |
| `ConnectorSecret` | `provider: "github"` | no | Typed allowlisted setup card; masked token field saves directly to the Hub, never through chat. No token, URL, connector id, field name, header, state or action binding is allowed. |

Reserved authority labels (`RESERVED_AUTHORITY_LABELS`: approve, allow once,
always allow, grant access, authorize, deny, reject, stop, undo, 批准, 同意,
允许, 拒绝 and others) are compared after folding compatibility forms (NFKD),
removing invisible characters, accents, emoji, punctuation and spaces, and
folding case and common Cyrillic/Greek look-alikes. The whole label must match,
so "Stop the timer" is allowed. This is a second layer: real approvals are
separate controls that replies cannot draw.

Every element object is `{"type": ..., "props": {...}, "children": [...]}`;
only `ActionButton` may add `"on"`. Forbidden keys (`watch`, `onSuccess`,
`onError`, `__proto__`, `constructor`, `prototype`, arbitrary spec state) are
rejected. Limits: 80 elements, depth 12, 160 patch lines, 32,768 characters per
patch line, 256 characters per patch path (element and depth limits are per
card).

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

`REPLY_SCENARIOS` in the same file adds whole replies: prose with a card, two
cards, a broken card between Markdown prose, and a button whose message differs
from its label.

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
- Block, repair, degradation and label rules:
  `packages/protocol/test/reply-blocks.test.ts`.
- Headless Chrome light/dark checks at 900px and 390px, and screenshots:
  `pnpm run test:cards` (add `-- --screenshots <dir>` to write PNGs). It
  includes a mid-stream card (`streaming_card`).
- Real-model eval (on demand, not CI): `node scripts/eval-reply-cards.mjs`.
  See `node scripts/eval-reply-cards.mjs --help` for provider environment
  variables for the ChatGPT/Codex connection and the AI Gateway default. The
  latest recorded results are in `docs/validation/json-render-card-eval.md`.
