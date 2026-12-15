/**
 * The doctor's answer, read as checks instead of a wall of text.
 *
 * The daemon already answers `doctor` with structured pieces (health,
 * diagnostics, the chain integrity check) plus a plain-text rendering for
 * pasting. This module turns the pieces into pass/fail/warn rows the
 * screen can show at a glance; the text stays available under "raw" and
 * behind the copy button, because a bug report wants the whole thing.
 */

export interface DoctorReply {
  ok?: boolean;
  error?: string;
  text?: string;
  health?: {
    version?: string;
    chain?: string | null;
    node?: string | null;
    head?: number;
    peers?: number;
    dataPath?: string;
    uptimeSeconds?: number;
  };
  diagnostics?: {
    appVersion?: string;
    platform?: string;
    arch?: string;
    providerId?: string;
    model?: string;
    peers?: number;
  };
  chainCheck?: {
    ok: boolean;
    count: number;
    head: number;
    problems: string[];
  } | null;
}

export type DoctorStatus = "pass" | "fail" | "warn" | "info";

export interface DoctorCheck {
  label: string;
  status: DoctorStatus;
  detail: string;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value.slice(0, 2_000) : undefined;
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function shortId(id: string): string {
  return id.length <= 12 ? id : `${id.slice(0, 8)}…`;
}

/** The checks, in the order a worried owner reads them. */
export function doctorChecks(reply: DoctorReply): DoctorCheck[] {
  const root = record(reply);
  if (root["ok"] !== true) {
    return [
      {
        label: "Daemon",
        status: "fail",
        detail: text(root["error"]) ?? "the daemon did not answer the doctor request",
      },
    ];
  }
  const health = record(root["health"]);
  const diagnostics = record(root["diagnostics"]);
  const version = text(health["version"]) ?? text(diagnostics["appVersion"]);
  const platform = text(diagnostics["platform"]);
  const arch = text(diagnostics["arch"]);
  const checks: DoctorCheck[] = [
    {
      label: "Daemon",
      status: "pass",
      detail:
        version === undefined
          ? "answering"
          : `answering, version ${version}${
              platform === undefined ? "" : ` on ${platform}${arch === undefined ? "" : ` (${arch})`}`
            }`,
    },
  ];

  const chain = text(health["chain"]);
  const head = count(health["head"]);
  if (chain === undefined) {
    checks.push({
      label: "Chain",
      status: "warn",
      detail: "no chain on this device yet — create or join one",
    });
  } else {
    checks.push({
      label: "Chain",
      status: "pass",
      detail: `${shortId(chain)}${head === undefined ? "" : `, head ${String(head)}`}`,
    });
  }

  const chainCheck =
    typeof root["chainCheck"] === "object" && root["chainCheck"] !== null
      ? record(root["chainCheck"])
      : null;
  if (chainCheck === null) {
    checks.push({
      label: "Chain integrity",
      status: "warn",
      detail: "not checked — no chain on this device",
    });
  } else if (chainCheck["ok"] === true) {
    checks.push({
      label: "Chain integrity",
      status: "pass",
      detail: `${String(count(chainCheck["count"]) ?? 0)} events, no gaps or duplicates`,
    });
  } else {
    checks.push({
      label: "Chain integrity",
      status: "fail",
      detail: (() => {
        const problems = Array.isArray(chainCheck["problems"])
          ? chainCheck["problems"].filter(
              (problem): problem is string => typeof problem === "string",
            )
          : [];
        return problems.length > 0
          ? problems.slice(0, 20).join("; ").slice(0, 2_000)
          : "problems found, none named";
      })(),
    });
  }

  const peers = count(health["peers"]) ?? count(diagnostics["peers"]);
  if (peers === undefined) {
    checks.push({ label: "Other devices", status: "info", detail: "not reported" });
  } else if (peers > 0) {
    checks.push({
      label: "Other devices",
      status: "pass",
      detail: `${String(peers)} connected right now`,
    });
  } else {
    checks.push({
      label: "Other devices",
      status: "warn",
      detail: "none connected right now — fine on one device, worth a look on several",
    });
  }

  const providerId = text(diagnostics["providerId"]);
  const model = text(diagnostics["model"]);
  if (providerId !== undefined && model !== undefined) {
    checks.push({
      label: "Model",
      status: "pass",
      detail: `${model} via ${providerId}`,
    });
  } else {
    checks.push({
      label: "Model",
      status: "warn",
      detail: "no provider/model reported — add one in Models & keys",
    });
  }

  const dataPath = text(health["dataPath"]);
  if (dataPath !== undefined) {
    checks.push({ label: "Data folder", status: "info", detail: dataPath });
  }
  return checks;
}

/** What "Copy diagnostics" copies: the daemon's own text, verbatim. */
export function doctorDiagnosticsText(reply: DoctorReply): string {
  const raw = record(reply)["text"];
  if (typeof raw === "string" && raw.length > 0) return raw.slice(0, 100_000);
  return doctorChecks(reply)
    .map((check) => `${check.status.toUpperCase()} ${check.label}: ${check.detail}`)
    .join("\n");
}
