import { patchJson, readJson, secretOf, textOf, writeJson, type Json } from "./connector-json.js";

/** Generation providers in synced `generate.json` (key/workflow set/remove/status only). */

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
