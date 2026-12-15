import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ReactElement } from "react";
import { ChainClient, openTurn, turnPhase, turnQuietMs } from "./chain.js";
import { conversationModel } from "../../src/chain/session-model.js";
import { todosFromEvents } from "../../src/chain/todos.js";
import { Composer, type ComposerAttachments } from "./components/Composer.js";
import { CompactCard, ContextMeter, type CompactPreviewData, type MeterReading } from "./components/ContextMeter.js";
import { RecapCard } from "./components/RecapCard.js";
import { sessionRecap } from "./recap.js";
import { slashCommands } from "./commands.js";
import { proposedSkills } from "../../src/skills/fold.js";
import { SkillProposals } from "./components/SkillProposals.js";
import { CommandPalette, type CommandAction } from "./components/CommandPalette.js";
import { Shortcuts } from "./components/Shortcuts.js";
import QueueBar from "./components/QueueBar.js";
import { ControllingBar } from "./components/ControllingBar.js";
import { ModelSheet } from "./components/ModelSheet.js";
import { TodoSheet } from "./components/TodoSheet.js";
import { ConnectionBanner } from "./components/ConnectionBanner.js";
import { AskCard } from "./components/AskCard.js";
import { TitleBar } from "./components/TitleBar.js";
import { Rail } from "./components/Rail.js";
import { Conversation } from "./components/Conversation.js";
import { SideCard } from "./components/SideCard.js";
import { OnboardingScreen } from "./screens/OnboardingScreen.js";
import { SetupGuide } from "./components/SetupGuide.js";
import { setupGuideVisible, type SetupFacts } from "./onboarding.js";
import { SettingsView } from "./screens/SettingsView.js";
import { SETTINGS_ROWS, type SettingsPage } from "./settings.js";
import { CONTROL_TOKEN, NODE, SOCKET_URL, rememberControlToken, watchControlToken } from "./host.js";
import { pairingCodeFromLocation, pairingRecoveryHint, redeemPairingCode, stripPairingCode } from "./pairing.js";
import { browserStorage, readRailExpanded, writeRailExpanded } from "./rail.js";
import { pendingApprovalsBySession, planModeFor, sentPrompts, sessionsWithActive, sideAnswerFor, visibleEvents } from "./conversation.js";
import { shellPaletteActions } from "./palette.js";
import { loadDaemonLog } from "./log.js";
import { useEffort } from "./useEffort.js";
import { useVoice } from "./useVoice.js";
import { useNowTick } from "./useNowTick.js";
import { useJobsNotice } from "./useJobsNotice.js";
import { useNotifications } from "./useNotifications.js";
import { useShareInbox } from "./useShareInbox.js";
import { useDeepLink } from "./useDeepLink.js";
import { useShellTheme } from "./useShellTheme.js";
import { useKeyboardInset } from "./useKeyboardInset.js";
import { useGlobalKeys } from "./useGlobalKeys.js";
import { resolveKeybindings } from "../../src/keybindings.js";
import { parseDaemonUpdateCheck, type DaemonUpdateReply } from "./update.js";

export default function App({ client: injected }: { client?: ChainClient } = {}): ReactElement {
  // The app owns one client; a test may hand in its own with a fake socket.
  const client = useMemo(
    () => injected ?? new ChainClient({ url: SOCKET_URL, node: NODE, controlToken: CONTROL_TOKEN }),
    [injected],
  );
  const snapshot = useSyncExternalStore(client.subscribe, client.getSnapshot);
  const turn = useMemo(() => openTurn(snapshot.events), [snapshot.events]);
  const phase = useMemo(() => turnPhase(snapshot.events, turn), [snapshot.events, turn]);
  const activeSession = snapshot.activeSession ?? snapshot.sessions.at(-1)?.id ?? null;

  const sessions = useMemo(
    () => sessionsWithActive(snapshot.sessions, snapshot.activeSession, snapshot.archivedSessions),
    [snapshot.sessions, snapshot.activeSession, snapshot.archivedSessions],
  );
  /** The message a search hit asked to land on, with a stamp per jump. */
  const [jump, setJump] = useState<{ session: string; seq: number; at: number } | null>(null);

  const planMode = useMemo(
    () => planModeFor(snapshot.events, activeSession),
    [snapshot.events, activeSession],
  );

  const [effort, refreshEffort, setEffort] = useEffort(client, snapshot.chain);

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
  // Approval cards render only in their own conversation; the rail badges
  // the rest so a waiting question is never lost behind another chat.
  const pendingApprovals = useMemo(
    () => pendingApprovalsBySession(snapshot.events, sessions),
    [snapshot.events, sessions],
  );
  const visible = useMemo(
    () => visibleEvents(snapshot.events, activeSession, snapshot.sessions),
    [snapshot.events, activeSession, snapshot.sessions],
  );

  // Sent prompts of the open conversation, for ArrowUp recall.
  const promptHistory = useMemo(() => sentPrompts(visible), [visible]);

  const [notice, setNotice] = useState<string | null>(null);
  const voice = useVoice(client, snapshot.chain, setNotice);
  /** Dictated text on its way into the composer draft. */
  const [dictated, setDictated] = useState<{ text: string; at: number } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [view, setView] = useState<"chat" | "settings">("chat");
  const [settingsPage, setSettingsPage] = useState<SettingsPage>("menu");
  const [sheetOpen, setSheetOpen] = useState(false);
  const [joinCode, setJoinCode] = useState("");
  const [logText, setLogText] = useState<string | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  /** An update the start-up check found; the banner can be dismissed, the badge stays. */
  const [updateVersion, setUpdateVersion] = useState<string | null>(null);
  const [updateBannerDismissed, setUpdateBannerDismissed] = useState(false);
  const updateChecked = useRef(false);
  /** Where the last export landed, shown until the next thing happens. */
  const [exportNote, setExportNote] = useState<string | null>(null);

  /** Export one conversation as markdown; the note under the search box says where it landed. */
  function exportSession(id: string): void {
    void client
      .request<{ ok?: boolean; path?: string; shared?: string | null; error?: string }>("export", { what: id })
      .then((answer) => {
        setExportNote(
          answer.ok === true && answer.path !== undefined
            ? `Exported to ${answer.path}${answer.shared !== null && answer.shared !== undefined ? ` and ${answer.shared}` : ""}`
            : `Export failed: ${answer.error ?? "the daemon did not answer"}`,
        );
      })
      .catch(() => setExportNote("Export failed: the daemon did not answer"));
  }
  /** Text the Android share sheet parked for us, with a fresh stamp per share. */
  const [shared, setShared] = useState<{ text: string; at: number } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  /** Wide screens: the rail is a column the user can keep open or fold away. */
  const [railExpanded, setRailExpanded] = useState(() => readRailExpanded(browserStorage()));
  /** Bumped for every new conversation so the composer takes the focus. */
  const [focusSignal, setFocusSignal] = useState(0);

  useShareInbox(client, setShared);

  // The shell may deliver the control credential after the bundle started.
  useEffect(() => watchControlToken((token) => client.setControlToken(token)), [client]);

  // A pairing link (?pair=CODE) redeems its one-time code for the
  // control credential, then reconnects with it. The code leaves the
  // address first, so a refresh never replays a spent code.
  const [paired, setPaired] = useState(false);
  // A pairing failure stays until dismissed: it is the one notice a
  // first-run user must be able to re-read while fixing the other device.
  const [pairError, setPairError] = useState<string | null>(null);
  const failPairing = (error: unknown): void => {
    const message = error instanceof Error ? error.message : "pairing failed";
    setPairError(`Pairing failed: ${message} ${pairingRecoveryHint(message)}`);
  };
  useEffect(() => {
    const code = pairingCodeFromLocation(window.location.search);
    if (code === null) return;
    stripPairingCode();
    void redeemPairingCode(code)
      .then((token) => {
        rememberControlToken(token);
        client.setControlToken(token);
        setPaired(true);
        setPairError(null);
        setNotice("Paired with this device.");
      })
      .catch(failPairing);
  }, [client]);

  async function pairWithCode(code: string): Promise<void> {
    try {
      const token = await redeemPairingCode(code);
      rememberControlToken(token);
      client.setControlToken(token);
      setPaired(true);
      setPairError(null);
      setNotice("Paired with this device.");
    } catch (error: unknown) {
      failPairing(error);
    }
  }

  const nowTick = useNowTick(turn);

  // The daemon's own output, served by the app shell on loopback. This is the
  // only way to see why it refused to start when the socket never opens.
  async function loadLog(): Promise<void> {
    setLogText(await loadDaemonLog());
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
  // Offline no longer locks the composer: a message typed while the daemon
  // is down queues in the client and flushes on reconnect. Only a running
  // turn locks it (steering is the mid-turn path).
  const disabled = turn !== null;

  const placeholder = turn
    ? `${turn.owner} is working…`
    : blocked
      ? "Message Roan — queued until the daemon is back"
      : "Message Roan";

  /** The sent message being edited; sending branches from just before it. */
  const [editing, setEditing] = useState<{ session: string; seq: number } | null>(null);

  function send(text: string, attachments: ComposerAttachments): void {
    const bare = attachments.images.length === 0 && attachments.texts.length === 0;
    if (editing !== null && bare) {
      const target = editing;
      setEditing(null);
      void client
        .editBranch(target.session, target.seq, text)
        .then((reply) => {
          if (reply.ok === true && typeof reply.session === "string") {
            client.selectSession(reply.session);
            setNotice(null);
          } else {
            setNotice(reply.error ?? "could not branch from that message");
          }
        })
        .catch(() => setNotice("could not branch from that message"));
      return;
    }
    try {
      client.sendMessage(text, activeSession, attachments);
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
    if (name === "compact") void openCompact();
    else if (name === "recap") setRecapOpen(true);
    else if (name === "new") newChat();
    else if (name === "model") setSheetOpen(true);
    else if (name === "plan") setPlanMode(!planMode);
    else if (name === "settings") setView("settings");
    else if (name === "sessions") {
      setView("chat");
      setMenuOpen(true);
    } else return false;
    return true;
  }

  function regenerate(seq: number, label?: "retry"): void {
    void client
      .regenerate(seq, label)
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

  // The two onboarding actions: create a chain here, or adopt one by code.
  // A refused frame is a notice on the same screen, never a crash.
  function createChain(): void {
    try {
      client.createChain();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "could not create a chain");
    }
  }

  function joinChain(): void {
    try {
      client.joinChain(joinCode);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "could not join");
    }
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
    setEditing(null);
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

  const sideAnswer = useMemo(() => sideAnswerFor(snapshot.events, side), [side, snapshot.events]);

  // The context meter: prompt size against the model's catalog window,
  // refreshed whenever the chain grows or the conversation/model changes.
  const [meter, setMeter] = useState<MeterReading | null>(null);
  const [compactPreview, setCompactPreview] = useState<CompactPreviewData | null>(null);
  const [compactBusy, setCompactBusy] = useState(false);
  const [recapOpen, setRecapOpen] = useState(false);
  const recap = useMemo(
    () => (recapOpen ? sessionRecap(snapshot.events, activeSession) : null),
    [recapOpen, snapshot.events, activeSession],
  );
  const eventCount = snapshot.events.length;
  useEffect(() => {
    if (activeSession === null || snapshot.status !== "open") return;
    let alive = true;
    void client
      .request<{ ok?: boolean; usedTokens?: number; windowTokens?: number | null; percent?: number | null; estimated?: boolean }>(
        "context_meter",
        { session: activeSession },
      )
      .then((answer) => {
        if (!alive || answer.ok !== true || typeof answer.usedTokens !== "number") return;
        setMeter({
          usedTokens: answer.usedTokens,
          windowTokens: answer.windowTokens ?? null,
          percent: answer.percent ?? null,
          estimated: answer.estimated === true,
        });
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [client, activeSession, eventCount, shownModel, snapshot.status]);

  /** /compact and the Compact button: preview first, apply on confirmation. */
  async function openCompact(): Promise<void> {
    if (activeSession === null) return;
    setCompactBusy(true);
    try {
      const answer = await client.request<{
        ok?: boolean;
        error?: string;
        previewId?: string;
        summary?: string;
        summarised?: number;
        kept?: number;
        tokensBefore?: number;
        tokensAfter?: number;
      }>("compact", { session: activeSession, action: "preview" });
      if (
        answer.ok !== true ||
        answer.previewId === undefined ||
        answer.summary === undefined ||
        answer.summarised === undefined ||
        answer.kept === undefined ||
        answer.tokensBefore === undefined ||
        answer.tokensAfter === undefined
      ) {
        setNotice(answer.error ?? "could not preview a compaction");
        return;
      }
      setCompactPreview({
        previewId: answer.previewId,
        summary: answer.summary,
        summarised: answer.summarised,
        kept: answer.kept,
        tokensBefore: answer.tokensBefore,
        tokensAfter: answer.tokensAfter,
      });
      setNotice(null);
    } catch {
      setNotice("could not preview a compaction");
    } finally {
      setCompactBusy(false);
    }
  }

  async function applyCompact(): Promise<void> {
    if (activeSession === null || compactPreview === null) return;
    setCompactBusy(true);
    try {
      const answer = await client.request<{ ok?: boolean; error?: string }>("compact", {
        session: activeSession,
        action: "apply",
        previewId: compactPreview.previewId,
      });
      if (answer.ok === true) {
        setCompactPreview(null);
        setNotice("compacted — the summary now rides in place of the older messages");
      } else {
        setNotice(answer.error ?? "could not apply the compaction");
      }
    } catch {
      setNotice("could not apply the compaction");
    } finally {
      setCompactBusy(false);
    }
  }

  useJobsNotice(snapshot.jobsFinished, setNotice);
  useNotifications(snapshot.notify, (session) => {
    client.selectSession(session);
    setView("chat");
  });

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

  useKeyboardInset();

  useDeepLink({
    onOpenSettings: (page) => openSettings(page),
    onSelectSession: (id) => {
      client.selectSession(id);
      setView("chat");
    },
    onChatDraft: (text, session) => {
      if (session !== undefined) client.selectSession(session);
      setShared({ text, at: Date.now() });
      setView("chat");
    },
    onJoinCode: setJoinCode,
    onNotice: setNotice,
    pullParkedLink: async () => {
      const answer = await client.request<{ link?: string }>("take_deep_link");
      return typeof answer.link === "string" ? answer.link : "";
    },
    subscribeForwarded: client.onDeepLink,
  });

  useShellTheme(snapshot.theme, snapshot.fontSize, snapshot.accent);

  const paletteActions = useMemo<readonly CommandAction[]>(() => shellPaletteActions(), []);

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
    if (id.startsWith("page:")) {
      // Deep items carry a slug after the page: page:notifications:quiet-hours.
      openSettings(id.slice("page:".length).split(":")[0] as SettingsPage);
    }
  }

  const overlayOpen = sheetOpen || shortcutsOpen || todoOpen;
  const stepSession = (delta: number): void => {
    if (sessions.length === 0) return;
    const index = sessions.findIndex((entry) => entry.id === activeSession);
    const next = sessions[(index + delta + sessions.length) % sessions.length];
    if (next === undefined) return;
    setEditing(null);
    client.selectSession(next.id);
    setView("chat");
  };
  useGlobalKeys({
    onNewChat: newChat,
    onOpenSettings: () => openSettings("menu"),
    onShortcuts: () => setShortcutsOpen(true),
    onFocusComposer: () => {
      if (overlayOpen) return;
      setView("chat");
      setMenuOpen(false);
      setFocusSignal((signal) => signal + 1);
    },
    onStopTurn: () => {
      if (turn !== null) void client.cancelTurn();
    },
    onRegenerate: () => {
      if (overlayOpen || turn !== null) return;
      const last = [...visible].reverse().find((event) => event.type === "assistant");
      if (last === undefined) {
        setNotice("Nothing to regenerate yet.");
        return;
      }
      regenerate(last.seq);
    },
    onNextSession: () => {
      if (!overlayOpen) stepSession(1);
    },
    onPrevSession: () => {
      if (!overlayOpen) stepSession(-1);
    },
    onModelPicker: () => setSheetOpen((open) => !open),
    onToggleSidebar: () => {
      if (overlayOpen) return;
      // Narrow screens have a drawer, wide ones a column; the key folds
      // whichever this screen has.
      if (typeof window.matchMedia === "function" && window.matchMedia("(max-width: 1023px)").matches) {
        setMenuOpen((open) => !open);
      } else {
        toggleRail();
      }
    },
    onFindInChat: () => {
      if (overlayOpen) return;
      setView("chat");
      if (!railExpanded) toggleRail();
      if (typeof window.matchMedia === "function" && window.matchMedia("(max-width: 1023px)").matches) {
        setMenuOpen(true);
      }
      // The drawer may need a frame to exist before it can take focus.
      requestAnimationFrame(() => searchRef.current?.focus());
    },
  }, snapshot.keybindings);

  const onboarded = snapshot.chain !== null && snapshot.chain !== "";

  // First-run setup, derived from synced state: the guide is a view of
  // what is already true (model chosen, second device present, first
  // answer landed), so it agrees on every device without a wizard.
  const setupFacts: SetupFacts = {
    modelConfigured: snapshot.modelConfigured,
    setupGuideDismissed: snapshot.setupGuideDismissed,
    nodeCount: snapshot.nodes.length,
    peerCount: snapshot.peers.length,
    firstTurnDone: snapshot.events.some((event) => event.type === "assistant"),
    syncing: snapshot.sync !== undefined && !snapshot.sync.upToDate,
  };

  // One quiet update check when the app starts and the daemon answers:
  // an available update earns a banner and a Settings badge, anything
  // else (current, unreachable, still onboarding) stays silent. The
  // manual check in Settings → About remains the place to ask again.
  useEffect(() => {
    if (updateChecked.current || !onboarded || snapshot.status !== "open") return;
    updateChecked.current = true;
    void client
      .request<DaemonUpdateReply>("update_check")
      .then((reply) => {
        const check = parseDaemonUpdateCheck(reply);
        if (check.status === "available" && check.update.version.length > 0) {
          setUpdateVersion(check.update.version);
        }
      })
      .catch(() => undefined);
  }, [client, onboarded, snapshot.status]);

  if (!onboarded) {
    return (
      <OnboardingScreen
        snapshot={snapshot}
        notice={pairError ?? notice}
        joinCode={joinCode}
        onJoinCodeChange={setJoinCode}
        onCreate={createChain}
        onJoin={joinChain}
        onRetry={retryConnection}
        paletteActions={paletteActions}
        onRunPalette={runPalette}
        shortcutsOpen={shortcutsOpen}
        onCloseShortcuts={() => setShortcutsOpen(false)}
        logText={logText}
        onLoadLog={() => void loadLog()}
      />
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
      <TitleBar
        pageTitle={pageTitle}
        inSettingsSubpage={inSettingsSubpage}
        menuOpen={menuOpen}
        railExpanded={railExpanded}
        effort={effort}
        provider={snapshot.provider}
        shownModel={shownModel}
        onBack={() => setSettingsPage("menu")}
        onToggleMenu={() => setMenuOpen((open) => !open)}
        onToggleRail={toggleRail}
        onOpenSheet={() => setSheetOpen(true)}
        permissionMode={snapshot.permissionMode}
        onOpenPermissions={() => {
          setView("settings");
          setSettingsPage("permissions");
        }}
      />

      <ConnectionBanner
          status={snapshot.status}
          reason={snapshot.error}
          issue={snapshot.connectionIssue}
          onRetry={retryConnection}
          {...(CONTROL_TOKEN === null && !paired ? { onPairCode: pairWithCode } : {})}
        />
      {updateVersion !== null && !updateBannerDismissed ? (
        <div className="updatebanner" role="status">
          <span className="updatebanner__text">
            Update available: Roan {updateVersion}
          </span>
          <button
            type="button"
            className="updatebanner__open"
            onClick={() => openSettings("about")}
          >
            Open About
          </button>
          <button
            type="button"
            className="updatebanner__dismiss"
            aria-label="Dismiss update banner"
            onClick={() => setUpdateBannerDismissed(true)}
          >
            ×
          </button>
        </div>
      ) : null}
      <CommandPalette actions={paletteActions} onRun={runPalette} chord={resolveKeybindings(snapshot.keybindings).palette} />
      <Shortcuts open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} keybindings={snapshot.keybindings} />

      <main
        className={view === "chat" ? "conversation" : "conversation conversation--panel"}
        aria-label={view === "chat" ? "Conversation" : pageTitle}
      >
        {view === "chat" && setupGuideVisible(setupFacts) ? (
          <SetupGuide
            facts={setupFacts}
            onSetupModel={() => openSettings("providers")}
            onInviteDevice={() => openSettings("devices")}
            onDismiss={() => {
              void client
                .request<{ ok?: boolean; error?: string }>("setup_guide", { dismissed: true })
                .then((answer) => {
                  if (answer.ok !== true) setNotice(answer.error ?? "could not dismiss the setup guide");
                })
                .catch(() => setNotice("could not dismiss the setup guide"));
            }}
          />
        ) : null}
        {view === "chat" ? (
          <Conversation
            emptyHint={
              snapshot.modelConfigured === false
                ? "No model is chosen yet, so Roan has nothing to answer with. Pick one in Settings \u2192 Models & keys and paste its key \u2014 it syncs to every device you add, no server or account needed."
                : snapshot.sync !== undefined && !snapshot.sync.upToDate
                  ? "Catching up with the chain this device joined \u2014 the history appears here as it arrives."
                  : null
            }
            events={visible}
            pending={snapshot.pending}
            node={snapshot.node}
            stream={snapshot.stream}
            activeSession={activeSession}
            jumpTarget={jump !== null && jump.session === activeSession ? jump : null}
            onRegenerate={regenerate}
            onRetry={(seq) => regenerate(seq, "retry")}
            onCheckpoint={() => {
              const title = sessions.find((entry) => entry.id === activeSession)?.title ?? "chat";
              client.checkpoint(title);
            }}
            onApprove={(req, allow) => {
              void client
                .request("tool_approve", { approval: req, allow })
                .catch(() => {
                  /* the banner keeps its buttons; the next refresh tells the truth */
                });
            }}
            onReadAloud={voice.canReadAloud ? voice.toggleReadAloud : undefined}
            speakingText={voice.speaking}
            onEditMessage={(text, seq) => {
              if (activeSession === null) return;
              setEditing({ session: activeSession, seq });
              setShared({ text, at: Date.now() });
            }}
          />
        ) : (
          <SettingsView
            page={settingsPage}
            onPage={setSettingsPage}
            client={client}
            snapshot={snapshot}
            activeSession={activeSession}
            sessions={sessions}
            onOpenChat={() => setView("chat")}
            onOpenModelSheet={() => setSheetOpen(true)}
            logText={logText}
            onLoadLog={() => void loadLog()}
            onVoiceSaved={voice.refresh}
          />
        )}
      </main>

      <Rail
        menuOpen={menuOpen}
        disabled={disabled || blocked}
        activeSession={activeSession}
        sessions={sessions}
        archivedSessions={snapshot.archivedSessions}
        events={snapshot.events}
        pendingApprovals={pendingApprovals}
        tasks={tasks}
        exportNote={exportNote}
        settingsActive={view === "settings"}
        updateAvailable={updateVersion !== null}
        searchRef={searchRef}
        onCloseMenu={() => setMenuOpen(false)}
        onNewChat={newChat}
        onTemporaryChat={() => {
          client.newSession(undefined, true);
          setView("chat");
        }}
        onOpenTasks={() => setTodoOpen(true)}
        onOpenSettings={() => openSettings()}
        onSelect={(id, targetSeq) => {
          setEditing(null);
          client.selectSession(id);
          setJump(
            targetSeq === undefined ? null : { session: id, seq: targetSeq, at: Date.now() },
          );
          setView("chat");
          setMenuOpen(false);
        }}
        onRename={(id, title) => client.renameSession(id, title)}
        onExport={exportSession}
        onArchive={(id) => void client.archiveSession(id)}
        onPin={(id, pinned) => void client.pinSession(id, pinned)}
        onUnarchive={(id) => void client.archiveSession(id, false)}
        onDelete={(id) => void client.deleteSession(id)}
      />

      <footer className={view === "chat" ? "dock" : "dock dock--hidden"}>
        {pairError !== null ? (
          <div className="appnotice appnotice--error" role="alert">
            <span>{pairError}</span>
            <button type="button" aria-label="Dismiss" onClick={() => setPairError(null)}>
              ×
            </button>
          </div>
        ) : notice !== null ? (
          <div className="appnotice" role="status">
            <span>{notice}</span>
            <button type="button" aria-label="Dismiss" onClick={() => setNotice(null)}>
              ×
            </button>
          </div>
        ) : snapshot.error !== null && snapshot.status === "open" ? (
          <div className="appnotice appnotice--error" role="alert">
            <span>{snapshot.error}</span>
          </div>
        ) : null}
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
          onAnswer={async (id, approve, options) => {
            const answer = await client.request<{
              ok?: boolean;
              error?: string;
              conflict?: { name: string; description: string; body: string } | null;
            }>(approve ? "skill_approve" : "skill_reject", { id, ...options });
            // A conflict is answered on the card itself, with the diff.
            if (answer.ok !== true && (answer.conflict === undefined || answer.conflict === null)) {
              setNotice(answer.error ?? "could not answer the skill proposal");
            }
            return answer;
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
        <ControllingBar client={client} session={activeSession} />
        <QueueBar
          queued={snapshot.queued !== null && snapshot.queued.session === activeSession ? snapshot.queued.items : []}
          onRemove={(index) => void client.removeQueued(index)}
        />
        {editing !== null ? (
          <div className="dock__state" role="status">
            Editing a sent message — sending branches the conversation from there.
            <button type="button" className="dock__stop" onClick={() => setEditing(null)}>
              Cancel edit
            </button>
          </div>
        ) : null}
        {compactPreview !== null ? (
          <CompactCard
            preview={compactPreview}
            busy={compactBusy}
            onApply={() => void applyCompact()}
            onCancel={() => setCompactPreview(null)}
          />
        ) : null}
        {recap !== null ? <RecapCard recap={recap} onClose={() => setRecapOpen(false)} /> : null}
        <ContextMeter
          meter={meter}
          onCompact={() => void openCompact()}
          compactDisabled={compactBusy || turn !== null || activeSession === null}
          onRecap={() => setRecapOpen(true)}
        />
        <Composer
          disabled={disabled}
          offline={blocked}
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
          appendText={dictated}
          recording={voice.recording}
          onRecord={
            voice.canDictate
              ? () => voice.toggleRecord((text) => setDictated({ text, at: Date.now() }))
              : undefined
          }
          micHint={
            voice.settings.dictation
              ? "Dictation needs device recognition or a speech server — see Settings → Voice."
              : "Dictation is turned off in Settings → Voice."
          }
          commands={commands}
          onCommand={runCommand}
          sessionKey={activeSession}
          history={promptHistory}
          effort={effort}
          onEffortChange={setEffort}
        />
      </footer>

      {todoOpen ? (
        <TodoSheet
          tasks={tasks}
          onToggle={(id, done) => void client.todoSet(activeSession, done ? "done" : "reopen", id)}
          onStart={(id) => void client.todoSet(activeSession, "doing", id)}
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
