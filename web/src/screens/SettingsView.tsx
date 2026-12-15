import { useState, type ReactElement } from "react";
import { foldGoals } from "../../../src/chain/goals.js";
import type { ChainClient, ChainSnapshot, SessionSummary } from "../chain.js";
import { AppearancePage } from "./AppearancePage.js";
import { AboutPage } from "./AboutPage.js";
import { CheckpointsPanel } from "../panels/CheckpointsPanel.js";
import { CommandsPanel } from "../panels/CommandsPanel.js";
import { ComputerUsePanel } from "../panels/ComputerUsePanel.js";
import { ConnectionsPanel } from "../panels/ConnectionsPanel.js";
import { GeneratePanel } from "../panels/GeneratePanel.js";
import { WebhookPanel } from "../panels/WebhookPanel.js";
import { GitPage } from "./GitPage.js";
import { HooksPanel } from "../panels/HooksPanel.js";
import { KeybindingsPanel } from "../panels/KeybindingsPanel.js";
import { PluginsPanel } from "../panels/PluginsPanel.js";
import { GoalsPanel } from "../panels/GoalsPanel.js";
import { ImportPage } from "./ImportPage.js";
import { JobsPanel } from "../panels/JobsPanel.js";
import { LogsPanel } from "../panels/LogsPanel.js";
import { AuditPanel } from "../panels/AuditPanel.js";
import { VoicePanel } from "../panels/VoicePanel.js";
import { NotificationsPanel } from "../panels/NotificationsPanel.js";
import { MemoryPanel } from "../panels/MemoryPanel.js";
import { MinisPanel } from "../panels/MinisPanel.js";
import { ModelRolesPanel } from "../panels/ModelRolesPanel.js";
import { ProvidersPanel } from "../panels/ProvidersPanel.js";
import { SchedulesPanel } from "../panels/SchedulesPanel.js";
import { SkillsPanel } from "../panels/SkillsPanel.js";
import { StorageWindowPage } from "./StorageWindowPage.js";
import { ToolsPanel } from "../panels/ToolsPanel.js";
import { UsagePanel } from "../panels/UsagePanel.js";
import { WebAccessCard } from "../panels/WebAccessCard.js";
import { PlatformCard } from "../panels/PlatformCard.js";
import { PairingCard } from "../panels/PairingCard.js";
import { WebhookCard } from "../panels/WebhookCard.js";
import { RestoreCard } from "../panels/RestoreCard.js";
import { BackupCard } from "../panels/BackupCard.js";
import { PermissionModeCard } from "../panels/PermissionModeCard.js";
import { WorkspacePanel } from "../panels/WorkspacePanel.js";
import { CapabilitiesPanel } from "../panels/CapabilitiesPanel.js";
import { DoctorCard } from "../components/DoctorCard.js";
import { DevicesPage } from "./DevicesPage.js";
import { TailnetCard } from "../panels/TailnetCard.js";
import { searchSettings, type SettingsPage } from "../settings.js";
import { daemonHttpUrl } from "../host.js";

export interface SettingsViewProps {
  page: SettingsPage;
  onPage: (page: SettingsPage) => void;
  client: ChainClient;
  snapshot: ChainSnapshot;
  activeSession: string | null;
  sessions: readonly SessionSummary[];
  onOpenChat: () => void;
  onOpenModelSheet: () => void;
  logText: string | null;
  onLoadLog: () => void;
  /** Voice settings changed: the app shell reloads its switches. */
  onVoiceSaved?: () => void;
}

/** Settings as a menu: one page at a time, chat stays the app. */
export function SettingsView({
  page,
  onPage,
  client,
  snapshot,
  activeSession,
  sessions,
  onOpenChat,
  onOpenModelSheet,
  logText,
  onLoadLog,
  onVoiceSaved,
}: SettingsViewProps): ReactElement {
  const [query, setQuery] = useState("");
  const found = searchSettings(query);
  const searching = query.trim().length > 0;
  return (
    <>
    {page === "menu" ? (
        <nav className="panel settings" aria-label="Settings">
          <input
            className="settings__search"
            type="search"
            aria-label="Search settings"
            placeholder="Search settings"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            spellCheck={false}
            autoComplete="off"
          />
          {found.deep.length > 0 ? (
            <>
              <h3 className="panel__subtitle">In settings</h3>
              {found.deep.map((item) => (
                <button
                  key={`${item.page}:${item.label}`}
                  type="button"
                  className="settings__row"
                  onClick={() => onPage(item.page)}
                >
                  <span className="settings__cell">
                    <span className="settings__label">{item.label}</span>
                    <span className="settings__hint">{item.hint}</span>
                  </span>
                  <span className="settings__chevron" aria-hidden="true">
                    ›
                  </span>
                </button>
              ))}
              <h3 className="panel__subtitle">Pages</h3>
            </>
          ) : null}
          {found.rows.map(([id, label, hint]) => (
            <button key={id} type="button" className="settings__row" onClick={() => onPage(id)}>
              <span className="settings__cell">
                <span className="settings__label">{label}</span>
                <span className="settings__hint">{hint}</span>
              </span>
              <span className="settings__chevron" aria-hidden="true">
                ›
              </span>
            </button>
          ))}
          {searching ? (
            <p className="sr-only" role="status">
              {found.rows.length + found.deep.length === 0
                ? `No settings match ${query.trim()}`
                : `${String(found.rows.length + found.deep.length)} settings match ${query.trim()}`}
            </p>
          ) : null}
          {searching && found.rows.length === 0 && found.deep.length === 0 ? (
            <p className="panel__sub">
              No settings match “{query.trim()}”.
            </p>
          ) : null}
        </nav>
      ) : page === "providers" ? (
        <ProvidersPanel
          client={client}
          current={snapshot.model ?? "no model"}
          onProviderAdded={() => {
            onOpenChat();
            onOpenModelSheet();
          }}
        />
      ) : page === "models" ? (
        <ModelRolesPanel client={client} />
      ) : page === "skills" ? (
        <SkillsPanel client={client} />
      ) : page === "memory" ? (
        <MemoryPanel client={client} />
      ) : page === "usage" ? (
        <UsagePanel events={snapshot.events} session={activeSession} />
      ) : page === "logs" ? (
        <LogsPanel url={daemonHttpUrl("/log")} />
      ) : page === "audit" ? (
        <AuditPanel client={client} />
      ) : page === "voice" ? (
        <VoicePanel client={client} onSaved={onVoiceSaved} />
      ) : page === "connections" ? (
        <ConnectionsPanel client={client} />
      ) : page === "integrations" ? (
        <>
          <WebhookPanel client={client} />
          <GeneratePanel client={client} />
        </>
      ) : page === "computer" ? (
        <ComputerUsePanel
          client={client}
          session={activeSession}
          sessionTitle={sessions.find((entry) => entry.id === activeSession)?.title ?? "This chat"}
        />
      ) : page === "minis" ? (
        <MinisPanel client={client} />
      ) : page === "jobs" ? (
        <JobsPanel client={client} />
      ) : page === "commands" ? (
        <CommandsPanel client={client} events={snapshot.events} />
      ) : page === "agent" ? (
        <CapabilitiesPanel client={client} />
      ) : page === "tools" ? (
        <ToolsPanel client={client} />
      ) : page === "keyboard" ? (
        <KeybindingsPanel client={client} />
      ) : page === "hooks" ? (
        <HooksPanel client={client} />
      ) : page === "plugins" ? (
        <PluginsPanel client={client} />
      ) : page === "workspace" ? (
        <WorkspacePanel client={client} />
      ) : page === "schedules" ? (
        <>
          <SchedulesPanel client={client} />
          <GoalsPanel
            goals={foldGoals(snapshot.events)}
            onClose={(id) => void client.request("goal_update", { id, status: "done" })}
            onCreate={(text) => void client.request("goal", { text })}
          />
        </>
      ) : page === "checkpoints" ? (
        <CheckpointsPanel
          client={client}
          onRewind={(seq) => {
            client.rewind(seq);
            onOpenChat();
          }}
        />
      ) : page === "notifications" ? (
        <NotificationsPanel client={client} />
      ) : page === "appearance" ? (
        <AppearancePage client={client} current={snapshot.theme} fontSize={snapshot.fontSize} accent={snapshot.accent} />
      ) : page === "doctor" ? (
        <DoctorCard client={client} />
      ) : page === "import" ? (
        <ImportPage client={client} />
      ) : page === "git" ? (
        <GitPage client={client} />
      ) : page === "devices" ? (
        <>
          <DevicesPage snapshot={snapshot} client={client} />
          <BackupCard client={client} />
          <RestoreCard client={client} />
          <PairingCard client={client} />
          <PlatformCard client={client} />
          <WebAccessCard client={client} />
        </>
      ) : page === "tailnet" ? (
        <TailnetCard client={client} />
      ) : page === "permissions" ? (
        <PermissionModeCard client={client} current={snapshot.permissionMode} />
      ) : page === "webhooks" ? (
        <WebhookCard client={client} />
      ) : page === "storage" ? (
        <StorageWindowPage client={client} />
      ) : (
        <AboutPage snapshot={snapshot} client={client} logText={logText} onLoadLog={onLoadLog} />
      )}
    </>
  );
}
