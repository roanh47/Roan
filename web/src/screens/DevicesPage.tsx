import { useState } from "react";
import type { ReactElement } from "react";
import type { ChainSnapshot, ChainClient } from "../chain.js";
import { InviteBlock } from "../components/InviteBlock.js";
import { noPeersHint } from "../onboarding.js";

/** The chain's members and the invite, out of the chat drawer. */
export function DevicesPage({
  snapshot,
  client,
}: {
  snapshot: ChainSnapshot;
  client: ChainClient;
}): ReactElement {
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const ask = async (kind: string, data: Record<string, unknown> = {}): Promise<void> => {
    try {
      const answer = await client.request<{ ok?: boolean; error?: string }>(kind, data);
      setNote(answer.ok === true ? null : (answer.error ?? "the daemon refused"));
    } catch (error: unknown) {
      setNote(error instanceof Error ? error.message : "the daemon did not answer");
    }
  };
  const pendingInvite = [...snapshot.invites].reverse().find((invite) => invite.status === "pending");
  const [renamingNode, setRenamingNode] = useState<{ id: string; draft: string } | null>(null);
  return (
    <section className="panel">
      <header className="panel__head">
        <h2 className="panel__title">Sync</h2>
      </header>
      <p className="panel__sub">Every device runs its own Roan; the chain keeps them equal.</p>
      {snapshot.selfRevoked ? (
        <p className="panel__hint" role="alert">
          This device was revoked from the chain by another member. It no longer syncs and cannot
          rejoin as itself; leave the chain and join again with a fresh invite to come back as a
          new device.
        </p>
      ) : null}
      {note !== null ? <p className="panel__hint" role="status">{note}</p> : null}
      {noPeersHint(snapshot.nodes.length, snapshot.peers.length) !== null ? (
        <p className="panel__hint" role="status">
          {noPeersHint(snapshot.nodes.length, snapshot.peers.length)}
        </p>
      ) : null}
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
                  <span className="sync__name">
                    {entry.name}
                    <span className="sr-only"> ({live ? "live" : "not live"})</span>
                  </span>
                  {here ? <span className="sync__here">this device</span> : null}
                  <span className="sync__addr">{entry.host.length > 0 ? `${entry.host}:${String(entry.port)}` : "address unknown"}</span>
                  <span className="sync__addr">
                    {here
                      ? "here now"
                      : entry.lastSeen === undefined || entry.lastSeen === null
                        ? "last seen unknown"
                        : `last seen ${new Date(entry.lastSeen).toLocaleString()}`}
                  </span>
                  <button
                    type="button"
                    className="rail__edit"
                    aria-label={`Rename ${entry.name}`}
                    title="Rename"
                    onClick={() => setRenamingNode({ id: entry.node, draft: entry.name })}
                  >
                    ✎
                  </button>
                  {!here && confirmRevoke !== entry.node ? (
                    <button
                      type="button"
                      className="rail__edit"
                      aria-label={`Revoke ${entry.name}`}
                      title="Revoke this device: it stops syncing and cannot rejoin as itself"
                      onClick={() => setConfirmRevoke(entry.node)}
                    >
                      Revoke
                    </button>
                  ) : null}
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
      {confirmRevoke !== null ? (
        <div className="panel__leave">
          <p className="panel__leave-text">
            Revoke {snapshot.nodes.find((entry) => entry.node === confirmRevoke)?.name ?? confirmRevoke}?
            It stops syncing at once, its old credentials stop working, and it cannot rejoin as
            itself — only as a new device through a fresh invite. What it already holds stays on
            that machine; revocation cannot unshare history.
          </p>
          <div className="panel__leave-row">
            <button type="button" className="panel__leave-cancel" onClick={() => setConfirmRevoke(null)}>
              Keep it
            </button>
            <button
              type="button"
              className="panel__leave-go"
              onClick={() => {
                const node = confirmRevoke;
                setConfirmRevoke(null);
                void ask("node_revoke", { node });
              }}
            >
              Revoke device
            </button>
          </div>
        </div>
      ) : null}
      {snapshot.revokedNodes.length > 0 ? (
        <>
          <h3 className="panel__label">Revoked devices</h3>
          <ul className="panel__list">
            {snapshot.revokedNodes.map((entry) => (
              <li key={entry.node} className="panel__item">
                <span className="panel__path">{entry.name}</span>
                <span className="panel__src">revoked — cannot sync or rejoin as itself</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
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
      <h3 className="panel__label">Invite a device</h3>
      {snapshot.invite !== null ? (
        <InviteBlock
          code={snapshot.invite}
          expiresAt={snapshot.inviteExpiresAt}
          {...(pendingInvite === undefined
            ? {}
            : { onRevoke: () => void ask("invite_revoke", { id: pendingInvite.id }) })}
        />
      ) : (
        <button type="button" className="panel__secondary" onClick={() => void ask("invite_create")}>
          Create an invite
        </button>
      )}
      <p className="panel__hint">
        An invite works once and expires after 15 minutes; revoke it any time before it is used.
        The device that redeems it becomes a member of this chain and takes the whole history as
        its own.
      </p>
      {snapshot.invites.length > 0 ? (
        <ul className="panel__list">
          {[...snapshot.invites].reverse().map((invite) => (
            <li key={invite.id} className="panel__item">
              <span className="panel__path">Invite {invite.id}</span>
              <span className="panel__src">
                {invite.status}
                {invite.status === "pending"
                  ? ` — expires ${new Date(invite.expiresAt).toLocaleTimeString()}`
                  : invite.redeemedBy !== null
                    ? ` by ${invite.redeemedBy}`
                    : ""}
              </span>
              {invite.status === "pending" ? (
                <button
                  type="button"
                  className="rail__edit"
                  aria-label={`Revoke invite ${invite.id}`}
                  onClick={() => void ask("invite_revoke", { id: invite.id })}
                >
                  Revoke
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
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
