# Reply card real-model eval — 2026-12-23

Script: `node scripts/eval-reply-cards.mjs` (on demand, not in CI). Each model
reply is run through the real `parseReplyText` parser, strict catalog
validation/repair and the real React `ReplyContent` renderer via Vite SSR.
Card types are exercised with realistic English and Chinese prompts.

## ChatGPT/Codex connection default (`gpt-6.2-sol`)

Command: `node scripts/eval-reply-cards.mjs --models chatgpt --concurrency 1 --out /tmp/eval-chatgpt.md`

The local ChatGPT/Codex provider was unavailable on this run, so all 14/14
requests failed before reaching the parser (provider errors, not card
parse/render failures). No ChatGPT/Codex pass rate is reported until the
connection is available; rerun the command above in an authenticated
environment to measure it.

## AI Gateway default (`@cf/deepseek-ai/deepseek-v4.1-flash-1214`)

This environment had no Cloudflare Workers AI credentials, so the eval used the
local OpenAI-compatible route for the same DeepSeek V4.1 Flash model:

```sh
TINYBOTS_EVAL_GATEWAY_BASE_URL=http://127.0.0.1:3425/v1 \
TINYBOTS_EVAL_GATEWAY_MODEL=auto/deepseek-v4.1-flash \
node scripts/eval-reply-cards.mjs --models gateway --concurrency 2 --retries 1 \
  --out /tmp/eval-gateway-final.md
```

Re-run after the strict add-only patch, root/leaf, list-fence and limit fixes:
**14/14 passed (100%)**.

| Card type | EN | ZH | Pass rate |
| --- | --- | --- | --- |
| card_basic (Card + Text + Badge + Divider) | pass | pass | 2/2 (100%) |
| stack_layout (Stack + Text + Badge) | pass | pass | 2/2 (100%) |
| list_card (Card + List) | pass | pass | 2/2 (100%) |
| metrics_rows (Card + Badge + 3 KeyValue rows) | pass | pass | 2/2 (100%) |
| actions_card (Card + Text + 2 ActionButtons) | pass | pass | 2/2 (100%) |
| connector_secret (Card + ConnectorSecret) | pass | pass | 2/2 (100%) |
| plan_report (Card + Badge + List + Divider + KeyValue) | pass | pass | 2/2 (100%) |

All 7 card types passed in both English and Chinese; every reply used one
real ```spec fence with JSON Patch `add` lines and rendered without fallback.
The eval now also enforces the `lists` expectation (a `List` with at least the
requested number of items) for `list_card`.
