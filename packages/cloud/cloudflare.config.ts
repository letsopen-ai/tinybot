import { bindings, defineConfig, exports } from "cf/config";

export default defineConfig(({ mode }) => {
	const publicHost = process.env.PUBLIC_HOST?.trim();
	const localDev = mode === "development" || mode === "rehearsal";
	// Keep the pre-rebrand variable working for existing local scripts; new
	// setup uses TINYBOTS_ENTRY.
	const entrypoint =
		(localDev
			? (process.env.TINYBOTS_ENTRY ?? process.env.TINYBOT_ENTRY)?.trim()
			: undefined) || "src/index.ts";

	return {
		worker: {
			// Intentionally still `tinybot-cloud`: the live Worker, its custom
			// domain and its Durable Object namespaces are bound to this name.
			// Renaming it starts a fresh Worker with empty state; the rename is
			// a separate, controlled migration step documented in docs/deploy.md.
			name: "tinybot-cloud",
			compatibilityDate: "2026-12-01",
			compatibilityFlags: [
				"nodejs_compat",
			],
			entrypoint,
			workersDev: false,
			domains: publicHost ? [publicHost] : undefined,
			assets: {
				notFoundHandling: "single-page-application",
				runWorkerFirst: true,
			},
			env: {
				HUB: bindings.durableObject({
					worker: "tinybot-cloud",
					exportName: "HubDO",
				}),
				BOT: bindings.durableObject({
					worker: "tinybot-cloud",
					exportName: "BotDO",
				}),
				// AI bindings always proxy to the remote service, so local
				// development uses the fake model entry file without AI.
				...(localDev ? {} : { AI: bindings.ai({}) }),
				ASSETS: bindings.assets(),
				SESSION_SIGNING_KEY: bindings.secret(),
				CONNECTOR_MASTER_KEY: bindings.secret(),
				// Optional secrets are declared only for local development so
				// `.dev.vars` supplies them without making them required gates
				// for the first production deploy.
				...(localDev
					? {
							CUSTOM_API_KEY: bindings.secret(),
							BOOTSTRAP_CODE_HASH: bindings.secret(),
						}
					: {}),
				...(publicHost ? { PUBLIC_HOST: bindings.text(publicHost) } : {}),
			},
			exports: {
				HubDO: exports.durableObject({
					storage: "sqlite",
				}),
				BotDO: exports.durableObject({
					storage: "sqlite",
				}),
			},
		},
	};
});
