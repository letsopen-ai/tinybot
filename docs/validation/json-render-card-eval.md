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

Re-run after the simplified fence rule, streaming, orphan, patch-key and limit fixes:
**13/14 passed (93%)**.

| Card type | EN | ZH | Pass rate |
| --- | --- | --- | --- |
| card_basic (Card + Text + Badge + Divider) | pass | pass | 2/2 (100%) |
| stack_layout (Stack + Text + Badge) | pass | pass | 2/2 (100%) |
| list_card (Card + List) | pass | pass | 2/2 (100%) |
| metrics_rows (Card + Badge + 3 KeyValue rows) | pass | pass | 2/2 (100%) |
| actions_card (Card + Text + 2 ActionButtons) | pass | pass | 2/2 (100%) |
| connector_secret (Card + ConnectorSecret) | fail | pass | 1/2 (50%) |
| plan_report (Card + Badge + List + Divider + KeyValue) | pass | pass | 2/2 (100%) |

Six card types passed in both English and Chinese, and `connector_secret`
passed Chinese. The one English `connector_secret` failure was a model JSON
mistake (missing closing brace in one patch line), not a parser or renderer
regression; the parser correctly showed the fallback. The eval also enforces
the `lists` expectation (a `List` with at least the requested number of items)
for `list_card`.
