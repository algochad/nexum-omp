/**
 * Nexum (Dialagram) provider extension for omp.
 *
 * Registers `nexum` as a first-class provider backed by the Dialagram router
 * (OpenAI-compatible wire at https://dialagram.me/router/v1):
 *
 * - `/login nexum` prompts for an API key, validates it against /v1/models,
 *   and stores it in the auth store. Run it once per key: every stored
 *   credential participates in omp's multi-account selection/rotation.
 * - No `NEXUM_API_KEY` env fallback: extension providers cannot register one
 *   (see the `authHeader` note below), so authenticate with `/login nexum`.
 * - Model list is the router catalog in KNOWN_CATALOG, re-discovered live
 *   from GET /v1/models (`omp models refresh nexum` forces a re-fetch).
 */
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";

const PROVIDER_ID = "nexum";
const BASE_URL = "https://dialagram.me/router/v1";
const DEFAULT_MAX_TOKENS = 16000;

/**
 * Router catalog as of 2026-12-17 (GET /v1/models): id, display name, context window.
 */
const KNOWN_CATALOG: ReadonlyArray<readonly [id: string, name: string, contextWindow: number]> = [
	["nexum-router", "Nexum Router", 200_000],
	["deepseek-v4.1-flash", "DeepSeek V4.1 Flash", 200_000],
	["xiaomi-mimo-2.6", "Xiaomi Mimo 2.6", 200_000],
	["xiaomi-mimo-2.5", "Xiaomi Mimo 2.5", 200_000],
	["qwen-3.7-plus", "Qwen 3.7 Plus", 500_000],
	["qwen-3.7-plus-thinking", "Qwen 3.7 Plus Thinking", 500_000],
	["qwen-3.7-max", "Qwen 3.7 Max", 500_000],
	["qwen-3.7-max-thinking", "Qwen 3.7 Max Thinking", 500_000],
	["qwen-3.8-max", "Qwen 3.8 Max", 500_000],
	["qwen-3.8-max-thinking", "Qwen 3.8 Max Thinking", 500_000],
	["qwen-4-max", "Qwen 4 Max", 500_000],
	["qwen-4-max-thinking", "Qwen 4 Max Thinking", 500_000],
	["qwen-3.5-omni-plus", "Qwen 3.5 Omni Plus", 500_000],
];

interface RouterModelEntry {
	id?: unknown;
	display_name?: unknown;
	owned_by?: unknown;
	context_window?: unknown;
	context_length?: unknown;
	max_input_tokens?: unknown;
	max_output_tokens?: unknown;
	limit?: { context?: unknown; output?: unknown };
}

/** Coerce an unknown router field to a positive finite number. */
function positiveNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** Coerce an unknown router field to a non-empty trimmed string. */
function nonEmptyString(value: unknown): string | undefined {
	const text = typeof value === "string" ? value.trim() : "";
	return text.length > 0 ? text : undefined;
}

async function fetchRouterModels(apiKey: string): Promise<RouterModelEntry[]> {
	const response = await fetch(`${BASE_URL}/models`, {
		headers: { Authorization: `Bearer ${apiKey}` },
		signal: AbortSignal.timeout(15_000),
	});
	if (!response.ok) {
		throw new Error(`Dialagram router rejected the request (HTTP ${response.status})`);
	}
	const payload = (await response.json()) as { data?: unknown };
	if (!Array.isArray(payload.data)) {
		throw new Error("Dialagram router returned an unexpected /v1/models payload");
	}
	return payload.data.filter((entry): entry is RouterModelEntry => entry !== null && typeof entry === "object");
}

export default function nexumProvider(pi: ExtensionAPI): void {
	pi.registerProvider(PROVIDER_ID, {
		baseUrl: BASE_URL,
		api: "openai-completions",
		// No `apiKey` here on purpose. `apiKey` is registered as a *config
		// override*, which outranks stored credentials in the auth cascade
		// (runtime > config > OAuth > login key > env > stored key), so setting
		// it to "NEXUM_API_KEY" pinned every request to that one env key, killed
		// multi-key rotation, and 401'd with the literal string when the env var
		// was unset. `ProviderConfig` has no `envKeys` field, so an
		// extension-registered provider cannot get a real env fallback; leaving
		// it unset lets the cascade reach the `/login` credentials in the store,
		// which is what enables session stickiness, cross-session round-robin,
		// and automatic rotation to a sibling key on usage-limit hits.
		authHeader: true,
		oauth: {
			name: "Nexum (Dialagram)",
			async login(callbacks) {
				callbacks.onProgress?.("Paste a Nexum/Dialagram API key (dgr_…)");
				const raw = await callbacks.onPrompt({
					message: "Nexum API key",
					placeholder: "dgr_live_…",
					secret: true,
				});
				const apiKey = raw.trim();
				if (!apiKey) throw new Error("No API key provided");
				callbacks.onProgress?.("Validating key against the Dialagram router…");
				await fetchRouterModels(apiKey);
				callbacks.onProgress?.("Key accepted");
				return apiKey;
			},
		},
		// Static fallback so `omp models nexum` lists the known catalog even
		// when the router is unreachable or the key is invalid; live discovery
		// replaces/augments these on successful fetch.
		models: KNOWN_CATALOG.map(([id, name, contextWindow]) => ({
			id,
			name,
			reasoning: true,
			input: ["text", "image"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow,
			maxTokens: DEFAULT_MAX_TOKENS,
		})),
		async fetchDynamicModels(apiKey) {
			if (!apiKey) return [];
			const entries = await fetchRouterModels(apiKey);
			return entries.flatMap(entry => {
				const id = nonEmptyString(entry.id);
				if (!id) return [];
				const name = nonEmptyString(entry.display_name) ?? id;
				const contextWindow =
					positiveNumber(entry.context_window) ??
					positiveNumber(entry.limit?.context) ??
					positiveNumber(entry.context_length) ??
					200_000;
				const maxTokens =
					positiveNumber(entry.max_output_tokens) ?? positiveNumber(entry.limit?.output) ?? DEFAULT_MAX_TOKENS;
				return [
					{
						id,
						name,
						reasoning: true,
						input: ["text", "image"] as const,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
						contextWindow,
						maxTokens,
					},
				];
			});
		},
	});
}
