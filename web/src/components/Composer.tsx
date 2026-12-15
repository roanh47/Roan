import { useEffect, useRef, useState } from "react";
import type { ChangeEvent, CSSProperties, FormEvent, KeyboardEvent, ReactElement } from "react";
import type { ChainClient } from "../chain.js";
import { parseCommandLine } from "../../../src/chain/commands.js";
import { slashPrefix } from "../commands.js";
import { SlashMenu, filterCommands, highlightedCommand, stepHighlight, type SlashCommand } from "./SlashMenu.js";

interface WorkspaceFile {
  path: string;
  bytes: number;
}

export interface AttachedImage {
  /** Mime type, image/jpeg after the downscale. */
  mime: string;
  /** Base64, no data-url prefix. */
  data: string;
}

/**
 * The height of one control row, and therefore of a one-line composer.
 *
 * The send button, the plus and the mic are all this square (styles.css), so
 * a one-line textarea of exactly this height puts its line box in the same
 * band as the button icons instead of sitting low against them. Every extra
 * line adds one 24 px line box; past the cap the textarea scrolls.
 */
export const COMPOSER_CONTROL_SIZE = 38;
export const COMPOSER_LINE_HEIGHT = 24;
export const COMPOSER_MAX_HEIGHT = 140;

/**
 * The textarea height the DOM asks for, clamped to the control row it shares.
 *
 * `scrollHeight` includes the textarea's own vertical padding, so a single
 * line already measures one control row. The floor matters for the first
 * paint and for hosts that report 0 before layout: the field must never be
 * shorter than the send button beside it.
 */
export function composerFieldHeight(scrollHeight: number): number {
  if (!Number.isFinite(scrollHeight) || scrollHeight <= 0) return COMPOSER_CONTROL_SIZE;
  return Math.min(Math.max(Math.round(scrollHeight), COMPOSER_CONTROL_SIZE), COMPOSER_MAX_HEIGHT);
}

/** The sentence the composer shows while the conversation may not act. */
export const PLAN_MODE_HINT =
  "read-only — Roan researches and writes a plan. It cannot write files or run commands until you approve it.";

/**
 * The pills beside the input sit on the same centre line as the text field and
 * the round buttons: a flex item centred in the row, with its label centred
 * inside its own height. Nothing is nudged with a bottom margin, so it holds
 * at any font metric and at every composer height.
 */
const COMPOSER_PILL: CSSProperties = {
  flex: "none",
  alignSelf: "center",
  display: "inline-flex",
  alignItems: "center",
  height: 30,
  padding: "0 12px",
  border: "1px solid var(--line-soft)",
  borderRadius: 999,
  background: "transparent",
  color: "var(--faint)",
  fontSize: "calc(12px * var(--font-scale))",
  fontWeight: 600,
  lineHeight: 1,
  letterSpacing: "0.02em",
  cursor: "pointer",
};

const PLAN_PILL: CSSProperties = { ...COMPOSER_PILL };

const PLAN_PILL_ON: CSSProperties = {
  ...PLAN_PILL,
  borderColor: "color-mix(in srgb, var(--accent) 45%, transparent)",
  background: "color-mix(in srgb, var(--accent) 14%, transparent)",
  color: "var(--accent)",
};


interface ComposerProps {
  /** Locked while a turn is open. */
  disabled: boolean;
  /**
   * The daemon is not answering: typing and sending still work (the
   * message queues and flushes on reconnect), but everything that needs
   * the daemon — plan toggle, attachments, dictation, slash/mention
   * menus — is off.
   */
  offline?: boolean;
  placeholder: string;
  onSend: (text: string, image?: AttachedImage) => void;
  /** Text handed over by the Android share sheet; the stamp makes it fresh. */
  prefill?: { text: string; at: number } | null;
  /** Called when a workspace file was picked, so the app returns to chat. */
  onPickFile?: () => void;
  /** With a client the plus menu lists the workspace; without it stays lean. */
  client?: ChainClient;
  /** The conversation's plan mode, folded from its `plan_mode` events. */
  planMode?: boolean;
  /**
   * Turns plan mode on, or approves the plan by passing `false`. Without it the
   * pill still shows the state but cannot be pressed.
   */
  onPlanModeChange?: (enabled: boolean) => void;
  /** A turn is running: the draft steers it instead of starting a new one. */
  steerable?: boolean;
  onSteer?: (text: string) => void;
  /**
   * Starts (or stops) voice input. The microphone, the permission prompt and
   * the transcription round-trip live in the app; this button only reports the
   * press. Without it the button stays visible but disabled, so nobody taps a
   * control that cannot work.
   */
  onRecord?: () => void;
  /** True while a recording is running, so the button can show it. */
  recording?: boolean;
  /** Why the mic cannot work here, when it cannot. Shown as its title. */
  micHint?: string;
  /** Dictated text to append to the draft; the stamp makes it fresh. */
  appendText?: { text: string; at: number } | null;
  /**
   * Bumped by the app when a *new* conversation opens: the composer takes the
   * focus so the next thing typed lands in the conversation you just started.
   * 0/undefined means "nothing to focus yet".
   */
  focusSignal?: number;
  /** What a leading slash can mean; the menu shows while a name is typed. */
  commands?: readonly SlashCommand[];
  /**
   * Offered every slash line before it is sent. Returning true means the app
   * answered it itself (a screen opened, a switch flipped) and nothing is sent;
   * anything else goes out as a message and the daemon expands it.
   */
  onCommand?: (name: string, args: string) => boolean;
}

const NO_COMMANDS: readonly SlashCommand[] = [];

/**
 * The half-typed `@file` mention at the end of the draft, or null. The
 * daemon expands a finished mention into the file's content; this is only
 * how the owner finishes typing its path.
 */
export function mentionPartial(value: string): string | null {
  const match = /(?:^|\s)@([^\s@]*)$/.exec(value);
  return match === null ? null : (match[1] ?? "");
}

/** What the disabled mic says, and why it says nothing else. */
export const MIC_UNAVAILABLE_HINT =
  "Dictation is not available here. Turn it on or set up a speech server in Settings → Voice.";

export function Composer({
  disabled,
  offline = false,
  placeholder,
  onSend,
  onPickFile,
  prefill,
  client,
  planMode = false,
  onPlanModeChange,
  onRecord,
  recording = false,
  micHint,
  appendText,
  steerable = false,
  onSteer,
  focusSignal = 0,
  commands = NO_COMMANDS,
  onCommand,
}: ComposerProps): ReactElement {
  // The plus always exists: a photo needs neither workspace nor dictation.
  const hasMenu = true;
  const planning = planMode === true;
  const [value, setValue] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [files, setFiles] = useState<WorkspaceFile[] | null>(null);
  const [image, setImage] = useState<AttachedImage | null>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const [highlight, setHighlight] = useState(0);
  /** The draft the menu was closed on with Escape; typing on reopens it. */
  const [dismissed, setDismissed] = useState<string | null>(null);

  // The slash menu lives between the slash and the first space of the draft.
  const prefix = disabled || offline ? null : slashPrefix(value);
  const offered = prefix !== null && dismissed !== value ? filterCommands(commands, prefix) : [];
  const slashOpen = prefix !== null && offered.length > 0;
  // Typing `@` offers the workspace files; picking one finishes the mention
  // the daemon will expand into that file's content.
  const partial = disabled || offline || client === undefined ? null : mentionPartial(value);
  const offeredFiles =
    partial !== null && dismissed !== value && files !== null
      ? files.filter((file) => file.path.toLowerCase().includes(partial.toLowerCase())).slice(0, 8)
      : [];
  const mentionOpen = partial !== null && offeredFiles.length > 0;

  useEffect(() => {
    if (partial !== null && files === null) void openFiles();
    // openFiles reads the client and the loaded list; both are stable enough
    // that the partial changing is the only trigger that matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [partial]);

  // Escape closes the plus menu from wherever focus is inside the form.
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  function completeCommand(name: string): void {
    setValue(`/${name} `);
    setHighlight(0);
    input.current?.focus();
  }

  useEffect(() => {
    const element = input.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${String(composerFieldHeight(element.scrollHeight))}px`;
  }, [value]);

  // A new conversation opens with the caret in it: the point of "New chat" is
  // to type the next thing, not to look at an empty screen.
  useEffect(() => {
    if (focusSignal === 0) return;
    const element = input.current;
    if (element === null || element.disabled) return;
    element.focus();
    const end = element.value.length;
    element.setSelectionRange(end, end);
  }, [focusSignal]);

  // A share-sheet hand-over fills the box once, stamp by stamp.
  useEffect(() => {
    if (prefill !== null && prefill !== undefined && prefill.text.trim().length > 0) {
      setValue(prefill.text);
    }
  }, [prefill?.at]);

  // Dictation appends to the draft instead of replacing what was typed.
  useEffect(() => {
    if (appendText !== null && appendText !== undefined && appendText.text.trim().length > 0) {
      setValue((current) =>
        current.trim().length === 0 ? appendText.text : `${current.trimEnd()} ${appendText.text}`,
      );
      input.current?.focus();
    }
  }, [appendText?.at]);

  const ready = (value.trim().length > 0 && (!disabled || steerable)) || (image !== null && !disabled);

  function submit(): void {
    const text = value.trim();
    if (disabled || (text.length === 0 && image === null)) return;
    // A slash line the app answers itself never becomes a message.
    const command = image === null ? parseCommandLine(text) : null;
    if (command !== null && onCommand?.(command.name, command.args) === true) {
      setValue("");
      return;
    }
    // Mid-turn the draft steers the running turn instead of starting a new one.
    if (steerable && onSteer !== undefined && text.length > 0) {
      onSteer(text);
      setValue("");
      return;
    }
    onSend(text.length > 0 ? text : "[image]", image ?? undefined);
    setValue("");
    setImage(null);
  }

  /**
   * The toggle is the whole control: on starts a read-only plan turn, off
   * approves the plan. The event that records it belongs to the app, not here —
   * this component only says which way the user flipped it.
   */
  function setPlan(next: boolean): void {
    if (disabled || offline || onPlanModeChange === undefined) return;
    setMenuOpen(false);
    onPlanModeChange(next);
  }

  /** Downscale before it ever leaves the phone: a photo is readable at 1024px. */
  function attachPhoto(event: ChangeEvent<HTMLInputElement>): void {
    setMenuOpen(false);
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file === undefined) return;
    void (async () => {
      const bitmap = await createImageBitmap(file);
      const scale = Math.min(1, 1024 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL("image/jpeg", 0.82);
      const data = dataUrl.slice(dataUrl.indexOf(",") + 1);
      setImage({ mime: "image/jpeg", data });
      input.current?.focus();
    })().catch(() => {
      /* not decodable: silently no attachment */
    });
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (mentionOpen && !event.nativeEvent.isComposing) {
      if (event.key === "Escape") {
        event.preventDefault();
        setDismissed(value);
        return;
      }
      const first = offeredFiles[0];
      if (event.key === "Tab" && first !== undefined) {
        event.preventDefault();
        pickMention(first.path);
        return;
      }
    }
    if (slashOpen && prefix !== null && !event.nativeEvent.isComposing) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setHighlight((index) => stepHighlight(index, event.key === "ArrowDown" ? 1 : -1, offered.length));
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setDismissed(value);
        return;
      }
      const picked = highlightedCommand(commands, prefix, highlight);
      // Tab always completes; Enter completes a half-typed name and only
      // sends once the name is whole, so a typo never goes out as a message.
      if (picked !== null && (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey && picked.name !== prefix))) {
        event.preventDefault();
        completeCommand(picked.name);
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  }

  /** An attachment is a reference into the synced workspace, not an upload. */
  async function openFiles(): Promise<void> {
    if (client === undefined || files !== null) return;
    const answer = await client.request<{ files?: WorkspaceFile[]; error?: string }>("workspace_list");
    setFiles(answer.files ?? []);
  }

  function pickMention(path: string): void {
    const shown = path.includes(" ") ? `@"${path}"` : `@${path}`;
    setValue((current) => current.replace(/@[^\s@]*$/, `${shown} `));
    input.current?.focus();
  }

  function pickFile(path: string): void {
    setValue((current) => (current.trim().length === 0 ? `@${path} ` : `${current.trimEnd()} @${path} `));
    setMenuOpen(false);
    onPickFile?.();
    input.current?.focus();
  }

  function toggleRecording(): void {
    if (disabled || offline || onRecord === undefined) return;
    setMenuOpen(false);
    onRecord();
  }

  return (
    <form
      className="composer"
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        submit();
      }}
    >
      {planning && !menuOpen ? (
        <div
          className="composer__planhint"
          role="status"
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: "calc(100% + 8px)",
            display: "flex",
            alignItems: "center",
            gap: 10,
            padding: "8px 10px 8px 12px",
            border: "1px solid var(--line-soft)",
            borderRadius: 16,
            background: "#12151a",
            boxShadow: "0 12px 32px rgba(0, 0, 0, 0.45)",
            fontSize: "calc(12.5px * var(--font-scale))",
            lineHeight: 1.4,
          }}
        >
          <span style={{ flex: 1 }}>
            <strong>Plan mode</strong> · {PLAN_MODE_HINT}
          </span>
          <button
            type="button"
            style={{
              flex: "none",
              padding: "6px 12px",
              border: "1px solid color-mix(in srgb, var(--accent) 45%, transparent)",
              borderRadius: 999,
              background: "color-mix(in srgb, var(--accent) 14%, transparent)",
              color: "var(--accent)",
              fontSize: "calc(12px * var(--font-scale))",
              fontWeight: 600,
              whiteSpace: "nowrap",
              cursor: "pointer",
            }}
            disabled={disabled || offline || onPlanModeChange === undefined}
            onClick={() => setPlan(false)}
          >
            Approve plan
          </button>
        </div>
      ) : null}

      {mentionOpen ? (
        <div
          className="composer__slash"
          style={{ position: "absolute", left: 0, right: 0, bottom: "calc(100% + 8px)", zIndex: 2 }}
          role="menu"
          aria-label="Workspace files"
        >
          {offeredFiles.map((file) => (
            <button
              key={file.path}
              type="button"
              className="composer__menuitem"
              onClick={() => pickMention(file.path)}
            >
              <span className="composer__menupath">@{file.path}</span>
              <span className="composer__menusize">{String(Math.max(1, Math.round(file.bytes / 1024)))} kB</span>
            </button>
          ))}
        </div>
      ) : null}

      {slashOpen && prefix !== null ? (
        <div
          className="composer__slash"
          style={{ position: "absolute", left: 0, right: 0, bottom: "calc(100% + 8px)", zIndex: 2 }}
        >
          <SlashMenu
            commands={commands}
            prefix={prefix}
            highlight={highlight}
            onHighlightChange={setHighlight}
            onPick={completeCommand}
          />
        </div>
      ) : null}

      <button
        type="button"
        className={planning ? "composer__plan composer__plan--on" : "composer__plan"}
        style={planning ? PLAN_PILL_ON : PLAN_PILL}
        aria-pressed={planning}
        aria-label={
          planning ? "Plan mode is on: read-only. Turn it off" : "Plan mode is off: the agent may write and run commands"
        }
        title="Plan mode: read-only research, nothing is executed until you approve"
        disabled={disabled || offline || onPlanModeChange === undefined}
        onClick={() => setPlan(!planning)}
      >
        Plan
      </button>

      {hasMenu ? (
        <button
          type="button"
          className={menuOpen ? "composer__plus composer__plus--open" : "composer__plus"}
          aria-label="Add to the message"
          aria-expanded={menuOpen}
          disabled={disabled || offline}
          onClick={() => {
            setMenuOpen((open) => !open);
            if (!menuOpen) void openFiles();
          }}
        >
          ＋
        </button>
      ) : null}

      {menuOpen ? (
        <div className="composer__menu" role="menu">
          {client !== undefined && files !== null ? (
            <div className="composer__files">
              <span className="composer__menulabel">Workspace files</span>
              {files.length === 0 ? (
                <span className="composer__menuempty">No files yet — save one in Settings → Workspace.</span>
              ) : (
                files.slice(0, 8).map((file) => (
                  <button key={file.path} type="button" className="composer__menuitem" onClick={() => pickFile(file.path)}>
                    <span className="composer__menupath">{file.path}</span>
                    <span className="composer__menusize">{String(Math.max(1, Math.round(file.bytes / 1024)))} kB</span>
                  </button>
                ))
              )}
            </div>
          ) : client !== undefined ? (
            <span className="composer__menuempty">Loading files…</span>
          ) : null}
          <button type="button" className="composer__menuitem" onClick={() => photoInput.current?.click()}>
            <span className="composer__menupath">Photo</span>
          </button>
        </div>
      ) : null}
      <input
        ref={photoInput}
        type="file"
        accept="image/*"
        className="sr-only"
        aria-label="Pick a photo"
        onChange={attachPhoto}
      />

      {image !== null ? (
        <span className="composer__photo" aria-label="Photo attached">
          <img src={`data:${image.mime};base64,${image.data}`} alt="" />
          <button type="button" aria-label="Remove photo" onClick={() => setImage(null)}>
            ×
          </button>
        </span>
      ) : null}
      <label className="sr-only" htmlFor="composer-input">
        Message
      </label>
      <textarea
        id="composer-input"
        ref={input}
        className="composer__input"
        rows={1}
        value={value}
        disabled={disabled}
        placeholder={placeholder}
        aria-describedby="turn-status"
        enterKeyHint="send"
        autoComplete="off"
        autoCorrect="on"
        onChange={(event: ChangeEvent<HTMLTextAreaElement>) => {
          setValue(event.target.value);
          setHighlight(0);
        }}
        onKeyDown={onKeyDown}
      />
      <button
        type="button"
        className={recording ? "composer__mic composer__mic--on" : "composer__mic"}
        aria-label={recording ? "Stop recording" : "Record a voice message"}
        aria-pressed={recording}
        title={
          onRecord === undefined
            ? (micHint ?? MIC_UNAVAILABLE_HINT)
            : recording
              ? "Stop recording and transcribe it"
              : "Record a voice message"
        }
        disabled={disabled || offline || onRecord === undefined}
        onClick={toggleRecording}
      >
        <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" focusable="false">
          <path
            d="M8 1.5a2 2 0 0 1 2 2v4a2 2 0 1 1-4 0v-4a2 2 0 0 1 2-2ZM4.5 7.5a3.5 3.5 0 0 0 7 0M8 11v3M6 14h4"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
        </svg>
      </button>
      <button
        className="composer__send"
        type="submit"
        disabled={!ready}
        aria-label={steerable ? "Steer the running turn" : planning ? "Send message (plan mode is read-only)" : "Send message"}
      >
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
          <path
            d="M8 13V3M8 3 3.5 7.5M8 3l4.5 4.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
    </form>
  );
}
