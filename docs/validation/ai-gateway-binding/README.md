# AI Gateway screenshots

These are the web app's real AI Gateway screens, captured with the live transport and a mocked
`GET /api/model/connections` capability plus mocked model-catalog/gateway-list responses. No
product query flag exists; a temporary local preview page selected the states only for these
captures.

- `ai-gateway-with-ai-binding.png` — the Worker AI binding is configured and optional Cloudflare
  API gateway-name discovery succeeded. The picker shows live gateway names (including `tinybot`)
  and selecting one keeps the Gateway ID editable; models still load through the binding plus the
  public catalog.
- `ai-gateway-default-manual.png` — the Worker AI binding is configured but optional discovery
  credentials are absent. Gateway ID defaults to `default`; a short non-blocking hint explains
  that named discovery needs the optional Cloudflare API token with AI Gateway Metadata Read and
  account ID, while the default gateway or a manual ID still works. Models load normally.
- `ai-gateway-without-ai-binding.png` — no AI binding: the header shows
  `Unavailable · AI binding not configured`, and the screen shows the notice instead of the
  Gateway/Model form.
- `ai-gateway-providers-without-ai-binding.png` — no AI binding: the AI providers list disables
  Cloudflare AI Gateway and shows the same notice.

Raw binding-row normalization, pagination, binding timeout, default-gateway saves/checks, optional
gateway-list auth/error behavior, and merge/dedupe are covered by
`packages/cloud/test/gateway-catalog.test.ts` and `packages/cloud/test/connections.test.ts`.
