import { patchJson, readJson, secretOf, textOf, writeJson, type Json } from "./connector-json.js";

/** The outbound webhook in synced `webhooks.json` (secret set/remove/status only). */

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
