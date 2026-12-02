import type { Tool, ToolContext } from "../types.js";
import { ALLOWLIST, buildRequest } from "../sync/device-control.js";

/**
 * Device control: run one allowlisted, read-only command on another node of
 * the chain.
 *
 * Two injections keep this testable: `send` puts the request on the wire, and
 * `wait` resolves when that device's `device_result` event arrives (the answer
 * travels as a chain event, so it survives the socket that carried the ask).
 * Only the module's allowlist can be requested — a free-form shell line never
 * crosses the wire.
 */
export interface DeviceControls {
  readonly send: (node: string, command: string) => { sent: boolean; reason?: string };
  readonly wait: (node: string, command: string, timeoutMs: number) => Promise<string>;
}

/** The commands the owner may ask another device to run, for the tool text. */
export const DEVICE_COMMANDS: readonly string[] = ALLOWLIST.map((entry) => entry.command);

export const DEVICE_WAIT_TIMEOUT_MS = 45_000;

export function createDeviceTool(controls: DeviceControls): Tool {
  return {
    name: "device_run",
    description:
      "Run one read-only command on another device of the chain (the answer arrives through the chain). " +
      `The owner must have allowed this device there. Commands: ${DEVICE_COMMANDS.join(", ")}.`,
    parameters: {
      type: "object",
      properties: {
        node: { type: "string", description: "Id of the target device, from the node list" },
        command: { type: "string", enum: [...DEVICE_COMMANDS] },
      },
      required: ["node", "command"],
    },
    async run(args, ctx: ToolContext): Promise<string> {
      void ctx;
      const node = typeof args["node"] === "string" ? args["node"].trim() : "";
      const command = typeof args["command"] === "string" ? args["command"].trim() : "";
      const build = buildRequest(node, command);
      if (!build.ok) throw new Error(build.reason);
      const sent = controls.send(build.request.node, build.request.command);
      if (!sent.sent) throw new Error(`could not reach that device: ${sent.reason ?? "no live link"}`);
      return controls.wait(build.request.node, build.request.command, DEVICE_WAIT_TIMEOUT_MS);
    },
  };
}
