import type { ReactElement } from "react";
import type { ChainEvent, ChainSnapshot, PendingMessage } from "../chain.js";
import { Transcript } from "./Transcript.js";

export interface ConversationProps {
  events: readonly ChainEvent[];
  pending: readonly PendingMessage[];
  node: string;
  /** The answer or reasoning stream that is arriving, if any. */
  stream: ChainSnapshot["stream"];
  activeSession: string | null;
  /** A search hit's message to scroll to and highlight, stamped per jump. */
  jumpTarget?: { seq: number; at: number } | null;
  onRegenerate: (seq: number) => void;
  onRetry: (seq: number) => void;
  onCheckpoint: () => void;
  onApprove: (req: string, allow: boolean) => void;
  onEditMessage: (text: string, seq: number) => void;
  onReadAloud?: (text: string) => void;
  speakingText?: string | null;
  emptyHint?: string | null;
}

/** The chat itself: the transcript, plus the answer that is still streaming. */
export function Conversation({
  events,
  pending,
  node,
  stream,
  activeSession,
  jumpTarget = null,
  onRegenerate,
  onRetry,
  onCheckpoint,
  onApprove,
  onEditMessage,
  onReadAloud,
  speakingText,
  emptyHint = null,
}: ConversationProps): ReactElement {
  const streaming =
    stream !== null && (stream.session === null || stream.session === activeSession)
      ? stream
      : null;
  return (
    <>
      {/* Announced once, not per streamed chunk: the finished answer
          lands in the transcript log, which is the live region. The
          element always exists so the composer's aria-describedby
          never dangles. */}
      <span className="sr-only" role="status" id="turn-status">
        {streaming === null
          ? ""
          : streaming.kind === "reasoning"
            ? "Roan is thinking"
            : "Roan is answering"}
      </span>
      <Transcript
        jumpTarget={jumpTarget}
        events={events}
        pending={pending}
        node={node}
        onRegenerate={onRegenerate}
        onRetry={onRetry}
        onCheckpoint={onCheckpoint}
        onApprove={onApprove}
        onEditMessage={onEditMessage}
        onReadAloud={onReadAloud}
        speakingText={speakingText}
        emptyHint={emptyHint}
      />
      {streaming !== null ? (
        <div
          className={
            streaming.kind === "reasoning"
              ? "live-answer live-answer--reasoning"
              : "live-answer"
          }
        >
          {streaming.kind === "reasoning" ? (
            <span className="live-answer__label">Thinking</span>
          ) : null}
          {streaming.text}
        </div>
      ) : null}
    </>
  );
}
