import { daemonHttpUrl } from "./host.js";

/**
 * The daemon's own output, served by the app shell on loopback. This is the
 * only way to see why it refused to start when the socket never opens.
 */
export async function loadDaemonLog(): Promise<string> {
  try {
    // One port: the daemon serves the log next to the socket. The address
    // comes from the socket, not the page origin — in the native shell the
    // origin is the app itself and answers nothing.
    const response = await fetch(daemonHttpUrl("/log"));
    const text = await response.text();
    return text.trim().length === 0 ? "the daemon wrote nothing yet" : text.slice(-8000);
  } catch (error) {
    return `cannot read the log: ${error instanceof Error ? error.message : String(error)}`;
  }
}
