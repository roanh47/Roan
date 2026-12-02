import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ReactElement } from "react";
import { ChainClient, openTurn, turnPhase, turnQuietMs } from "./chain.js";
import { conversationModel } from "../../src/chain/session-model.js";
import { todosFromEvents } from "../../src/chain/todos.js";
import type { ChainSnapshot, EffortLevel, SessionSummary } from "./chain.js";
import pkg from "../package.json";
import { Composer } from "./components/Composer.js";
import { WorkspacePanel } from "./panels/WorkspacePanel.js";
import { UpdateCard } from "./panels/UpdateCard.js";
import { SchedulesPanel } from "./panels/SchedulesPanel.js";
import { GoalsPanel } from "./panels/GoalsPanel.js";
import { foldGoals } from "../../src/chain/goals.js";
import { slashCommands } from "./commands.js";
import { ModelRolesPanel } from "./panels/ModelRolesPanel.js";
import { CommandsPanel } from "./panels/CommandsPanel.js";
import { JobsPanel } from "./panels/JobsPanel.js";
import { MinisPanel } from "./panels/MinisPanel.js";
import { ComputerUsePanel } from "./panels/ComputerUsePanel.js";
import { ConnectionsPanel } from "./panels/ConnectionsPanel.js";
import { SkillsPanel } from "./panels/SkillsPanel.js";
import { MemoryPanel } from "./panels/MemoryPanel.js";
import { UsagePanel } from "./panels/UsagePanel.js";
import { LogsPanel } from "./panels/LogsPanel.js";
import { proposedSkills } from "../../src/skills/fold.js";
import { SkillProposals } from "./components/SkillProposals.js";
import { WebAccessCard } from "./panels/WebAccessCard.js";
import { ProvidersPanel } from "./panels/ProvidersPanel.js";
import { CapabilitiesPanel } from "./panels/CapabilitiesPanel.js";
import { ToolsPanel } from "./panels/ToolsPanel.js";
import { CheckpointsPanel } from "./panels/CheckpointsPanel.js";
import { Transcript } from "./components/Transcript.js";
import { GitPanel, type GitChangedFile } from "./panels/GitPanel.js";
import { CommandPalette, type CommandAction } from "./components/CommandPalette.js";
import { ImportPanel, type ImportCandidate, type ImportPlanView } from "./panels/ImportPanel.js";
import { Shortcuts } from "./components/Shortcuts.js";
import QueueBar from "./components/QueueBar.js";
import { linkFromLocation, type AppLink } from "./deeplinks.js";
import { ModelSheet } from "./components/ModelSheet.js";
import { TodoSheet } from "./components/TodoSheet.js";
import { ConnectionBanner } from "./components/ConnectionBanner.js";
import { browserStorage, readRailExpanded, writeRailExpanded } from "./rail.js";

/**
 * The shell (Tauri / Android) injects this before the bundle runs:
 *   window.__ROAN__ = { socket: "ws://127.0.0.1:6769/ws", node: "roan-pc" }
 *
 * There is no public address and no token here: the daemon listens on loopback
 * on the same device, and the app is the only client. If the daemon moves to a
 * unix socket, the shell proxies it and only this value changes.
 */
interface HostBridge {
  socket?: string;
  node?: string;
}

const host = (globalThis as typeof globalThis & { __ROAN__?: HostBridge }).__ROAN__;
/**
 * Where the daemon is. On the web build that is the server that served this
 * page; in a native shell — desktop or phone — it is the daemon on this device,
 * which every instance runs for itself.
 */
function resolveSocketUrl(fallback: string | undefined): string {
  if (fallback !== undefined) return fallback;
  const { protocol, hostname } = window.location;
  // The native shell (desktop and phone) loads the bundle from tauri.localhost,
  // which is the app itself and serves nothing. The daemon on this device is on
  // loopback, so any page that came out of the shell talks to 127.0.0.1 — never
  // to the shell's own origin.
  if (hostname === "tauri.localhost" || protocol === "tauri:" || protocol === "ipc:") {
    return "ws://127.0.0.1:6769/ws";
  }
  if ((protocol === "http:" || protocol === "https:") && hostname.includes(".")) {
    return `${protocol === "https:" ? "wss" : "ws"}://${window.location.host}/ws`;
  }
  return "ws://127.0.0.1:6769/ws";
}

const SOCKET_URL = resolveSocketUrl(host?.socket);

function deviceNode(): string {
  if (host?.node) return host.node;
  try {
    const saved = localStorage.getItem("roan.node");
    if (saved) return saved;
    const generated = `device-${Math.random().toString(36).slice(2, 6)}`;
    localStorage.setItem("roan.node", generated);
    return generated;
  } catch {
    return "device";
  }
}

const NODE = deviceNode();

/** Settings is a menu, not a drawer full of panels: chat stays the app. */
type SettingsPage =
  | "menu"
  | "providers"
  | "models"
  | "skills"
  | "memory"
  | "usage"
  | "logs"
  | "connections"
  | "commands"
  | "jobs"
  | "minis"
  | "computer"
  | "agent"
  | "workspace"
  | "git"
  | "appearance"
  | "doctor"
  | "import"
  | "schedules"
  | "checkpoints"
  | "tools"
  | "devices"
  | "storage"
  | "about";

const SETTINGS_ROWS: readonly [SettingsPage, string, string][] = [
  ["providers", "Models & keys", "providers and API keys"],
  ["models", "Model roles", "thinking effort, fallback and helper models"],
  ["skills", "Skills", "procedures Roan knows, and how often it uses them"],
  ["memory", "Memory", "what Roan remembers about you and your work"],
  ["connections", "Connections", "services Roan can use for you"],
  ["commands", "Commands", "your own slash commands"],
  ["agent", "Agent", "tools, skills and MCP servers"],
  ["tools", "Tools & rules", "on or off, ask first, MCP servers"],
  ["workspace", "Workspace", "files shared across devices"],
  ["git", "Git", "the workspace repository: changes, and a commit"],
  ["appearance", "Appearance", "dark, light, or follow the system"],
  ["doctor", "Doctor", "what this device and the chain look like"],
  ["import", "Import", "bring instructions over from other agents"],
  ["schedules", "Schedules", "tasks that run later"],
  ["minis", "Mini Roans", "tasks Roan handed to itself, and what they are doing"],
  ["jobs", "Background jobs", "commands left running on this device"],
  ["computer", "Computer use", "let Roan use this device's mouse and keyboard"],
  ["checkpoints", "Checkpoints", "named points to rewind to"],
  ["devices", "Sync", "the chain, the nodes, the invite"],
  ["usage", "Usage", "tokens per day, across all devices"],
  ["logs", "Logs", "what Roan on this device wrote"],
  ["storage", "Storage window", "Android's files, next to the home"],
  ["about", "About", "chain, node and version"],
];

export default function App({ client: injected }: { client?: ChainClient } = {}): ReactElement {
  // The app owns one client; a test may hand in its own with a fake socket.
  const client = useMemo(
    () => injected ?? new ChainClient({ url: SOCKET_URL, node: NODE }),
    [injected],
  );
  const snapshot = useSyncExternalStore(client.subscribe, client.getSnapshot);
  const turn = useMemo(() => openTurn(snapshot.events), [snapshot.events]);
  const phase = useMemo(() => turnPhase(snapshot.events, turn), [snapshot.events, turn]);
  const activeSession = snapshot.activeSession ?? snapshot.sessions.at(-1)?.id ?? null;

  /**
   * The daemon names a new conversation in its next state frame, a moment
   * after it hands the id back. Until then that id is the only fact here — and
   * the rail still needs a row to mark active, or "New chat" would look like
   * nothing happened. The synthesized row is replaced by the daemon's own
   * summary as soon as it arrives.
   */
  const sessions = useMemo<readonly SessionSummary[]>(() => {
    const active = snapshot.activeSession;
    if (active === null || snapshot.sessions.some((entry) => entry.id === active)) {
      return snapshot.sessions;
    }
    return [...snapshot.sessions, { id: active, title: "New chat", messages: 0 }];
  }, [snapshot.sessions, snapshot.activeSession]);

  // Plan mode is per conversation; the newest plan_mode event for this one wins.
  const planMode = useMemo(() => {
    for (const event of [...snapshot.events].reverse()) {
      if (event.type !== "plan_mode") continue;
      const data = event.data as { session?: unknown; enabled?: unknown } | null;
      if (data?.session !== activeSession) continue;
      return data.enabled === true;
    }
    return false;
  }, [snapshot.events, activeSession]);

  // Thinking effort lives in the config, so it is asked once and then saved
  // through the same frame Settings uses.
  const [effort, setEffortLevel] = useState<EffortLevel | null>(null);
  useEffect(() => {
    if (snapshot.chain === null) return;
    let live = true;
    void client
      .request<{ effort?: string }>("effort")
      .then((answer) => {
        if (live && (answer.effort === "low" || answer.effort === "normal" || answer.effort === "high")) {
          setEffortLevel(answer.effort);
        }
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [snapshot.chain]);

  function refreshEffort(): void {
    void client
      .request<{ effort?: string }>("effort")
      .then((answer) => {
        if (answer.effort === "low" || answer.effort === "normal" || answer.effort === "high") {
          setEffortLevel(answer.effort);
        }
      })
      .catch(() => {});
  }

  // A conversation may answer with its own model; the newest event wins.
  const sessionModel = useMemo(
    () => conversationModel(snapshot.events, activeSession),
    [snapshot.events, activeSession],
  );
  const shownModel = sessionModel ?? snapshot.model;

  // The agent's task list for this conversation, folded from the chain; the
  // sheet is the same list the `todo` tool writes.
  const tasks = useMemo(() => todosFromEvents(snapshot.events, activeSession), [snapshot.events, activeSession]);
  const [todoOpen, setTodoOpen] = useState(false);

  // The slash menu: the app's own commands plus the ones the chain defines.
  const commands = useMemo(() => slashCommands(snapshot.events), [snapshot.events]);
  // Skills the agent proposed and nobody answered yet.
  const skillProposals = useMemo(() => proposedSkills(snapshot.events), [snapshot.events]);

  const setPlanMode = (enabled: boolean): void => {
    if (activeSession === null) return;
    void client.request("plan_mode", enabled ? { session: activeSession, enabled: true } : { session: activeSession, approve: true });
  };
  // Only one conversation is on screen; the rest of the chain stays where it is.
  const visible = useMemo(() => {
    if (activeSession === null) return snapshot.events;
    // Messages from before sessions existed belong to the oldest one, not to
    // everything: otherwise every new conversation shows the whole chain.
    const firstSession = snapshot.sessions[0]?.id;
    const scoped = new Set(["message", "assistant", "reasoning", "error", "checkpoint", "workspace"]);
    return snapshot.events.filter((event) => {
      const data = event.data as { session?: unknown; id?: unknown } | null;
      if (event.type === "session") return data?.id === activeSession;
      if (!scoped.has(event.type)) return true;
      const owner = typeof data?.session === "string" ? data.session : firstSession;
      return owner === activeSession;
    });
  }, [snapshot.events, activeSession, snapshot.sessions]);

  const [notice, setNotice] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [view, setView] = useState<"chat" | "settings">("chat");
  const [settingsPage, setSettingsPage] = useState<SettingsPage>("menu");
  const [sheetOpen, setSheetOpen] = useState(false);
  const [joinCode, setJoinCode] = useState("");
  const [logText, setLogText] = useState<string | null>(null);
  const [sessionQuery, setSessionQuery] = useState("");
  /** The chat being renamed, with its draft title; null when not editing. */
  const [renaming, setRenaming] = useState<{ id: string; draft: string } | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  /** Where the last export landed, shown until the next thing happens. */
  const [exportNote, setExportNote] = useState<string | null>(null);
  /** Text the Android share sheet parked for us, with a fresh stamp per share. */
  const [shared, setShared] = useState<{ text: string; at: number } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  /** Wide screens: the rail is a column the user can keep open or fold away. */
  const [railExpanded, setRailExpanded] = useState(() => readRailExpanded(browserStorage()));
  /** Bumped for every new conversation so the composer takes the focus. */
  const [focusSignal, setFocusSignal] = useState(0);

  // The share inbox is one slot: ask whenever the app becomes visible, and
  // the daemon hands the text over exactly once.
  useEffect(() => {
    const pull = (): void => {
      void client
        .request<{ ok?: boolean; text?: string }>("take_shared", {})
        .then((answer) => {
          if (typeof answer.text === "string" && answer.text.trim().length > 0) {
            setShared({ text: answer.text, at: Date.now() });
          }
        })
        .catch(() => {
          /* not shared from, or the daemon is not up yet */
        });
    };
    pull();
    document.addEventListener("visibilitychange", pull);
    return () => document.removeEventListener("visibilitychange", pull);
  }, [client]);


  /** Search also finds what was said, not just what a chat is called. */
  const sessionText = useMemo(() => {
    const blob = new Map<string, string>();
    const firstSession = snapshot.sessions[0]?.id ?? "";
    for (const event of snapshot.events) {
      const data = event.data as { session?: unknown; text?: unknown } | null;
      if (data === null || typeof data.text !== "string") continue;
      const owner = typeof data.session === "string" ? data.session : firstSession;
      if (owner.length === 0) continue;
      blob.set(owner, (blob.get(owner) ?? "") + " " + data.text.toLowerCase());
    }
    return blob;
  }, [snapshot.events, snapshot.sessions]);
  // The dock's clock while a turn is open: the stuck report is a claim about
  // time, and time does not re-render on its own.
  const [nowTick, setNowTick] = useState(0);

  useEffect(() => {
    if (turn === null) return;
    const timer = setInterval(() => setNowTick(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [turn?.startId, turn === null]);

  // The daemon's own output, served by the app shell on loopback. This is the
  // only way to see why it refused to start when the socket never opens.
  async function loadLog(): Promise<void> {
    try {
      // One port: the daemon serves the log next to the UI and the socket.
      const response = await fetch(`${window.location.protocol}//${window.location.host}/log`);
      const text = await response.text();
      setLogText(text.trim().length === 0 ? "the daemon wrote nothing yet" : text.slice(-8000));
    } catch (error) {
      setLogText(`cannot read the log: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  useEffect(() => {
    client.connect();
    return () => client.disconnect();
  }, [client]);

  useEffect(() => {
    if (notice === null) return;
    const timer = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(timer);
  }, [notice]);

  const blocked = snapshot.status !== "open";
  const disabled = blocked || turn !== null;

  const placeholder = turn ? `${turn.owner} is working…` : "Message Roan";

  function send(text: string, image?: { mime: string; data: string }): void {
    try {
      client.sendMessage(text, activeSession, image);
      setNotice(null);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "The message could not be sent.");
    }
  }

  /**
   * The slash lines the app answers itself. Anything it does not know goes out
   * as a message, where the daemon expands the owner's own commands.
   */
  function runCommand(name: string, args = ""): boolean {
    if (name === "btw") {
      askAside(args);
      return true;
    }
    if (name === "new") newChat();
    else if (name === "model") setSheetOpen(true);
    else if (name === "plan") setPlanMode(!planMode);
    else if (name === "settings") setView("settings");
    else if (name === "sessions") {
      setView("chat");
      setMenuOpen(true);
    } else return false;
    return true;
  }

  function regenerate(seq: number): void {
    void client
      .regenerate(seq)
      .then(() => setNotice(null))
      .catch((error: unknown) => {
        setNotice(error instanceof Error ? error.message : "could not regenerate");
      });
  }

  // The banner's one action: drop whatever half-open socket there is and look
  // for the daemon again. `connect` on an open client would leave the old
  // socket's handlers attached, so the disconnect comes first.
  function retryConnection(): void {
    client.disconnect();
    client.connect();
  }

  // The choice is a preference, not a per-window whim: it survives a reload.
  function toggleRail(): void {
    const next = !railExpanded;
    setRailExpanded(next);
    writeRailExpanded(browserStorage(), next);
  }

  // A new conversation opens on the chat view with the caret already in it;
  // the daemon answers with its id, and the rail marks that row active.
  function newChat(): void {
    client.newSession();
    setView("chat");
    setMenuOpen(false);
    setFocusSignal((signal) => signal + 1);
  }

  const [side, setSide] = useState<{ session: string; question: string } | null>(null);

  /**
   * A side question: the daemon answers it in its own session, which never
   * appears in the drawer and never reaches the next turn's prompt. The card
   * lives until it is dismissed.
   */
  function askAside(question: string): void {
    const text = question.trim();
    if (text.length === 0) {
      setNotice("ask something after /btw, for example: /btw which file holds the tests?");
      return;
    }
    client
      .request<{ ok?: boolean; session?: string; error?: string }>("side_question", {
        text,
        session: activeSession,
      })
      .then((reply) => {
        if (reply.ok === false || typeof reply.session !== "string") {
          setNotice(reply.error ?? "could not ask beside the conversation");
          return;
        }
        setNotice(null);
        setSide({ session: reply.session, question: text });
      })
      .catch((cause: unknown) => setNotice(cause instanceof Error ? cause.message : "could not ask beside the conversation"));
  }

  const sideAnswer = useMemo(() => {
    if (side === null) return { text: "", done: false };
    const events = snapshot.events.filter(
      (event) => (event.data as { session?: unknown } | null)?.session === side.session,
    );
    const assistant = [...events].reverse().find((event) => event.type === "assistant");
    if (assistant === undefined) return { text: "", done: false };
    const text = (assistant.data as { text?: unknown }).text;
    return { text: typeof text === "string" ? text : "", done: true };
  }, [side, snapshot.events]);

  // A background job that ended is news for the owner too, not only for the
  // next turn's prompt: the daemon pushes the same list it tells the model.
  const jobsNotice = useRef<number>(0);
  useEffect(() => {
    const finished = snapshot.jobsFinished;
    if (finished === null || finished.at === jobsNotice.current) return;
    jobsNotice.current = finished.at;
    if (finished.jobs.length === 0) return;
    const first = finished.jobs[0];
    const summary =
      finished.jobs.length === 1 && first !== undefined
        ? `Background job ${String(first.id)} ${first.status === "failed" ? "failed" : "finished"}: ${first.command}`
        : `${String(finished.jobs.length)} background jobs finished`;
    setNotice(summary);
  }, [snapshot.jobsFinished]);

  // How long the running turn has been silent. Reported, not judged: a
  // reasoning model may think for minutes, so the number is shown and the
  // Stop button stays the only verdict.
  const quiet = turnQuietMs(snapshot.events, turn, nowTick === 0 ? Date.now() : nowTick);
  const quietMinutes = Math.floor(quiet / 60_000);

  function openSettings(page: SettingsPage = "menu"): void {
    setView("settings");
    setSettingsPage(page);
    setMenuOpen(false);
  }

  // The soft keyboard must never cover the composer. The Android shell hands
  // the IME inset over as a CSS variable (edge-to-edge window); where there is
  // no native inset (a browser, a desktop window), visualViewport answers.
  useEffect(() => {
    const root = document.documentElement;
    const vv = window.visualViewport;
    const native = (): boolean => root.dataset["nativeKeyboard"] === "1";
    const apply = (): void => {
      if (vv === null || vv === undefined || native()) return;
      // A test environment (or an old shell) may expose a partial
      // visualViewport; a missing number is "no keyboard", never a crash.
      const height = typeof vv.height === "number" && Number.isFinite(vv.height) ? vv.height : window.innerHeight;
      const offset = typeof vv.offsetTop === "number" && Number.isFinite(vv.offsetTop) ? vv.offsetTop : 0;
      const inset = Math.max(0, window.innerHeight - height - offset);
      root.style.setProperty("--keyboard-inset", `${String(Math.round(inset))}px`);
    };
    const onKeyboard = (event: Event): void => {
      const height = (event as CustomEvent<{ height?: number }>).detail?.height ?? 0;
      if (height <= 0) return;
      const scroller = document.querySelector(".transcript");
      if (scroller !== null) scroller.scrollTo({ top: scroller.scrollHeight });
    };
    vv?.addEventListener("resize", apply);
    vv?.addEventListener("scroll", apply);
    window.addEventListener("roan-keyboard", onKeyboard);
    apply();
    return () => {
      vv?.removeEventListener("resize", apply);
      vv?.removeEventListener("scroll", apply);
      window.removeEventListener("roan-keyboard", onKeyboard);
    };
  }, []);

  // A deep link opens a conversation, a settings page or a chat draft. The OS
  // hands links to native shells; the web shell also accepts one from the URL
  // so a QR code, a note or a test can use the same shapes. The URL is cleaned
  // after it runs, so a refresh does not repeat the action.
  useEffect(() => {
    const action: AppLink | null = linkFromLocation(window.location.search, window.location.hash);
    if (action === null) return;
    window.history.replaceState(null, "", window.location.pathname);
    if (action.kind === "invalid") {
      setNotice(action.reason);
    } else if (action.kind === "settings") {
      const known = SETTINGS_ROWS.some(([page]) => page === action.page);
      if (known) openSettings(action.page as SettingsPage);
      else setNotice(`this Roan link points at an unknown settings page: ${action.page}`);
    } else if (action.kind === "session") {
      client.selectSession(action.session);
      setView("chat");
    } else if (action.kind === "chat") {
      if (action.session !== undefined) client.selectSession(action.session);
      setShared({ text: action.text, at: Date.now() });
      setView("chat");
    } else {
      setJoinCode(action.code);
      setNotice("Join code filled in — press Join to adopt the chain.");
    }
  }, []);

  // The theme is a setting and travels; "system" follows the operating system.
  // On Android the shell resolves "system" itself (it also paints the system
  // bars), and hands the answer over; elsewhere prefers-color-scheme decides.
  const [shellTheme, setShellTheme] = useState<"light" | "dark" | null>(null);
  useEffect(() => {
    const onShellTheme = (event: Event): void => {
      const theme = (event as CustomEvent<{ theme?: string }>).detail?.theme;
      if (theme === "light" || theme === "dark") setShellTheme(theme);
    };
    window.addEventListener("roan-shell-theme", onShellTheme);
    const fromDataset = document.documentElement.dataset["shellTheme"];
    if (fromDataset === "light" || fromDataset === "dark") setShellTheme(fromDataset);
    return () => window.removeEventListener("roan-shell-theme", onShellTheme);
  }, []);

  useEffect(() => {
    // A test environment or an old shell may not have matchMedia; the theme
    // then follows the explicit setting only instead of crashing the app.
    const media =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-color-scheme: light)")
        : null;
    const apply = (): void => {
      const systemLight = shellTheme !== null ? shellTheme === "light" : media?.matches === true;
      const light = snapshot.theme === "light" || (snapshot.theme === "system" && systemLight);
      document.documentElement.setAttribute("data-theme", light ? "light" : "dark");
    };
    apply();
    if (media === null || snapshot.theme !== "system") return;
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [snapshot.theme, shellTheme]);

  /** Everything the palette can do: the same places the rail and Settings reach. */
  const paletteActions = useMemo<readonly CommandAction[]>(
    () => [
      { id: "new-chat", label: "New chat", hint: "Ctrl/Cmd N" },
      { id: "temporary-chat", label: "Temporary chat", hint: "not kept in history" },
      { id: "search", label: "Search chats", hint: "Ctrl/Cmd K" },
      { id: "test-sync", label: "Test sync", hint: "probe every device" },
      { id: "shortcuts", label: "Keyboard shortcuts", hint: "?" },
      ...SETTINGS_ROWS.map(([page, label, hint]) => ({ id: `page:${page}`, label, hint })),
    ],
    [],
  );

  function runPalette(id: string): void {
    if (id === "new-chat") {
      newChat();
      return;
    }
    if (id === "temporary-chat") {
      client.newSession(undefined, true);
      setView("chat");
      return;
    }
    if (id === "search") {
      setMenuOpen(true);
      searchRef.current?.focus();
      return;
    }
    if (id === "test-sync") {
      openSettings("devices");
      void client.syncTest();
      return;
    }
    if (id === "shortcuts") {
      setShortcutsOpen(true);
      return;
    }
    if (id.startsWith("page:")) openSettings(id.slice("page:".length) as SettingsPage);
  }

  // The global keys: the palette owns Ctrl/Cmd-K, the rest are one-tap jumps.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      const typing =
        target !== null &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "n") {
        event.preventDefault();
        newChat();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key === ",") {
        event.preventDefault();
        openSettings("menu");
        return;
      }
      if (event.key === "?" && !typing) {
        event.preventDefault();
        setShortcutsOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const onboarded = snapshot.chain !== null && snapshot.chain !== "";

  if (!onboarded) {
    return (
      <div className="app app--onboarding">
        <header className="titlebar" data-tauri-drag-region>
          <div className="titlebar__brand" data-tauri-drag-region>
            <span className="titlebar__mark" aria-hidden="true" data-tauri-drag-region />
            <span className="titlebar__name" data-tauri-drag-region>
              Roan
            </span>
          </div>
        </header>

        <ConnectionBanner status={snapshot.status} reason={snapshot.error} onRetry={retryConnection} />
      <CommandPalette actions={paletteActions} onRun={runPalette} />
      <Shortcuts open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />

        <main className="onboarding">
          <h1 className="onboarding__title">Start on this device</h1>
          <p className="onboarding__slogan">One agent, everywhere</p>
          <p className="onboarding__text">
            A chain is the conversation and everything around it. Create one here,
            or join one that already exists — joining takes the chain's history as
            your own.
          </p>

          <button
            type="button"
            className="onboarding__primary"
            disabled={false}
            onClick={() => {
              try {
                client.createChain();
              } catch (error) {
                setNotice(error instanceof Error ? error.message : "could not create a chain");
              }
            }}
          >
            Create a new chain
          </button>

          <div className="onboarding__sep" aria-hidden="true">
            or
          </div>

          <label className="onboarding__label" htmlFor="join-code">
            Join an existing chain
          </label>
          <div className="onboarding__row">
            <input
              id="join-code"
              className="onboarding__input"
              value={joinCode}
              placeholder="code from the other device"
              onChange={(event) => setJoinCode(event.target.value)}
              spellCheck={false}
              autoComplete="off"
            />
            <button
              type="button"
              className="onboarding__secondary"
              disabled={joinCode.trim().length === 0}
              onClick={() => {
                try {
                  client.joinChain(joinCode);
                } catch (error) {
                  setNotice(error instanceof Error ? error.message : "could not join");
                }
              }}
            >
              Join
            </button>
          </div>

          {snapshot.invite !== null ? (
            <div className="onboarding__invite">
              <span className="onboarding__label">Code for the next device</span>
              <code className="onboarding__code">{snapshot.invite}</code>
            </div>
          ) : null}

          {snapshot.error !== null ? <p className="onboarding__error">{snapshot.error}</p> : null}
          {notice !== null ? <p className="onboarding__error">{notice}</p> : null}

          <p className="onboarding__hint">
            {snapshot.status === "open"
              ? "The daemon is running on this device."
              : "Create a chain to start, or join one with a code."}
          </p>

          <details className="onboarding__daemon">
            <summary className="onboarding__label">Daemon log</summary>
            <button type="button" className="onboarding__secondary" onClick={() => void loadLog()}>
              Load log
            </button>
            {logText !== null ? <pre className="onboarding__code onboarding__log">{logText}</pre> : null}
          </details>
        </main>
      </div>
    );
  }

  const inSettingsSubpage = view === "settings" && settingsPage !== "menu";
  const pageTitle =
    view === "chat"
      ? (sessions.find((entry) => entry.id === activeSession)?.title ?? "New chat")
      : settingsPage === "menu"
        ? "Settings"
        : (SETTINGS_ROWS.find(([id]) => id === settingsPage)?.[1] ?? "Settings");

  return (
    <div className={railExpanded ? "app" : "app app--rail-collapsed"}>
      <header className="titlebar" data-tauri-drag-region>
        {inSettingsSubpage ? (
          <button
            type="button"
            className="titlebar__menu"
            aria-label="Back"
            onClick={() => setSettingsPage("menu")}
          >
            ‹
          </button>
        ) : (
          <button
            type="button"
            className="titlebar__menu titlebar__menu--drawer"
            aria-label="Menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((open) => !open)}
          >
            ☰
          </button>
        )}
        <button
          type="button"
          className="titlebar__railtoggle"
          aria-label={railExpanded ? "Hide sidebar" : "Show sidebar"}
          aria-expanded={railExpanded}
          aria-controls="rail"
          onClick={toggleRail}
        >
          ☰
        </button>
        <span className="titlebar__title" data-tauri-drag-region>
          {pageTitle}
        </span>
        <button
          type="button"
          className={
            effort === "high"
              ? "titlebar__effort titlebar__effort--high"
              : effort === "low"
                ? "titlebar__effort titlebar__effort--low"
                : "titlebar__effort"
          }
          aria-label={`Thinking effort: ${effort ?? "normal"} — tap to change`}
          title={`Thinking effort: ${effort ?? "normal"} (low, normal, high)`}
          onClick={() => setSheetOpen(true)}
        >
          <span aria-hidden="true">◐</span>
        </button>
        <button
          type="button"
          className="titlebar__model"
          onClick={() => setSheetOpen(true)}
          title={`${snapshot.provider ?? "no provider"} — tap to switch`}
        >
          {shownModel ?? "Select a model"}
        </button>
      </header>

      <ConnectionBanner status={snapshot.status} reason={snapshot.error} onRetry={retryConnection} />
      <CommandPalette actions={paletteActions} onRun={runPalette} />
      <Shortcuts open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />

      <main className={view === "chat" ? "conversation" : "conversation conversation--panel"} aria-label="Conversation">
        {view === "chat" ? (
          <>
            <Transcript
              events={visible}
              pending={snapshot.pending}
              node={snapshot.node}
              onRegenerate={regenerate}
              onCheckpoint={() => {
                const title = sessions.find((entry) => entry.id === activeSession)?.title ?? "chat";
                client.checkpoint(title);
              }}
              onApprove={(req, allow) => {
                void client
                  .request("tool_approve", { req, allow })
                  .catch(() => {
                    /* the banner keeps its buttons; the next refresh tells the truth */
                  });
              }}
              onEditMessage={(text) => setShared({ text, at: Date.now() })}
            />
            {snapshot.stream !== null &&
            (snapshot.stream.session === null || snapshot.stream.session === activeSession) ? (
              <div
                className={
                  snapshot.stream.kind === "reasoning"
                    ? "live-answer live-answer--reasoning"
                    : "live-answer"
                }
                aria-live="polite"
              >
                {snapshot.stream.kind === "reasoning" ? (
                  <span className="live-answer__label">Thinking</span>
                ) : null}
                {snapshot.stream.text}
              </div>
            ) : null}
          </>
        ) : settingsPage === "menu" ? (
          <section className="panel settings">
            {SETTINGS_ROWS.map(([id, label, hint]) => (
              <button key={id} type="button" className="settings__row" onClick={() => setSettingsPage(id)}>
                <span className="settings__cell">
                  <span className="settings__label">{label}</span>
                  <span className="settings__hint">{hint}</span>
                </span>
                <span className="settings__chevron" aria-hidden="true">
                  ›
                </span>
              </button>
            ))}
          </section>
        ) : settingsPage === "providers" ? (
          <ProvidersPanel
            client={client}
            current={snapshot.model ?? "no model"}
            onProviderAdded={() => {
              setView("chat");
              setSheetOpen(true);
            }}
          />
        ) : settingsPage === "models" ? (
          <ModelRolesPanel client={client} />
        ) : settingsPage === "skills" ? (
          <SkillsPanel client={client} />
        ) : settingsPage === "memory" ? (
          <MemoryPanel client={client} />
        ) : settingsPage === "usage" ? (
          <UsagePanel events={snapshot.events} session={activeSession} />
        ) : settingsPage === "logs" ? (
          <LogsPanel url={`${window.location.protocol}//${window.location.host}/log`} />
        ) : settingsPage === "connections" ? (
          <ConnectionsPanel client={client} />
        ) : settingsPage === "computer" ? (
          <ComputerUsePanel
            client={client}
            session={activeSession}
            sessionTitle={sessions.find((entry) => entry.id === activeSession)?.title ?? "This chat"}
          />
        ) : settingsPage === "minis" ? (
          <MinisPanel client={client} />
        ) : settingsPage === "jobs" ? (
          <JobsPanel client={client} />
        ) : settingsPage === "commands" ? (
          <CommandsPanel client={client} events={snapshot.events} />
        ) : settingsPage === "agent" ? (
          <CapabilitiesPanel client={client} />
        ) : settingsPage === "tools" ? (
          <ToolsPanel client={client} />
        ) : settingsPage === "workspace" ? (
          <WorkspacePanel client={client} />
        ) : settingsPage === "schedules" ? (
          <>
            <SchedulesPanel client={client} />
            <GoalsPanel
              goals={foldGoals(snapshot.events)}
              onClose={(id) => void client.request("goal_update", { id, status: "done" })}
              onCreate={(text) => void client.request("goal", { text })}
            />
          </>
        ) : settingsPage === "checkpoints" ? (
          <CheckpointsPanel
            client={client}
            onRewind={(seq) => {
              client.rewind(seq);
              setView("chat");
            }}
          />
        ) : settingsPage === "appearance" ? (
          <AppearancePage client={client} current={snapshot.theme} />
        ) : settingsPage === "doctor" ? (
          <DoctorCard client={client} />
        ) : settingsPage === "import" ? (
          <ImportPage client={client} />
        ) : settingsPage === "git" ? (
          <GitPage client={client} />
        ) : settingsPage === "devices" ? (
          <>
            <DevicesPage snapshot={snapshot} client={client} />
            <WebAccessCard client={client} />
          </>
        ) : settingsPage === "storage" ? (
          <StorageWindowPage client={client} />
        ) : (
          <AboutPage snapshot={snapshot} client={client} logText={logText} onLoadLog={() => void loadLog()} />
        )}
      </main>

      {menuOpen ? (
        <button
          type="button"
          className="rail__scrim"
          aria-label="Close menu"
          onClick={() => setMenuOpen(false)}
        />
      ) : null}

      <aside id="rail" className={menuOpen ? "rail rail--open" : "rail"} aria-label="Conversations">
        <div className="rail__brand">
          <span className="rail__mark" aria-hidden="true" />
          <span className="rail__name">Roan</span>
        </div>

        <button
          type="button"
          className="rail__new"
          disabled={disabled}
          onClick={newChat}
        >
          ＋ New chat
        </button>
        <button
          type="button"
          className="rail__new rail__new--temporary"
          disabled={disabled}
          title="A chat that ends when you start another one; it is not kept in history"
          onClick={() => {
            client.newSession(undefined, true);
            setView("chat");
          }}
        >
          ◌ Temporary chat
        </button>
        <button
          type="button"
          className="rail__new rail__new--tasks"
          disabled={activeSession === null}
          title="The task list Roan keeps for this conversation"
          onClick={() => setTodoOpen(true)}
        >
          ☑ Task list{tasks.length > 0 ? ` · ${String(tasks.filter((task) => !task.done).length)} open` : ""}
        </button>

        <input
          ref={searchRef}
          className="rail__search"
          placeholder="Search chats  ·  Ctrl-K"
          value={sessionQuery}
          onChange={(event) => setSessionQuery(event.target.value)}
        />

        {exportNote !== null ? <p className="rail__exportnote">{exportNote}</p> : null}
        <div className="rail__sessions">
          <ul className="rail__list">
            {sessions
              .filter((session) => {
                const needle = sessionQuery.trim().toLowerCase();
                if (needle.length === 0) return true;
                if (session.title.toLowerCase().includes(needle)) return true;
                return (sessionText.get(session.id) ?? "").includes(needle);
              })
              .map((session) => (
                <li key={session.id}>
                  {renaming !== null && renaming.id === session.id ? (
                    <input
                      className="rail__rename"
                      autoFocus
                      aria-label="Rename chat"
                      // Typing replaces the old name instead of appending to it.
                      onFocus={(event) => event.target.select()}
                      value={renaming.draft}
                      onChange={(event) => setRenaming({ id: session.id, draft: event.target.value })}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          const title = renaming.draft.trim();
                          if (title.length > 0) client.renameSession(session.id, title);
                          setRenaming(null);
                        } else if (event.key === "Escape") {
                          setRenaming(null);
                        }
                      }}
                    />
                  ) : (
                    <div
                      className={
                        session.id === activeSession ? "rail__row rail__row--active" : "rail__row"
                      }
                    >
                      <button
                        type="button"
                        className="rail__session"
                        aria-current={session.id === activeSession ? "true" : undefined}
                        onClick={() => {
                          client.selectSession(session.id);
                          setView("chat");
                          setMenuOpen(false);
                        }}
                        title={`${session.title} — ${String(session.messages)} messages`}
                      >
                        {session.title}
                      </button>
                      <button
                        type="button"
                        className="rail__edit"
                        aria-label={`Rename ${session.title}`}
                        title="Rename"
                        onClick={() => setRenaming({ id: session.id, draft: session.title })}
                      >
                        ✎
                      </button>
                      <button
                        type="button"
                        className="rail__edit"
                        aria-label={`Export ${session.title}`}
                        title="Export as markdown"
                        onClick={() => {
                          void client
                            .request<{ ok?: boolean; path?: string; shared?: string | null; error?: string }>("export", { what: session.id })
                            .then((answer) => {
                              setExportNote(
                                answer.ok === true && answer.path !== undefined
                                  ? `Exported to ${answer.path}${answer.shared !== null && answer.shared !== undefined ? ` and ${answer.shared}` : ""}`
                                  : `Export failed: ${answer.error ?? "the daemon did not answer"}`,
                              );
                            })
                            .catch(() => setExportNote("Export failed: the daemon did not answer"));
                        }}
                      >
                        ⤓
                      </button>
                      <button
                        type="button"
                        className="rail__edit"
                        aria-label={`Archive ${session.title}`}
                        title="Archive"
                        onClick={() => {
                          void client.archiveSession(session.id);
                        }}
                      >
                        ▣
                      </button>
                      <button
                        type="button"
                        className="rail__edit"
                        aria-label={`Delete ${session.title}`}
                        title="Delete"
                        onClick={() => {
                          if (confirm(`Delete "${session.title}"? It cannot be undone.`)) {
                            void client.deleteSession(session.id);
                          }
                        }}
                      >
                        ✕
                      </button>
                    </div>
                  )}
                </li>
              ))}
          </ul>
          {snapshot.archivedSessions.length > 0 ? (
            <div className="rail__archived">
              <button
                type="button"
                className="rail__archivetoggle"
                aria-expanded={showArchived}
                onClick={() => setShowArchived((value) => !value)}
              >
                {showArchived ? "Hide archived" : `Archived (${String(snapshot.archivedSessions.length)})`}
              </button>
              {showArchived ? (
                <ul className="rail__list">
                  {snapshot.archivedSessions.map((session) => (
                    <li key={session.id}>
                      <div className="rail__row">
                        <span className="rail__session rail__session--archived" title={session.title}>
                          {session.title}
                        </span>
                        <button
                          type="button"
                          className="rail__edit"
                          aria-label={`Unarchive ${session.title}`}
                          title="Unarchive"
                          onClick={() => {
                            void client.archiveSession(session.id, false);
                          }}
                        >
                          ↺
                        </button>
                        <button
                          type="button"
                          className="rail__edit"
                          aria-label={`Delete ${session.title}`}
                          title="Delete"
                          onClick={() => {
                            if (confirm(`Delete "${session.title}"? It cannot be undone.`)) {
                              void client.deleteSession(session.id);
                            }
                          }}
                        >
                          ✕
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </div>

        <button
          type="button"
          className={view === "settings" ? "rail__footer rail__footer--active" : "rail__footer"}
          onClick={() => openSettings()}
        >
          ⚙ Settings
        </button>
      </aside>

      <footer className={view === "chat" ? "dock" : "dock dock--hidden"}>
        {turn !== null ? (
          <div className={quiet >= 300_000 ? "dock__state dock__state--stuck" : "dock__state"}>
            <span className="dock__dot" aria-hidden="true" />
            Roan is working · {phase}
            {quiet >= 120_000 ? (
              <span className="dock__quiet"> · no updates for {String(quietMinutes)}m</span>
            ) : null}
            {quiet >= 300_000 ? <span className="dock__quiet"> · looks stuck</span> : null}
            <button type="button" className="dock__stop" onClick={() => void client.cancelTurn()}>
              Stop
            </button>
          </div>
        ) : null}
        <SkillProposals
          proposals={skillProposals}
          onAnswer={(id, approve) => {
            void client
              .request<{ ok?: boolean; error?: string }>(approve ? "skill_approve" : "skill_reject", { id })
              .then((answer) => {
                if (answer.ok !== true) setNotice(answer.error ?? "could not answer the skill proposal");
              })
              .catch((error: unknown) => {
                setNotice(error instanceof Error ? error.message : "could not answer the skill proposal");
              });
          }}
        />
        {side !== null ? (
          <SideCard
            question={side.question}
            answer={
              sideAnswer.text.length > 0
                ? sideAnswer.text
                : snapshot.stream !== null && snapshot.stream.session === side.session && snapshot.stream.kind === "assistant"
                  ? snapshot.stream.text
                  : ""
            }
            done={sideAnswer.done}
            onClose={() => setSide(null)}
          />
        ) : null}
        {snapshot.ask !== null ? (
          <AskCard
            question={snapshot.ask.question}
            options={snapshot.ask.options}
            onAnswer={(answer) => void client.answerUser(snapshot.ask?.id ?? "", answer)}
          />
        ) : null}
        <QueueBar
          queued={snapshot.queued !== null && snapshot.queued.session === activeSession ? snapshot.queued.items : []}
          onRemove={(index) => void client.removeQueued(index)}
        />
        <Composer
          disabled={disabled}
          placeholder={placeholder}
          onSend={send}
          prefill={shared}
          onPickFile={() => setView("chat")}
          client={client}
          planMode={planMode}
          onPlanModeChange={setPlanMode}
          steerable={turn !== null && !disabled}
          onSteer={(text) => void client.steer(text)}
          focusSignal={focusSignal}
          commands={commands}
          onCommand={runCommand}
        />
      </footer>

      {todoOpen ? (
        <TodoSheet
          tasks={tasks}
          onToggle={(id, done) => void client.todoSet(activeSession, done ? "done" : "reopen", id)}
          onRemove={(id) => void client.todoSet(activeSession, "remove", id)}
          onClear={() => void client.todoSet(activeSession, "clear")}
          onClose={() => setTodoOpen(false)}
        />
      ) : null}

      {sheetOpen ? (
        <ModelSheet
          client={client}
          provider={snapshot.provider ?? null}
          model={shownModel ?? null}
          session={activeSession}
          onClose={() => {
            setSheetOpen(false);
            refreshEffort();
          }}
        />
      ) : null}
    </div>
  );
}

/** The chain's members and the invite, out of the chat drawer. */
function DevicesPage({
  snapshot,
  client,
}: {
  snapshot: ChainSnapshot;
  client: ChainClient;
}): ReactElement {
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [renamingNode, setRenamingNode] = useState<{ id: string; draft: string } | null>(null);
  return (
    <section className="panel">
      <header className="panel__head">
        <h2 className="panel__title">Sync</h2>
      </header>
      <p className="panel__sub">Every device runs its own Roan; the chain keeps them equal.</p>
      <ul className="panel__list">
        <li className="panel__item">
          <span className="panel__path">Chain</span>
          <span className="panel__src">{snapshot.chain}</span>
        </li>
        <li className="panel__item">
          <span className="panel__path">Link</span>
          <span className="panel__src">
            {snapshot.peers.length > 0
              ? `live with ${String(snapshot.peers.length)} node${snapshot.peers.length === 1 ? "" : "s"}`
              : "this device only"}
          </span>
        </li>
        <li className="panel__item">
          <span className="panel__path">Daemon</span>
          <span className="panel__src">{snapshot.status === "open" ? "running" : "waiting"}</span>
        </li>
        <li className="panel__item">
          <span className="panel__path">History</span>
          <span className="panel__src">
            {snapshot.sync === undefined
              ? "not reported by this daemon"
              : snapshot.sync.upToDate
                ? `up to date at #${String(snapshot.lastSeq)}`
                : `syncing #${String(snapshot.lastSeq)}${snapshot.sync.targetHead === null ? "" : ` of #${String(snapshot.sync.targetHead)}`}`}
          </span>
        </li>
      </ul>

      <h3 className="panel__label">Nodes in this chain</h3>
      <ul className="panel__list">
        {snapshot.nodes.map((entry) => {
          // The daemon knows best (it reports self as live); peers are the fallback.
          const live = entry.live ?? (snapshot.peers.includes(entry.node) || snapshot.peers.includes(entry.name));
          const here = entry.node === snapshot.node;
          const granted = snapshot.sync?.grants?.find((grant) => grant.node === entry.node)?.enabled === true;
          return (
            <li key={entry.node} className="sync__node">
              {renamingNode !== null && renamingNode.id === entry.node ? (
                <input
                  className="rail__rename"
                  autoFocus
                  aria-label="Rename node"
                  onFocus={(event) => event.target.select()}
                  value={renamingNode.draft}
                  onChange={(event) => setRenamingNode({ id: entry.node, draft: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      const name = renamingNode.draft.trim();
                      if (name.length > 0) client.renameNode(entry.node, name);
                      setRenamingNode(null);
                    } else if (event.key === "Escape") {
                      setRenamingNode(null);
                    }
                  }}
                />
              ) : (
                <>
                  <span className={live ? "sync__dot sync__dot--live" : "sync__dot"} aria-hidden="true" />
                  <span className="sync__name">{entry.name}</span>
                  {here ? <span className="sync__here">this device</span> : null}
                  <span className="sync__addr">{entry.host.length > 0 ? `${entry.host}:${String(entry.port)}` : "address unknown"}</span>
                  <button
                    type="button"
                    className="rail__edit"
                    aria-label={`Rename ${entry.name}`}
                    title="Rename"
                    onClick={() => setRenamingNode({ id: entry.node, draft: entry.name })}
                  >
                    ✎
                  </button>
                  {here ? (
                    <button
                      type="button"
                      className="rail__edit"
                      aria-label={
                        granted
                          ? "Stop allowing other devices to run read-only commands here"
                          : "Allow other devices to run read-only commands here"
                      }
                      title={
                        granted
                          ? "Other devices may ask me for allowlisted read-only commands; tap to revoke"
                          : "Allow the other devices of this chain to ask me for allowlisted read-only commands"
                      }
                      onClick={() => void client.grantDevice(entry.node, !granted)}
                    >
                      {granted ? "🔓" : "🔒"}
                    </button>
                  ) : null}
                </>
              )}
            </li>
          );
        })}
      </ul>
      <h3 className="panel__label">Links</h3>
      {snapshot.sync?.peers === undefined || snapshot.sync.peers.length === 0 ? (
        <p className="panel__hint">No peer link is open. The other devices will be dialed again automatically.</p>
      ) : (
        <ul className="panel__list">
          {snapshot.sync.peers.map((link) => {
            const behind = link.head === null ? null : snapshot.lastSeq - link.head;
            const freshness =
              link.lastSeen === null
                ? "not heard from yet"
                : link.lastSeen > Date.now()
                  ? "just now"
                  : `${String(Math.max(0, Math.round((Date.now() - link.lastSeen) / 1000)))}s ago`;
            return (
              <li key={`${link.node}-${link.endpoint}-${link.direction}`} className="panel__item">
                <span className="panel__path">
                  {link.node} · {link.direction}
                </span>
                <span className="panel__src">
                  {link.connected ? "live" : link.status} ·{" "}
                  {link.head === null
                    ? "head unknown"
                    : behind === null || behind === 0
                      ? `at #${String(link.head)}`
                      : behind > 0
                        ? `#${String(link.head)}, ${String(behind)} behind`
                        : `#${String(link.head)}, ${String(-behind)} ahead`}{" "}
                  · {freshness}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <h3 className="panel__label">Self-test</h3>
      <button type="button" className="panel__secondary" onClick={() => void client.syncTest()}>
        Test sync
      </button>
      {snapshot.sync?.test === undefined ? (
        <p className="panel__hint">
          A test writes one probe event and reconnects every link, then checks each device&apos;s head.
        </p>
      ) : (
        <div>
          <p className="panel__sub">
            Probe #{String(snapshot.sync.test.probe.seq)}:{" "}
            {snapshot.sync.test.ok
              ? "every device confirmed."
              : `${String(snapshot.sync.test.pending.length)} waiting: ${snapshot.sync.test.pending.join(", ")}`}
          </p>
          <ul className="panel__list">
            {snapshot.sync.test.nodes.map((node) => (
              <li key={node.node} className="panel__item">
                <span className="panel__path">{node.node}</span>
                <span className="panel__src">
                  {node.confirmed
                    ? "confirmed"
                    : node.connected
                      ? "connected, not caught up yet"
                      : "not connected"}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="panel__hint">A rename rides the chain: every device shows the same roster.</p>
      <button
        type="button"
        className="panel__leave-open"
        onClick={() => {
          void client
            .request<{ ok?: boolean; path?: string; shared?: string | null; count?: number; error?: string }>("export", { what: "chain" })
            .then((answer) =>
              alert(
                answer.ok === true && answer.path !== undefined
                  ? `Exported ${String(answer.count ?? 0)} events to ${answer.path}`
                  : `Export failed: ${answer.error ?? "the daemon did not answer"}`,
              ),
            )
            .catch(() => alert("Export failed: the daemon did not answer"));
        }}
      >
        Export the whole chain (JSONL)
      </button>
      {snapshot.invite !== null ? <InviteBlock code={snapshot.invite} /> : null}
      <p className="panel__hint">
        The invite turns another device into a member of this chain: it takes the whole history as
        its own.
      </p>
      {confirmLeave ? (
        <div className="panel__leave">
          <p className="panel__leave-text">
            Leave this chain? The history stays on this machine under a timestamped archive —
            nothing is deleted — and Roan comes back as an empty start: create a new chain or join
            one with a code.
          </p>
          <div className="panel__leave-row">
            <button type="button" className="panel__leave-cancel" onClick={() => setConfirmLeave(false)}>
              Stay
            </button>
            <button
              type="button"
              className="panel__leave-go"
              onClick={() => client.leaveChain()}
            >
              Leave
            </button>
          </div>
        </div>
      ) : (
        <button type="button" className="panel__leave-open" onClick={() => setConfirmLeave(true)}>
          Leave this chain
        </button>
      )}
    </section>
  );
}

/** The Android storage window: the shared storages as siblings of the home. */
function StorageWindowPage({ client }: { client: ChainClient }): ReactElement {
  const [result, setResult] = useState<{ ok?: boolean; created?: string[]; existed?: string[]; refused?: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <section className="panel">
      <header className="panel__head">
        <h2 className="panel__title">Storage window</h2>
      </header>
      <p className="panel__sub">
        The agent's home stays app-private; the shared storages appear next to it as windows —
        nothing is copied or moved. Android only, and it needs All files access.
      </p>
      <button
        type="button"
        className="panel__leave-open"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void client
            .request<{ ok?: boolean; created?: string[]; existed?: string[]; refused?: string | null }>("storage_window", {})
            .then((answer) => setResult(answer))
            .catch(() => setResult({ ok: false, refused: "the daemon did not answer" }))
            .finally(() => setBusy(false));
        }}
      >
        {busy ? "Opening…" : "Open the storage window"}
      </button>
      {result !== null ? (
        <p className="panel__hint">
          {result.refused !== null && result.refused !== undefined
            ? result.refused
            : `Windows open: ${[...(result.created ?? []), ...(result.existed ?? [])].join(", ")}`}
        </p>
      ) : null}
    </section>
  );
}

/** The facts about this instance, out of the conversation's way. */
function AboutPage({
  snapshot,
  client,
  logText,
  onLoadLog,
}: {
  snapshot: ChainSnapshot;
  client: ChainClient;
  logText: string | null;
  onLoadLog: () => void;
}): ReactElement {
  return (
    <section className="panel">
      <header className="panel__head">
        <h2 className="panel__title">About</h2>
        <p className="panel__slogan">One agent, everywhere</p>
      </header>
      <ul className="panel__list">
        <li className="panel__item">
          <span className="panel__path">Version</span>
          <span className="panel__src">{pkg.version}</span>
        </li>
        <li className="panel__item">
          <span className="panel__path">Node</span>
          <span className="panel__src">{snapshot.node}</span>
        </li>
        <li className="panel__item">
          <span className="panel__path">Chain</span>
          <span className="panel__src">{snapshot.chain}</span>
        </li>
        <li className="panel__item">
          <span className="panel__path">Daemon</span>
          <span className="panel__src">{snapshot.status === "open" ? "running" : "waiting"}</span>
        </li>
      </ul>
      <DoctorCard client={client} />
      <UpdateCard daemon={client} />
      <details className="onboarding__daemon">
        <summary className="panel__label">Daemon log</summary>
        <button type="button" className="panel__secondary panel__secondary--inline" onClick={onLoadLog}>
          Load log
        </button>
        {logText !== null ? <pre className="onboarding__code onboarding__log">{logText}</pre> : null}
      </details>
    </section>
  );
}

/** The invite is a long string that is only interesting once, so it stays shut. */
function InviteBlock({ code }: { code: string }): ReactElement {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  return (
    <div className="rail__invite">
      <button type="button" className="panel__secondary" onClick={() => setOpen((value) => !value)}>
        {open ? "Hide the invite" : "Invite a device"}
      </button>
      {open ? (
        <>
          <code className="onboarding__code">{code}</code>
          <button
            type="button"
            className="rail__invitecopy"
            onClick={() => {
              void navigator.clipboard?.writeText(code).then(
                () => setCopied(true),
                () => setCopied(false),
              );
            }}
          >
            {copied ? "Copied" : "Copy"}
          </button>
        </>
      ) : null}
    </div>
  );
}

/** The workspace repository: changed files and a commit box, straight from git. */
interface GitStatusReply {
  ok?: boolean;
  error?: string;
  branch?: string;
  workspace?: string;
  entries?: readonly { status: string; path: string }[];
}

function toChangedFiles(entries: GitStatusReply["entries"]): GitChangedFile[] {
  return (entries ?? []).map((entry) => {
    const index = entry.status.charAt(0);
    const worktree = entry.status.charAt(1);
    const untracked = index === "?" && worktree === "?";
    return {
      path: entry.path,
      code: entry.status.trim(),
      staged: !untracked && index !== " " && index !== "",
      unstaged: !untracked && worktree !== " " && worktree !== "",
      untracked,
    };
  });
}

function GitPage({ client }: { client: ChainClient }): ReactElement {
  const [branch, setBranch] = useState<string>("");
  const [workspace, setWorkspace] = useState<string>("");
  const [files, setFiles] = useState<GitChangedFile[]>([]);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);

  const load = (): void => {
    client
      .request<GitStatusReply>("git_status")
      .then((reply) => {
        if (reply.ok === false) {
          setError(reply.error ?? "git did not answer");
          return;
        }
        setError(null);
        setBranch(reply.branch ?? "");
        setWorkspace(reply.workspace ?? "");
        setFiles(toChangedFiles(reply.entries));
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "git did not answer"));
  };

  useEffect(() => {
    load();
  }, []);

  const commit = (message: string): void => {
    setBusy(true);
    setStatus(null);
    client
      .request<{ ok?: boolean; error?: string; output?: string }>("git_commit", { message })
      .then((reply) => {
        setStatus(reply.ok === true ? (reply.output ?? "committed") : (reply.error ?? "commit failed"));
        setDraft("");
        load();
      })
      .catch((cause: unknown) => setStatus(cause instanceof Error ? cause.message : "commit failed"))
      .finally(() => setBusy(false));
  };

  return (
    <section className="panel">
      <header className="panel__head">
        <h2 className="panel__title">Git</h2>
      </header>
      <p className="panel__sub">
        {error !== null
          ? error
          : workspace.length > 0
            ? `Repository: ${workspace}${branch.length > 0 ? ` on ${branch}` : ""}`
            : "Reading the workspace repository…"}
      </p>
      {error === null ? (
        <GitPanel files={files} onCommit={commit} status={status} draft={draft} busy={busy} />
      ) : null}
      <button type="button" className="panel__secondary" onClick={load} disabled={busy}>
        Refresh
      </button>
    </section>
  );
}

/** The doctor, on the About screen: what this device and the chain look like. */
function DoctorCard({ client }: { client: ChainClient }): ReactElement {
  const [text, setText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="panel__item">
      <span className="panel__path">Diagnostics</span>
      <button
        type="button"
        className="panel__secondary"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          client
            .request<{ ok?: boolean; text?: string; error?: string }>("doctor")
            .then((reply) => setText(reply.ok === true ? (reply.text ?? "no diagnostics") : (reply.error ?? "doctor failed")))
            .catch((cause: unknown) => setText(cause instanceof Error ? cause.message : "doctor failed"))
            .finally(() => setBusy(false));
        }}
      >
        Run diagnostics
      </button>
      {text !== null ? <pre className="onboarding__code onboarding__log">{text}</pre> : null}
    </div>
  );
}

/** Bring instruction files from other agents into this home. */
function ImportPage({ client }: { client: ChainClient }): ReactElement {
  const [folders, setFolders] = useState("");
  const [candidates, setCandidates] = useState<ImportCandidate[]>([]);
  const [plan, setPlan] = useState<ImportPlanView | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const paths = folders
    .split(/[,\s]+/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  const scan = (): void => {
    if (paths.length === 0) {
      setStatus("Name at least one folder to look in (for example ~/code).");
      return;
    }
    setBusy(true);
    setStatus(null);
    client
      .request<{ ok?: boolean; files?: ImportCandidate[]; error?: string }>("import_discover", { candidates: paths })
      .then((reply) => {
        if (reply.ok === false) {
          setStatus(reply.error ?? "discovery failed");
          return;
        }
        setCandidates(reply.files ?? []);
        return client.request<{ ok?: boolean; plan?: ImportPlanView; error?: string }>("import_plan", {
          candidates: paths,
        });
      })
      .then((reply) => {
        if (reply === undefined) return;
        if (reply.ok === false) {
          setStatus(reply.error ?? "planning failed");
          return;
        }
        setPlan(reply.plan ?? null);
      })
      .catch((cause: unknown) => setStatus(cause instanceof Error ? cause.message : "import failed"))
      .finally(() => setBusy(false));
  };

  const apply = (): void => {
    setBusy(true);
    setStatus(null);
    client
      .request<{ ok?: boolean; written?: string[]; conflicts?: { path: string }[]; error?: string }>("import_apply", {
        candidates: paths,
        confirm: true,
      })
      .then((reply) => {
        if (reply.ok === false) {
          setStatus(reply.error ?? "import failed");
          return;
        }
        const written = reply.written?.length ?? 0;
        const conflictCount = reply.conflicts?.length ?? 0;
        setStatus(`Imported ${String(written)} file(s); ${String(conflictCount)} left alone.`);
        return client
          .request<{ ok?: boolean; plan?: ImportPlanView }>("import_plan", { candidates: paths })
          .then((next) => setPlan(next.plan ?? null));
      })
      .catch((cause: unknown) => setStatus(cause instanceof Error ? cause.message : "import failed"))
      .finally(() => setBusy(false));
  };

  return (
    <section className="panel">
      <header className="panel__head">
        <h2 className="panel__title">Import</h2>
      </header>
      <p className="panel__sub">
        Look for instruction files other agents left behind (AGENTS.md, CLAUDE.md, …) and copy them into
        this home under <code>imported/</code>. Nothing that already exists is overwritten.
      </p>
      <label className="onboarding__label" htmlFor="import-folders">
        Folders to look in
      </label>
      <input
        id="import-folders"
        className="onboarding__input"
        value={folders}
        placeholder="~/code, ~/projects"
        onChange={(event) => setFolders(event.target.value)}
        spellCheck={false}
      />
      <button type="button" className="panel__secondary" onClick={scan} disabled={busy}>
        Scan
      </button>
      {status !== null ? <p className="panel__sub">{status}</p> : null}
      {plan !== null ? (
        <ImportPanel
          candidates={candidates}
          plan={plan}
          status={status}
          onImport={apply}
        />
      ) : null}
    </section>
  );
}

/** Dark, light, or follow the operating system. A setting, so it travels. */
function AppearancePage({
  client,
  current,
}: {
  client: ChainClient;
  current: "dark" | "light" | "system";
}): ReactElement {
  const [choice, setChoice] = useState<"dark" | "light" | "system">(current);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => setChoice(current), [current]);

  const pick = (value: "dark" | "light" | "system"): void => {
    setChoice(value);
    setStatus(null);
    client
      .request<{ ok?: boolean; theme?: string; error?: string }>("theme_set", { theme: value })
      .then((reply) => {
        if (reply.ok === false) setStatus(reply.error ?? "could not save the theme");
      })
      .catch((cause: unknown) => setStatus(cause instanceof Error ? cause.message : "could not save the theme"));
  };

  const options: readonly { value: "dark" | "light" | "system"; label: string; hint: string }[] = [
    { value: "system", label: "System", hint: "follow the operating system" },
    { value: "dark", label: "Dark", hint: "the one this app shipped with" },
    { value: "light", label: "Light", hint: "for daylight and projectors" },
  ];

  return (
    <section className="panel">
      <header className="panel__head">
        <h2 className="panel__title">Appearance</h2>
      </header>
      <p className="panel__sub">The choice travels with the chain: every device of yours looks the same.</p>
      <ul className="panel__list">
        {options.map((option) => (
          <li key={option.value} className="panel__item appearance__row">
            <span className="panel__path">{option.label}</span>
            <span className="panel__src">
              {option.hint}
              {choice === option.value ? " · selected" : ""}
            </span>
            <button
              type="button"
              className="panel__secondary"
              disabled={choice === option.value}
              onClick={() => pick(option.value)}
            >
              Use
            </button>
          </li>
        ))}
      </ul>
      {status !== null ? <p className="panel__sub">{status}</p> : null}
    </section>
  );
}

/**
 * A question from the agent, answered in the app. It sits where the composer
 * would be, so the turn waits on a real screen instead of guessing.
 */
function AskCard({
  question,
  options,
  onAnswer,
}: {
  question: string;
  options: readonly string[];
  onAnswer: (answer: string) => void;
}): ReactElement {
  const [answer, setAnswer] = useState("");
  return (
    <section className="panel ask" aria-label="A question from Roan">
      <p className="ask__question">{question}</p>
      {options.length > 0 ? (
        <div className="ask__options">
          {options.map((option) => (
            <button key={option} type="button" className="panel__secondary" onClick={() => onAnswer(option)}>
              {option}
            </button>
          ))}
        </div>
      ) : null}
      <form
        className="ask__form"
        onSubmit={(event) => {
          event.preventDefault();
          onAnswer(answer.trim());
        }}
      >
        <input
          className="onboarding__input"
          value={answer}
          aria-label="Your answer"
          placeholder="Type an answer"
          onChange={(event) => setAnswer(event.target.value)}
          spellCheck={false}
        />
        <button type="submit" className="panel__secondary">
          Answer
        </button>
        <button type="button" className="panel__secondary" onClick={() => onAnswer("")}>
          Skip
        </button>
      </form>
    </section>
  );
}

/** The answer to a `/btw` question: beside the chat, never inside it. */
function SideCard({
  question,
  answer,
  done,
  onClose,
}: {
  question: string;
  answer: string;
  done: boolean;
  onClose: () => void;
}): ReactElement {
  return (
    <section className="panel ask" aria-label="A side question">
      <p className="ask__question">
        <strong>Aside:</strong> {question}
      </p>
      <p className="panel__sub">
        {answer.length > 0 ? answer : done ? "(no answer)" : "Thinking beside the conversation…"}
      </p>
      <div className="ask__options">
        <button type="button" className="panel__secondary" onClick={onClose}>
          Dismiss
        </button>
      </div>
    </section>
  );
}
