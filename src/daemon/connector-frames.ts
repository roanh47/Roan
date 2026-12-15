import {
  generateStatus,
  githubTokenStatus,
  removeGenerateKey,
  removeGithubToken,
  removeWebhookSecret,
  saveGenerateConfig,
  saveGenerateKey,
  saveGithubToken,
  saveWebhookSecret,
  saveWebhookUrl,
  webhookStatus,
  type GeneratePatch,
} from "./connector-config.js";

/**
 * The control frames behind the connector config screens: the built-in
 * GitHub tools token, the outbound webhook and the generation providers.
 * Secrets go in and never come back out — every reply carries status only
 * (`signedIn`, `secretSet`, `apiKeySet` booleans). A mutation is published
 * into the chain env immediately, awaited, so the reply means every device
 * will see it, not just this one (rule 9).
 */

export const CONNECTOR_FRAME_KINDS: ReadonlySet<string> = new Set([
  "github_token_status",
  "github_token_set",
  "github_token_remove",
  "webhook_config_status",
  "webhook_config_save",
  "webhook_secret_set",
  "webhook_secret_remove",
  "generate_config_status",
  "generate_config_save",
  "generate_key_set",
  "generate_key_remove",
]);

export interface ConnectorFrameDeps {
  readonly home: string;
  /** Publish the env into the chain now; a no-op before a chain exists. */
  readonly publish: () => Promise<void>;
}

function text(data: Record<string, unknown>, field: string): string {
  const value = data[field];
  return typeof value === "string" ? value : "";
}

function generatePatch(data: Record<string, unknown>): GeneratePatch {
  const patch: {
    -readonly [K in keyof GeneratePatch]: GeneratePatch[K];
  } = {};
  for (const field of ["backend", "imageBackend", "videoBackend", "musicBackend", "baseUrl", "model"] as const) {
    if (data[field] !== undefined) {
      if (typeof data[field] !== "string") throw new Error(`${field} must be text`);
      patch[field] = data[field];
    }
  }
  for (const field of ["timeoutMs", "pollIntervalMs", "maxBytes"] as const) {
    if (data[field] !== undefined) {
      if (data[field] !== null && typeof data[field] !== "number") {
        throw new Error(`${field} must be a number, or empty`);
      }
      patch[field] = data[field] as number | null;
    }
  }
  if (data["workflow"] !== undefined) {
    const workflow = data["workflow"];
    if (workflow !== null && (typeof workflow !== "object" || Array.isArray(workflow))) {
      throw new Error("the workflow must be a ComfyUI workflow object, or empty to clear it");
    }
    patch.workflow = workflow as Record<string, unknown> | null;
  }
  return patch;
}

/**
 * Handle one connector frame, or return null when the kind is not ours.
 * Errors are replies, not throws, and never contain a secret value.
 */
export async function handleConnectorFrame(
  kind: string,
  data: Record<string, unknown>,
  deps: ConnectorFrameDeps,
): Promise<Record<string, unknown> | null> {
  if (!CONNECTOR_FRAME_KINDS.has(kind)) return null;
  const home = deps.home;
  try {
    switch (kind) {
      case "github_token_status":
        return { ok: true, github: await githubTokenStatus(home) };
      case "github_token_set":
        await saveGithubToken(home, text(data, "token"));
        break;
      case "github_token_remove":
        await removeGithubToken(home);
        break;
      case "webhook_config_status":
        return { ok: true, webhook: await webhookStatus(home) };
      case "webhook_config_save":
        await saveWebhookUrl(home, text(data, "url"));
        break;
      case "webhook_secret_set":
        await saveWebhookSecret(home, text(data, "secret"));
        break;
      case "webhook_secret_remove":
        await removeWebhookSecret(home);
        break;
      case "generate_config_status":
        return { ok: true, generate: await generateStatus(home) };
      case "generate_config_save":
        await saveGenerateConfig(home, generatePatch(data));
        break;
      case "generate_key_set":
        await saveGenerateKey(home, text(data, "apiKey"));
        break;
      case "generate_key_remove":
        await removeGenerateKey(home);
        break;
      default:
        return null;
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }

  // Saved on this device; now make it every device's. A publish failure is
  // reported, not hidden — the env loop retries, but the owner should know
  // the change has not travelled yet.
  try {
    await deps.publish();
  } catch (error) {
    return {
      ok: false,
      error: `saved on this device, but publishing to your other devices failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    };
  }
  if (kind.startsWith("github_")) return { ok: true, github: await githubTokenStatus(home) };
  if (kind.startsWith("webhook_")) return { ok: true, webhook: await webhookStatus(home) };
  return { ok: true, generate: await generateStatus(home) };
}
