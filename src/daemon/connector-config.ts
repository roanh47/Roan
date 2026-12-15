import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * The synced connector config files the owner sets on a screen, never by
 * hand-editing JSON: `github.json` (the built-in GitHub tools' token),
 * `webhooks.json` (the outbound webhook) and `generate.json` (generation
 * providers). All three travel in the env (rule 9), are written owner-only,
 * and their secrets are never returned to the app — status says only
 * whether one is set. Removing a secret writes an explicit `null`
 * tombstone so the removal itself syncs (see env/preserve-secrets.ts).
 */

type Json = Record<string, unknown>;

interface ReadResult {
  readonly value: Json;
  /** Why the file could not be read as an object, or null. Never its content. */
  readonly problem: string | null;
}

async function readJson(home: string, file: string): Promise<ReadResult> {
  let raw: string;
  try {
    raw = await readFile(join(home, file), "utf8");
  } catch {
    return { value: {}, problem: null };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { value: {}, problem: `${file} is not a JSON object` };
    }
    return { value: parsed as Json, problem: null };
  } catch {
    return { value: {}, problem: `${file} is not valid JSON` };
  }
}

/** Owner-only write, chmod after: an existing loose file keeps its mode otherwise. */
async function writeJson(home: string, file: string, value: Json): Promise<void> {
  await mkdir(home, { recursive: true });
  const target = join(home, file);
  await writeFile(target, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  await chmod(target, 0o600).catch(() => undefined);
}

function secretOf(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Merge a patch into a config file, refusing to overwrite a malformed one. */
async function patchJson(home: string, file: string, patch: (value: Json) => void): Promise<void> {
  const current = await readJson(home, file);
  if (current.problem !== null) {
    throw new Error(`${current.problem}; remove the file or fix it before saving here`);
  }
  patch(current.value);
  await writeJson(home, file, current.value);
}

// --- GitHub tools token (`github.json`) -------------------------------------

export interface GithubTokenStatus {
  readonly signedIn: boolean;
  readonly problem: string | null;
}

export async function githubTokenStatus(home: string): Promise<GithubTokenStatus> {
  const { value, problem } = await readJson(home, "github.json");
  return { signedIn: secretOf(value["token"]) !== null, problem };
}

/** The token itself, for the tool that calls GitHub. Never for the app. */
export async function loadGithubToken(home: string): Promise<string | null> {
  const { value } = await readJson(home, "github.json");
  return secretOf(value["token"]);
}

export async function saveGithubToken(home: string, token: string): Promise<void> {
  const clean = token.trim();
  if (clean.length === 0) throw new Error("the token is empty");
  await patchJson(home, "github.json", (value) => {
    value["token"] = clean;
  });
}

export async function removeGithubToken(home: string): Promise<void> {
  const { value } = await readJson(home, "github.json");
  value["token"] = null;
  await writeJson(home, "github.json", value);
}

// --- Outbound webhook (`webhooks.json`) -------------------------------------

export interface WebhookStatus {
  readonly url: string;
  readonly secretSet: boolean;
  readonly problem: string | null;
}

function outboundOf(value: Json): Json {
  const outbound = value["outbound"];
  return typeof outbound === "object" && outbound !== null && !Array.isArray(outbound)
    ? (outbound as Json)
    : {};
}

export async function webhookStatus(home: string): Promise<WebhookStatus> {
  const { value, problem } = await readJson(home, "webhooks.json");
  const outbound = outboundOf(value);
  return { url: textOf(outbound["url"]), secretSet: secretOf(outbound["secret"]) !== null, problem };
}

/** Url and secret for the send_webhook tool. Never for the app. */
export async function loadWebhookSettings(
  home: string,
): Promise<{ url?: string; secret?: string } | null> {
  const { value } = await readJson(home, "webhooks.json");
  const outbound = outboundOf(value);
  const url = secretOf(outbound["url"]);
  const secret = secretOf(outbound["secret"]);
  if (url === null && secret === null) return null;
  return { ...(url === null ? {} : { url }), ...(secret === null ? {} : { secret }) };
}

/** https only, no credentials in the url; the error never echoes the url. */
export function assertWebhookConfigUrl(raw: string): string {
  const clean = raw.trim();
  if (clean.length === 0) return "";
  let url: URL;
  try {
    url = new URL(clean);
  } catch {
    throw new Error("the webhook address is not a valid URL");
  }
  if (url.protocol !== "https:") throw new Error("the webhook address must start with https://");
  if (url.username !== "" || url.password !== "") {
    throw new Error("the webhook address must not contain a user name or password");
  }
  return clean;
}

export async function saveWebhookUrl(home: string, rawUrl: string): Promise<void> {
  const url = assertWebhookConfigUrl(rawUrl);
  await patchJson(home, "webhooks.json", (value) => {
    const outbound = outboundOf(value);
    if (url.length === 0) delete outbound["url"];
    else outbound["url"] = url;
    value["outbound"] = outbound;
  });
}

export async function saveWebhookSecret(home: string, secret: string): Promise<void> {
  const clean = secret.trim();
  if (clean.length === 0) throw new Error("the secret is empty");
  await patchJson(home, "webhooks.json", (value) => {
    const outbound = outboundOf(value);
    outbound["secret"] = clean;
    value["outbound"] = outbound;
  });
}

export async function removeWebhookSecret(home: string): Promise<void> {
  const { value } = await readJson(home, "webhooks.json");
  const outbound = outboundOf(value);
  outbound["secret"] = null;
  value["outbound"] = outbound;
  await writeJson(home, "webhooks.json", value);
}

// --- Generation (`generate.json`) -------------------------------------------

export interface GenerateStatus {
  readonly backend: string;
  readonly imageBackend: string;
  readonly videoBackend: string;
  readonly musicBackend: string;
  readonly baseUrl: string;
  readonly model: string;
  readonly timeoutMs: number | null;
  readonly pollIntervalMs: number | null;
  readonly maxBytes: number | null;
  readonly workflowSet: boolean;
  readonly apiKeySet: boolean;
  readonly problem: string | null;
}

function numberOf(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

export async function generateStatus(home: string): Promise<GenerateStatus> {
  const { value, problem } = await readJson(home, "generate.json");
  const workflow = value["workflow"];
  return {
    backend: textOf(value["backend"]),
    imageBackend: textOf(value["imageBackend"]),
    videoBackend: textOf(value["videoBackend"]),
    musicBackend: textOf(value["musicBackend"]),
    baseUrl: textOf(value["baseUrl"]),
    model: textOf(value["model"]),
    timeoutMs: numberOf(value["timeoutMs"]),
    pollIntervalMs: numberOf(value["pollIntervalMs"]),
    maxBytes: numberOf(value["maxBytes"]),
    workflowSet: typeof workflow === "object" && workflow !== null && !Array.isArray(workflow),
    apiKeySet: secretOf(value["apiKey"]) !== null,
    problem,
  };
}

export interface GeneratePatch {
  readonly backend?: string;
  readonly imageBackend?: string;
  readonly videoBackend?: string;
  readonly musicBackend?: string;
  readonly baseUrl?: string;
  readonly model?: string;
  readonly timeoutMs?: number | null;
  readonly pollIntervalMs?: number | null;
  readonly maxBytes?: number | null;
  /** A ComfyUI workflow object to store, or null to clear the stored one. */
  readonly workflow?: Json | null;
}

const BACKEND_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

function assertBackend(field: string, raw: string): string {
  const clean = raw.trim();
  if (clean.length > 0 && !BACKEND_NAME.test(clean)) {
    throw new Error(`${field} must be a provider name like comfyui or openai-images, or empty`);
  }
  return clean;
}

function assertBaseUrl(raw: string): string {
  const clean = raw.trim();
  if (clean.length === 0) return "";
  let url: URL;
  try {
    url = new URL(clean);
  } catch {
    throw new Error("the generation address is not a valid URL");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("the generation address must start with http:// or https://");
  }
  if (url.username !== "" || url.password !== "") {
    throw new Error("the generation address must not contain a user name or password");
  }
  return clean;
}

/** Save the non-secret generation fields; empty clears a field. */
export async function saveGenerateConfig(home: string, patch: GeneratePatch): Promise<void> {
  const strings: [string, string][] = [];
  for (const field of ["backend", "imageBackend", "videoBackend", "musicBackend"] as const) {
    const raw = patch[field];
    if (raw !== undefined) strings.push([field, assertBackend(field, raw)]);
  }
  if (patch.baseUrl !== undefined) strings.push(["baseUrl", assertBaseUrl(patch.baseUrl)]);
  if (patch.model !== undefined) strings.push(["model", patch.model.trim()]);
  if (patch.workflow !== undefined && patch.workflow !== null) {
    if (JSON.stringify(patch.workflow).length > 2 * 1024 * 1024) {
      throw new Error("the workflow is too large to sync (over 2 MB)");
    }
  }
  await patchJson(home, "generate.json", (value) => {
    for (const [field, clean] of strings) {
      if (clean.length === 0) delete value[field];
      else value[field] = clean;
    }
    for (const field of ["timeoutMs", "pollIntervalMs", "maxBytes"] as const) {
      const raw = patch[field];
      if (raw === undefined) continue;
      if (raw === null) delete value[field];
      else if (Number.isFinite(raw) && raw > 0) value[field] = raw;
      else throw new Error(`${field} must be a positive number, or empty`);
    }
    if (patch.workflow !== undefined) {
      if (patch.workflow === null) delete value["workflow"];
      else value["workflow"] = patch.workflow;
    }
  });
}

export async function saveGenerateKey(home: string, apiKey: string): Promise<void> {
  const clean = apiKey.trim();
  if (clean.length === 0) throw new Error("the key is empty");
  await patchJson(home, "generate.json", (value) => {
    value["apiKey"] = clean;
  });
}

export async function removeGenerateKey(home: string): Promise<void> {
  const { value } = await readJson(home, "generate.json");
  value["apiKey"] = null;
  await writeJson(home, "generate.json", value);
}
