# AI Gateway screenshots (AI binding only)

These are the web app's real AI Gateway screens, captured with the live transport and a mocked
`GET /api/model/connections` capability plus a mocked model-catalog response. No product query
flag exists; a temporary local preview page used `?binding=on` / `?binding=off` only for these
captures.

- `ai-gateway-with-ai-binding.png` — the Worker AI binding is configured. Gateway ID is manual
  and keeps its saved value; models load automatically. The catalog shown was produced by running
  the real `getGatewayModelCatalog` against realistic binding rows (`id` = database UUID,
  `name` = `@cf/...` wire ID, native `properties` such as `context_window`, `function_calling`,
  `vision` and `reasoning`) and a mocked public catalog page, so the model IDs, provider,
  Recommended mark and tools/reasoning/vision metadata come from the fixed normalizer.
- `ai-gateway-without-ai-binding.png` — no AI binding: the header shows
  `Unavailable · AI binding not configured`, and the screen shows the notice instead of the
  Gateway/Model form.
- `ai-gateway-providers-without-ai-binding.png` — no AI binding: the AI providers list disables
  Cloudflare AI Gateway and shows the same notice.

Raw binding-row normalization, pagination, binding timeout, merge/dedupe and failure behavior are
covered by `packages/cloud/test/gateway-catalog.test.ts`.
