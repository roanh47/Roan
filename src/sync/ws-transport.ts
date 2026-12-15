import { WebSocket } from "ws";
import type { Frame, PeerTransport } from "./types.js";

/**
 * PeerTransport on top of a `ws` socket. The socket need not be open yet;
 * frames sent before `open` are buffered and transmitted afterwards.
 */
export function webSocketTransport(socket: WebSocket, label?: string): PeerTransport {
  let messageHandler: ((raw: string) => void) | undefined;
  let closeHandler: ((reason?: string) => void) | undefined;
  const backlog: string[] = [];
  let backlogBytes = 0;
  let open = socket.readyState === WebSocket.OPEN;
  let closed = false;

  socket.on("open", () => {
    open = true;
    while (backlog.length > 0) {
      const raw = backlog.shift();
      if (raw !== undefined) {
        try {
          socket.send(raw);
        } catch {
          break;
        }
      }
    }
    backlogBytes = 0;
  });

  socket.on("message", (data: unknown) => {
    const raw = typeof data === "string" ? data : String(data);
    try {
      messageHandler?.(raw);
    } catch {
      // Replication contains its own failures; anything escaping it ends
      // this link, never the process.
      try {
        socket.close(1011, "internal error");
      } catch {
        socket.terminate();
      }
    }
  });

  socket.on("close", (code: number) => {
    closed = true;
    open = false;
    closeHandler?.(`socket closed (${code})`);
  });

  socket.on("error", (error: Error) => {
    closeHandler?.(error.message);
  });

  return {
    label: label ?? "ws",
    send(frame: Frame): boolean {
      if (closed) return false;
      const raw = JSON.stringify(frame);
      if (!open) {
        // Bounded: a socket that never opens must not collect the chain.
        if (backlog.length >= 1_000 || backlogBytes + raw.length > 64 * 1024 * 1024) {
          throw new Error("peer socket never opened; backlog is full");
        }
        backlog.push(raw);
        backlogBytes += raw.length;
        return true;
      }
      try {
        socket.send(raw);
        return true;
      } catch {
        return false;
      }
    },
    close(reason?: string): void {
      if (closed) return;
      closed = true;
      // 1000 = normal closure, also on a conflict: the content stays intact.
      // The reason is byte-truncated: ws throws past 123 bytes.
      const bytes = Buffer.from(reason ?? "done", "utf8");
      const safe =
        bytes.length <= 120
          ? (reason ?? "done")
          : `${bytes.subarray(0, 117).toString("utf8").replace(/\uFFFD+$/, "")}...`;
      try {
        socket.close(1000, safe);
      } catch {
        socket.terminate();
      }
    },
    onMessage(handler: (raw: string) => void): void {
      messageHandler = handler;
    },
    onClose(handler: (reason?: string) => void): void {
      closeHandler = handler;
    },
  };
}
