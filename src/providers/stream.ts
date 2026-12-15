/**
 * Bounds and plumbing shared by the streaming provider adapters.
 *
 * A provider stream is hostile input like any other: it can send malformed
 * chunks, endless text, a line that never terminates, or simply stop
 * mid-tool-call. The adapters validate shapes themselves; this module owns
 * the size bounds and the line reader so all three enforce the same ones.
 * A stream that exceeds a bound or ends without its terminator is a
 * `ProviderError`, never a silently truncated answer stored as final and
 * never a tool call executed with half its arguments.
 */
import { ProviderError } from "./adapter.js";
import { isAbortError } from "./retry.js";

/** Answer text (and reasoning) one response may carry. */
export const MAX_STREAM_TEXT_CHARS = 4_000_000;
/** Serialised arguments one tool call may carry. */
export const MAX_TOOL_ARGUMENT_CHARS = 1_000_000;
/** Tool calls one response may ask for. */
export const MAX_TOOL_CALLS = 64;
/** One SSE line; a provider that never sends a newline is cut here. */
export const MAX_STREAM_LINE_CHARS = 4_000_000;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** A token count a provider reported, or undefined when it is not sane. */
export function asTokenCount(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
  return Math.min(Math.floor(value), 1_000_000_000);
}

/** Throws when accumulated stream text passes the bound. */
export function assertStreamText(provider: string, length: number): void {
  if (length > MAX_STREAM_TEXT_CHARS) {
    throw new ProviderError(
      provider,
      `${provider} stream exceeded ${String(MAX_STREAM_TEXT_CHARS)} characters of text; the response was cut off rather than stored whole`,
      null,
    );
  }
}

/** Throws when one tool call's arguments pass the bound. */
export function assertToolArguments(provider: string, length: number): void {
  if (length > MAX_TOOL_ARGUMENT_CHARS) {
    throw new ProviderError(
      provider,
      `${provider} tool call arguments exceeded ${String(MAX_TOOL_ARGUMENT_CHARS)} characters; the call was not run`,
      null,
    );
  }
}

/** The error for a stream that ended before its terminator arrived. */
export function truncatedStream(provider: string, detail: string): ProviderError {
  return new ProviderError(
    provider,
    `${provider} stream ended early (${detail}); the partial answer was not kept`,
    null,
  );
}

/**
 * Reads an SSE body line by line, bounded.
 *
 * A read failure mid-stream (socket reset, provider died) becomes a
 * `ProviderError` naming the interruption; the owner's abort passes
 * through untouched. A line past the bound is refused instead of being
 * buffered until the process runs out of memory.
 */
export async function readSseLines(
  provider: string,
  body: ReadableStream<Uint8Array>,
  onLine: (line: string) => void,
): Promise<void> {
  const decoder = new TextDecoder();
  let buffer = "";
  const drain = (final: boolean): void => {
    let newline: number;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).trimEnd();
      buffer = buffer.slice(newline + 1);
      if (line.length > MAX_STREAM_LINE_CHARS) {
        throw new ProviderError(
          provider,
          `${provider} stream sent a line over ${String(MAX_STREAM_LINE_CHARS)} characters; the response was cut off`,
          null,
        );
      }
      onLine(line);
    }
    if (buffer.length > MAX_STREAM_LINE_CHARS) {
      throw new ProviderError(
        provider,
        `${provider} stream sent a line over ${String(MAX_STREAM_LINE_CHARS)} characters without a newline; the response was cut off`,
        null,
      );
    }
    if (final && buffer.trim() !== "") {
      const line = buffer.trim();
      buffer = "";
      onLine(line);
    }
  };
  try {
    for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      drain(false);
    }
    buffer += decoder.decode();
    drain(true);
  } catch (error) {
    if (isAbortError(error) || error instanceof ProviderError) throw error;
    const reason = error instanceof Error ? error.message : String(error);
    throw new ProviderError(
      provider,
      `${provider} stream was interrupted (${reason}); the partial answer was not kept`,
      null,
    );
  }
}
