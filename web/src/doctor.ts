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

function shortId(id: string): string {
  return id.length <= 12 ? id : `${id.slice(0, 8)}…`;
}

/** The checks, in the order a worried owner reads them. */
export function doctorChecks(reply: DoctorReply): DoctorCheck[] {
  if (reply.ok !== true) {
    return [
      {
        label: "Daemon",
        status: "fail",
        detail: reply.error ?? "the daemon did not answer the doctor request",
      },
    ];
  }
  const health = reply.health ?? {};
  const diagnostics = reply.diagnostics ?? {};
  const version = health.version ?? diagnostics.appVersion;
  const checks: DoctorCheck[] = [
    {
      label: "Daemon",
      status: "pass",
      detail:
        version === undefined
          ? "answering"
          : `answering, version ${version}${
              diagnostics.platform === undefined
                ? ""
                : ` on ${diagnostics.platform}${diagnostics.arch === undefined ? "" : ` (${diagnostics.arch})`}`
            }`,
    },
  ];

  if (health.chain === null || health.chain === undefined || health.chain.length === 0) {
    checks.push({
      label: "Chain",
      status: "warn",
      detail: "no chain on this device yet — create or join one",
    });
  } else {
    checks.push({
      label: "Chain",
      status: "pass",
      detail: `${shortId(health.chain)}${health.head === undefined ? "" : `, head ${String(health.head)}`}`,
    });
  }

  if (reply.chainCheck === null || reply.chainCheck === undefined) {
    checks.push({
      label: "Chain integrity",
      status: "warn",
      detail: "not checked — no chain on this device",
    });
  } else if (reply.chainCheck.ok) {
    checks.push({
      label: "Chain integrity",
      status: "pass",
      detail: `${String(reply.chainCheck.count)} events, no gaps or duplicates`,
    });
  } else {
    checks.push({
      label: "Chain integrity",
      status: "fail",
      detail:
        reply.chainCheck.problems.length > 0
          ? reply.chainCheck.problems.join("; ")
          : "problems found, none named",
    });
  }

  const peers = health.peers ?? diagnostics.peers;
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

  if (diagnostics.providerId !== undefined && diagnostics.model !== undefined) {
    checks.push({
      label: "Model",
      status: "pass",
      detail: `${diagnostics.model} via ${diagnostics.providerId}`,
    });
  } else {
    checks.push({
      label: "Model",
      status: "warn",
      detail: "no provider/model reported — add one in Models & keys",
    });
  }

  if (health.dataPath !== undefined) {
    checks.push({ label: "Data folder", status: "info", detail: health.dataPath });
  }
  return checks;
}

/** What "Copy diagnostics" copies: the daemon's own text, verbatim. */
export function doctorDiagnosticsText(reply: DoctorReply): string {
  if (typeof reply.text === "string" && reply.text.length > 0) return reply.text;
  return doctorChecks(reply)
    .map((check) => `${check.status.toUpperCase()} ${check.label}: ${check.detail}`)
    .join("\n");
}
