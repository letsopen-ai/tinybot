# UI-first prompt eval — 2026-12-25

`node scripts/eval-reply-cards.mjs --suite ui-choice` asks 12 things in English
and Chinese without naming any component: 7 structured asks that should be drawn
as UI and 5 conversational ones that should stay plain text. A structured ask
passes when the reply has at least one card, no broken card, at most 6 blocks
and at most one primary button. A conversational ask passes when it has no
```spec block. "Before" is the prompt at `9335563`; "after" is the UI-first
prompt. Every prompt is synthetic and each cell is a single sample, so expect
run-to-run variation.

## What ran

| Model | Route | Before | After |
| --- | --- | --- | --- |
| DeepSeek V4.1 Flash | local OpenAI-compatible route | ran | ran |
| GLM-5.3 | local OpenAI-compatible route | ran | ran |
| ChatGPT/Codex `gpt-6.2-sol` | `codex exec` | **not measured**: 24/24 requests hit the account usage limit | not run |

No Cloudflare Workers AI credentials were available, so the AI Gateway itself
was not exercised.

## Summary

| Model, prompt | Structured asks drawn as UI | Conversational asks kept plain | Passed |
| --- | --- | --- | --- |
| DeepSeek, before | 1/14 | 10/10 | 11/24 |
| DeepSeek, after | 14/14 | 10/10 | 23/24 |
| GLM, before | 6/14 | 10/10 | 16/24 |
| GLM, after | 14/14 | 10/10 | 22/24 |

## Per case

| Case | Wants | DeepSeek before (EN / ZH) | DeepSeek after | GLM before | GLM after |
| --- | --- | --- | --- | --- | --- |
| compare_options | UI | text only / text only | pass / pass | text only / pass | 3 primary buttons / pass |
| how_to_steps | UI | text only / text only | pass / pass | text only / text only | bad JSON line / pass |
| status_report | UI | text only / text only | pass / pass | pass / pass | pass / pass |
| budget_numbers | UI | pass / text only | pass / pass | pass / pass | pass / pass |
| schedule_dates | UI | text only / text only | pass / pass | pass / text only | pass / pass |
| question_for_owner | UI | text only / text only | pass / pass | text only / text only | pass / pass |
| recommendation | UI | text only / text only | pass / bad JSON line | text only / text only | pass / pass |
| greeting | text | pass / pass | pass / pass | pass / pass | pass / pass |
| quick_fact | text | pass / pass | pass / pass | pass / pass | pass / pass |
| yes_no | text | pass / pass | pass / pass | pass / pass | pass / pass |
| short_opinion | text | pass / pass | pass / pass | pass / pass | pass / pass |
| thanks | text | pass / pass | pass / pass | pass / pass | pass / pass |

## Component-named cards (`--suite cards`), after

DeepSeek V4.1 Flash 14/14. GLM-5.3 13/14 (one English `plan_report` with bad
JSON lines).

## Notes

- The remaining failures with cards are mostly malformed patch lines: `props`
  not closed before `children`, or a missing final brace on a button line. The
  prompt now says how to close them. A missing brace on a button line is never
  repaired, by design.
- GLM once used three primary buttons despite the one-primary rule. The renderer
  does not enforce it.

## Reproduce

```sh
TINYBOTS_EVAL_GATEWAY_BASE_URL=http://127.0.0.1:3425/v1 \
TINYBOTS_EVAL_GATEWAY_MODEL=auto/deepseek-v4.1-flash \
node scripts/eval-reply-cards.mjs --suite ui-choice --models gateway
```

## Phase 2a: display catalog and schema-generated prompt — 2026-12-25

Same two suites on the Phase 2a prompt, DeepSeek V4.1 Flash and GLM-5.3 through
the local OpenAI-compatible route, one sample per cell. The eval now offers the
`ui_help` tool, as the bot does. ChatGPT/Codex and the AI Gateway were not run.

| Model | `ui-choice` (structured as UI / conversational plain / passed) | `cards` |
| --- | --- | --- |
| DeepSeek | 14/14 drew UI (13 passed) / 10/10 / 23/24 | 12/14 |
| GLM | 14/14 drew UI (14 passed) / 10/10 / 24/24 | 11/14 |

- The one `ui-choice` failure is a malformed patch line (DeepSeek, Chinese
  `recommendation`).
- All five `cards` failures are "missing KeyValue": the case asks for `KeyValue`
  rows by name and the model drew one `KeyValues` (or another data element),
  which the prompt prefers. The cards rendered.
- Models did pick the new components unprompted: `Table`, `Callout`, `Steps`,
  `Metrics`, `Chart`, `Progress` and `Timeline` all appear in `ui-choice`.

A first run, before two prompt changes, scored 22/24 and 8/14 (DeepSeek) and
19/24 and 8/14 (GLM). It showed models omitting `variant` (which means primary;
up to 14 primary buttons in one reply), GLM putting an element object at
`/root`, and replies that were only a tool call because the eval offered no
`ui_help`. The renderer now allows one primary button per reply regardless.

Static UI guide size (o200k tokens): 1,394 before, 1,269 after.
