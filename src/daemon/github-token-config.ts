import { patchJson, readJson, secretOf, writeJson } from "./connector-json.js";

/** The built-in GitHub tools token in synced `github.json` (0600, status is boolean only). */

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
