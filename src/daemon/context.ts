import type { EventStore } from "../chain/store.js";
import type { Tool } from "../types.js";
import type { MemoryStore } from "../context/memory.js";
import type { SkillLibrary } from "../context/skills.js";
import type { SteerInbox } from "../turn/index.js";
import type { ControlServer } from "./control.js";
import type { Identity } from "./identity.js";
import type { RoanPaths } from "./paths.js";
import type { Settings } from "./settings.js";

/**
 * One port for everything this machine serves: the built web UI over HTTP, the
 * control socket on `/ws`, and peer sync on `/peer`. `ROAN_CONTROL_PORT` and
 * `ROAN_CONTROL_HOST` are the old names for the same two settings and still
 * work, so an existing unit file keeps starting.
 */
export const PORT = Number(process.env["ROAN_PORT"] ?? process.env["ROAN_CONTROL_PORT"] ?? 6769);
// Listen on every interface: an app on a phone, a laptop and a server has to be
// reachable from the same machine (loopback) and from the tailnet at once.
export const HOST = process.env["ROAN_HOST"] ?? process.env["ROAN_CONTROL_HOST"] ?? "0.0.0.0";

/** Everything this device knows before the first token: memory, skills, tools. */
export interface AgentContext {
  readonly memory: MemoryStore;
  readonly skills: SkillLibrary;
  readonly tools: readonly Tool[];
  /**
   * Base prompt plus everything this device has learned, rebuilt every
   * turn. `cwd` is the folder the turn works in; project instructions are
   * loaded nested from there up to the synced-workspace root.
   */
  prompt(cwd?: string): Promise<string>;
}

/** The chain this process is running, once an identity exists on this disk. */
export interface Session {
  readonly identity: Identity;
  readonly store: EventStore;
}

/**
 * What the daemon's parts share. It is created once in `main` and handed to
 * every module, so there is one copy of the state that changes while the
 * daemon runs: the settings that get reloaded when the chain carries a new
 * config, the session that appears on create or join, the head a joiner is
 * catching up to, and the control server once it exists.
 */
export interface DaemonContext {
  readonly paths: RoanPaths;
  readonly log: (message: string) => void;
  /** Reassigned whenever settings are saved or arrive from the chain. */
  settings: Settings;
  /** Null until this device has an identity: onboarding is "no session". */
  session: Session | null;
  /** The head the invite promised on join, until this device has reached it. */
  syncTargetHead: number | null;
  /** Null until the one control server has started. */
  control: ControlServer | null;
  /** The turn in flight, so "stop" has something to abort. */
  activeTurn: AbortController | null;
  /** Set the moment a turn is running, so a steering message has somewhere to go. */
  activeSteer: SteerInbox | null;
}
