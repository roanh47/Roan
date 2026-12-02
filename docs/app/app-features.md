> **Superseded (2026-12-02):** this matrix is history. The single status
> list is [docs/manager/truth.md](../manager/truth.md), checked against the tree.

# App features: Hermes alongside Roan

Only what you see and do in the app itself. Release work (MSIX, certificates,
update feeds, ABI splitting) does not belong here — that lives in `TODO.md`.

Legend: **yes** = works and can be operated · **partly** = the engine exists, the
screen or the controls do not · **no** = missing.

## Conversation

| Feature | Hermes | Roan |
|---|---|---|
| Streaming answer, markdown, code blocks with copy button | yes | yes |
| Copy, regenerate, edit message → branch | yes | partly (regenerate + rewind; editing not) |
| Attachments: photos, files, drag-and-drop, paste | yes | yes (photos + workspace; > 8 MB not) |
| Message queued during a turn | yes | partly (queue exists, not in the app) |
| Send during a running turn (steer) | yes | yes |
| Stop, resume, recover an interrupted turn | yes | yes |
| Thinking status ("Thinking…", phase, timer) | yes | yes |
| **Expand reasoning (Thought block)** | yes | **no** |
| **Thinking level per conversation (low/normal/high)** | yes | **partly** (mapping works, no button) |
| **Plan mode with approval** | yes | yes |
| Context meter / compaction | yes | partly (compaction works, no meter) |

## Approval and safety

| Feature | Hermes | Roan |
|---|---|---|
| Approval card with Approve/Deny per tool call | yes | yes |
| Learned permission per tool (persists) | yes | yes |
| **Mode per conversation: ask / auto-allow reads / plan only** | yes | **no** |
| **Policy truly before the tool call** | yes | **no** (`run_shell` goes around it) |
| Sandbox/container for shell work | yes (docker, ssh, modal, daytona) | no |
| Full disk access as a setting | yes (trusted dirs) | yes (`access.fullDisk`) |
| Elevated/sudo via a narrow allowlist | yes | yes (command) |

## Conversations and history

| Feature | Hermes | Roan |
|---|---|---|
| List, search, rename | yes | yes |
| **Archive and delete as a button** | yes | **partly** (chain + tombstones, no button) |
| **Semantic search across old conversations** | yes | **no** (substring) |
| Checkpoints and rewind | yes | yes |
| Export (md/html/json) and share | yes | partly (file yes, link no) |
| Temporary chat that saves nothing | yes | no |
| Resume on another device | — (unique to Roan) | yes |

## Models and costs

| Feature | Hermes | Roan |
|---|---|---|
| Manage provider accounts and API keys in the app | yes | yes |
| Live model list from models.dev | yes | yes |
| **Model per conversation** | yes | **no** (per device) |
| **Fallback model when the first fails** | yes | **no** |
| **Costs and tokens per turn and per session/month** | yes | partly (per turn) |
| Roles: expensive model for the planner, cheap for side tasks | yes | yes |

## Tools in the app

| Feature | Hermes | Roan |
|---|---|---|
| Tools panel with on/off per tool | yes | yes |
| Add MCP servers, test them, see tools | yes | partly (config + runtime; no discovery) |
| Skills: browse, install, create your own | yes | partly (index + proposal; no hub) |
| **Slash commands in the composer** | yes | **partly** (parser + menu, not mounted) |
| **Command palette / keyboard shortcuts** | yes | **no** |
| Hooks (commands on events) | yes | partly (turn_start/end) |
| **Policy file per project** | yes | no |

## Memory and knowledge

| Feature | Hermes | Roan |
|---|---|---|
| Memory panel: view, edit, clear | yes | partly (memory-events + MEMORY.md) |
| Automatically distill facts after a conversation | yes | yes |
| **Curator: clean up and propose outdated facts** | yes | **no** |
| Projects with their own instructions | yes | yes (AGENTS.md travels along) |
| Writing-style skill as a file | yes | no |

## Automation

| Feature | Hermes | Roan |
|---|---|---|
| Cron/background tasks with schedule and panel | yes | partly (scheduler; panel not mounted) |
| Background processes with live output | yes | partly (process registry; no panel) |
| **Push notifications when a task is done** | yes | **no** |
| Goals and standing orders | yes | yes |
| Webhooks in/out | yes | partly (module; no listener) |

## Media and speech

| Feature | Hermes | Roan |
|---|---|---|
| Image generation with the result as an attachment | yes | partly (providers; no tool) |
| Analyze photos (vision) | yes | yes |
| Browse a page (click, read, screenshot) | yes | yes (CDP) |
| Mouse/keyboard on the desktop | yes | partly (grants; no approval screen) |
| Read aloud (TTS) | yes | no (module) |
| Dictate (STT in the composer) | yes | no (module) |
| Voice conversation (listen ↔ answer) | yes | no (loop without mic/speaker) |

## Collaboration and extension

| Feature | Hermes | Roan |
|---|---|---|
| Subagents with their own context and a summary back | yes | yes |
| **Live transcript of a subagent** | yes | **no** |
| Kanban board for tasks | yes | no |
| **Multiple profiles (isolated environments)** | yes | **no** |
| Themes/skins | yes | partly |
| Insights/usage dashboard | yes | no |

## The pages Hermes' dashboard has (and Roan does not)

This is the real measure: the Hermes dashboard is organized as pages you need as
the operator of an agent. Links in the sidebar, in this order:

| Page | What you do there | Roan |
|---|---|---|
| Chat | the conversation itself | yes |
| Sessions | search, resume, archive, see the source per session | partly (no archive, no semantic search) |
| Files | view and open the agent's files | yes (file explorer) |
| **Analytics** | tokens, costs, usage per model and per day | **no** (only per turn) |
| Models | providers, keys, models, thinking levels per model | partly (keys + list; no levels) |
| **Logs** | read and filter the daemon/agent log | **only a /log endpoint**, no page |
| **Cron** | schedule tasks, see when they ran, results | **no** (scheduler works, no page) |
| **Skills** | browse, install, create your own, on/off | **no** (index + proposal) |
| **Plugins** | see, install, enable/disable plugins | **no** (loader, no page) |
| **MCP** | add servers, test them, see their tools | **no** (config + runtime, no management) |
| Webhooks | incoming/outgoing hooks with signing | no (module) |
| Pairing | pair and revoke devices | partly (join/invite) |
| **Profiles** | multiple isolated environments side by side | **no** |
| Config | everything the agent may and does | partly (individual screens) |
| Keys | keys per provider | yes |
| System | version, disk, health, restart | partly (About + storage) |

What follows from that: Roan has the *chat* finished, and lacks the **eight
pages with which you manage the agent**: Analytics, Logs, Cron, Skills, Plugins,
MCP, Webhooks, Profiles. That is exactly the difference between "an app that
talks" and "an agent you are in charge of".

## What is really missing, in order of impact

1. **Expand reasoning** and **thinking level as a button** — the thinking is invisible.
2. **Approval modes per conversation** and **policy truly before the tool call** — safety is now a screen, not a boundary.
3. **Model per conversation** and **fallback model** — now one model per device.
4. **Costs per session/month** — you only see per turn.
5. **Archive/delete as a button**, **semantic search**, **temporary chats**.
6. **Slash commands and command palette** — the parser exists, the screen does not.
7. **Memory panel** and **curator**.
8. **Cron and process panels**, **push notifications**.
9. **TTS/dictation/voice conversation** — the engines are there, the audio is not.
10. **Subagent transcript**, **kanban**, **profiles**, **skills hub**.
