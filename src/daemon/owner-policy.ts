import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { parsePolicy, type Policy } from "../tools/policy.js";

/**
 * The owner's policy file (`<home>/policy.json`), when there is one. It is
 * read once at boot: a broken file is ignored with a logged reason rather
 * than breaking every turn, and the live tool rules still apply.
 *
 * Paths in the policy are judged against the folder turns actually work in
 * (the synced workspace). Judging them against the local workspace instead
 * denied every absolute path inside the turn's own folder.
 */
export async function loadOwnerPolicy(
  home: string,
  workspace: string,
  options: { readonly fullDisk: boolean; readonly log: (message: string) => void },
): Promise<Policy | null> {
  try {
    const raw: unknown = JSON.parse(await readFile(join(home, "policy.json"), "utf8"));
    const policy = parsePolicy(raw, workspace, { fullDisk: options.fullDisk });
    options.log("policy: loaded policy.json");
    return policy;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") {
      options.log(
        "policy: ignored policy.json (" + (error instanceof Error ? error.message : String(error)) + ")",
      );
    }
    return null;
  }
}
