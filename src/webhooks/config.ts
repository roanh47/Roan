import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/**
 * `<home>/webhooks.json`: the owner's webhook settings, synced with the env
 * (rule 9) so every device accepts and sends with the same secret.
 *
 * Shape: `{ "outbound": { "url", "secret" }, "inbound": { "secret" } }`.
 * Inbound is off until a secret is set — there is no default secret and no
 * unauthenticated mode. The secret is only ever read here and handed to the
 * verifier; status answers carry a boolean, never the value.
 */

export function webhooksFile(home: string): string {
  return join(home, "webhooks.json");
}

type Record_ = Record<string, unknown>;

function asRecord(value: unknown): Record_ {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record_)
    : {};
}

async function readConfig(home: string): Promise<Record_> {
  try {
    return asRecord(JSON.parse(await readFile(webhooksFile(home), "utf8")) as unknown);
  } catch {
    return {};
  }
}

async function writeConfig(home: string, config: Record_): Promise<void> {
  const path = webhooksFile(home);
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.${String(process.pid)}.tmp`;
  await writeFile(temp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  await chmod(temp, 0o600).catch(() => undefined);
  await rename(temp, path);
}

/** The inbound secret, or null when inbound webhooks are off. */
export async function loadInboundSecret(home: string): Promise<string | null> {
  const inbound = asRecord((await readConfig(home))["inbound"]);
  const secret = inbound["secret"];
  return typeof secret === "string" && secret.length > 0 ? secret : null;
}

/** What the Settings card may see: on or off, never the secret itself. */
export async function inboundWebhookStatus(home: string): Promise<{ configured: boolean }> {
  return { configured: (await loadInboundSecret(home)) !== null };
}

/** Sets (or replaces) the inbound secret, keeping the outbound section. */
export async function setInboundSecret(home: string, secret: string): Promise<void> {
  if (typeof secret !== "string" || secret.trim().length < 8) {
    throw new Error("webhook secret must be at least 8 characters");
  }
  const config = await readConfig(home);
  config["inbound"] = { ...asRecord(config["inbound"]), secret };
  await writeConfig(home, config);
}

/** Turns inbound webhooks off again, keeping the outbound section. */
export async function removeInboundSecret(home: string): Promise<void> {
  const config = await readConfig(home);
  const inbound = { ...asRecord(config["inbound"]) };
  delete inbound["secret"];
  if (Object.keys(inbound).length === 0) delete config["inbound"];
  else config["inbound"] = inbound;
  await writeConfig(home, config);
}
