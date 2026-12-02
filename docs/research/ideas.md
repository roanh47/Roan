# Ideas only Roan can build

This list is not about what Hermes has. It is about what *this* architecture
makes possible and nobody else has: a daemon of its own per device, a chain that
records everything by nature, and devices that can use each other's permissions
and files. Every feature says why it can only exist here.

## The three I would build first

### 1. Proof-clickable answers
Every claim in an answer hangs on the event that produced it: the tool-call, the
output, the file hash. Click the sentence "your server is listening on 6769" and
you see the `ss` output, the moment, and which device ran it.
**Why only here:** chat apps have no chain; their answer is prose. Roan has an
immutable record per claim. This makes hallucination *visible* instead of
unavoidable.
**Scope:** a `citation` field on assistant parts, a clickable chip in the
transcript, and a jump to the event. No new machinery.

### 2. Device-aware routing
The agent chooses the device that actually can do the work: "open that file" goes
to the laptop that has it, "start the daemon" to the server, "take a photo" to the
phone. The transcript says which node did it, and why.
**Why only here:** Hermes runs on one machine; the tools only see there.
Roan has a daemon per device with its own permissions, files and hardware.
**Scope:** a router above `run_on_node` that looks per tool at path ownership,
`access.fullDisk`, and hardware (camera, microphone), with an honest refusal if
no single node can.

### 3. Rewinding the machine, not just the conversation
A checkpoint is now a conversation point. Make it a *system point*: the chain, the
workspace and the tool results at that moment. "Set my computer back to 14:02"
is then a real dry-run with a diff you see first.
**Why only here:** git stores code, not agent actions; chat apps store only
text. Roan has the order of everything.
**Scope:** checkpoint marks seq + workspace hash; rewind first shows a diff
of files and events, and only applies after approval.

## The rest, in order of how much I would like to see them

### 4. Ask your own past
"When did I last restart that service, and what did the log say?" — a question
about your own chain, answered with events and timestamps as the source. No
embeddings trick: the chain is already structured, so this is a query with a
language model in front of it.
**Why only here:** nobody else has your actions as a database.

### 5. Handing a turn over between devices
Start a task on the phone, walk to your PC, and take it over there — the same
turn, the same context, the same permissions, without repeating anything.
Ownership of the running turn shifts in the chain.
**Why only here:** the turn is an event, not a websocket connection.

### 6. Lending a key without giving it
A task running on the server needs your provider key? Let the server make the
*call* through the phone, which has the key. The key does not travel; only the
answer comes back.
**Why only here:** the daemon on the other device is a real executor with
its own secrets. This is a secrets broker without a vault.

### 7. Budget per task, hard
"This task may cost €0.50 and take 10 minutes." The agent stops on its own, even
if the task runs across three devices, and shows where the budget went.
**Why only here:** costs are now measured per turn; the chain can add them up per
task, across nodes.

### 8. Playing a session back as a timeline
Like a debugger through a conversation: step by step, with the tool, the output,
the diff and the duration per step. Handy for seeing why something went wrong,
and for keeping a successful run as a recipe.
**Why only here:** the chain is already a log with order and hashes.

### 9. Rules with an audit trail
A policy is now a setting. Make it an *event*: who allowed what, when, and which
tool used that mandate. Every device can look back and revoke.
**Why only here:** permission is now local; in a chain it is shareable and
traceable.

### 10. The night shift
A scheduled round that summarizes your day at night, proposes outdated memories
for deletion, pulls open promises out of conversations, and has one briefing
ready in the morning — run on the node that is awake then.
**Why only here:** cron exists everywhere, but an agent that maintains its own
memory on the machine that is switched on is new.

### 11. Phone as a sense organ
The camera, microphone and location of your phone as tools for the agent that
works on your server: "look at what is on this form" or "record what is being
said" — the device does the measurement, the agent does the thinking.
**Why only here:** the daemon already runs on the phone with permission per
action.

### 12. Work together in the same turn
Two devices watch the same turn live: you type on the PC, you see it on the
phone, and the other can steer without starting a second conversation.
**Why only here:** the turn is shared state, not a private stream.

## What I think of it

1, 2 and 3 are not "extra features" but the reason to use Roan instead of a chat
app: **you can see where an answer comes from, let the right device do the work,
and go back.** The rest is gold, but follows.
