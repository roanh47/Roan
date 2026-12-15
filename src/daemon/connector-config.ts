/**
 * The synced connector config files the owner sets on a screen, never by
 * hand-editing JSON: `github.json` (the built-in GitHub tools' token),
 * `webhooks.json` (the outbound webhook) and `generate.json` (generation
 * providers). All three travel in the env (rule 9), are written owner-only,
 * and their secrets are never returned to the app — status says only
 * whether one is set. Removing a secret writes an explicit `null`
 * tombstone so the removal itself syncs (see env/preserve-secrets.ts).
 *
 * One file per config; this module is the single import surface.
 */

export {
  githubTokenStatus,
  loadGithubToken,
  removeGithubToken,
  saveGithubToken,
  type GithubTokenStatus,
} from "./github-token-config.js";
export {
  assertWebhookConfigUrl,
  loadWebhookSettings,
  removeWebhookSecret,
  saveWebhookSecret,
  saveWebhookUrl,
  webhookStatus,
  type WebhookStatus,
} from "./webhook-config.js";
export {
  generateStatus,
  removeGenerateKey,
  saveGenerateConfig,
  saveGenerateKey,
  type GeneratePatch,
  type GenerateStatus,
} from "./generate-config-store.js";
