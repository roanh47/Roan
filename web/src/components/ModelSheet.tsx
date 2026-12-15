import { useEffect, useMemo, useRef, useState } from "react";
import { useModalFocus } from "../useModalFocus.js";
import type { KeyboardEvent as ReactKeyboardEvent, ReactElement } from "react";
import type { ChainClient } from "../chain.js";

export interface LiveModel {
  id: string;
  name: string;
}

/** One starred or recent model, as the daemon stores it (synced, rule 9). */
export interface ModelRef {
  provider: string;
  model: string;
}

/** The levels the daemon accepts, in the order the picker shows them. */
export const EFFORTS = ["low", "normal", "high"] as const;
export type Effort = (typeof EFFORTS)[number];

export function isEffort(value: unknown): value is Effort {
  return value === "low" || value === "normal" || value === "high";
}

const EFFORT_LABEL: Record<Effort, string> = { low: "Low", normal: "Normal", high: "High" };

export interface ModelSection {
  title: string | null;
  models: LiveModel[];
}

/**
 * How the picker groups the provider's live list. With no query: the
 * owner's starred models first, then recent picks, then everything else —
 * each model once, and only models the provider still lists (a starred
 * model the key can no longer call is not offered). With a query it is one
 * flat filtered list, because sections would only hide matches.
 */
export function groupModels(
  models: readonly LiveModel[],
  favorites: readonly ModelRef[],
  recents: readonly ModelRef[],
  provider: string | null,
  query: string,
): ModelSection[] {
  const needle = query.trim().toLowerCase();
  if (needle.length > 0) {
    return [
      {
        title: null,
        models: models.filter((entry) =>
          `${entry.id} ${entry.name}`.toLowerCase().includes(needle),
        ),
      },
    ];
  }
  const byId = new Map(models.map((entry) => [entry.id, entry]));
  const take = (refs: readonly ModelRef[], taken: Set<string>): LiveModel[] => {
    const out: LiveModel[] = [];
    for (const ref of refs) {
      if (ref.provider !== provider || taken.has(ref.model)) continue;
      const entry = byId.get(ref.model);
      if (entry === undefined) continue;
      taken.add(ref.model);
      out.push(entry);
    }
    return out;
  };
  const taken = new Set<string>();
  const starred = take(favorites, taken);
  const recent = take(recents, taken);
  const rest = models.filter((entry) => !taken.has(entry.id));
  const sections: ModelSection[] = [];
  if (starred.length > 0) sections.push({ title: "Favorites", models: starred });
  if (recent.length > 0) sections.push({ title: "Recent", models: recent });
  if (rest.length > 0) {
    sections.push({
      title: sections.length > 0 ? "All models" : null,
      models: rest,
    });
  }
  return sections;
}

interface Props {
  client: ChainClient;
  /** The active provider's account id, or null when none is configured. */
  provider: string | null;
  /** The model this conversation uses right now, if any. */
  model: string | null;
  /** The conversation a pick applies to; null falls back to the global pick. */
  session?: string | null;
  onClose: () => void;
}

/**
 * The model picker as a bottom sheet, one tap from the conversation — the
 * reference apps let you switch mid-chat, not through a settings hike. The
 * list is the provider's own live /models answer, because a catalogue cannot
 * know what this key may call. Starred and recent models (synced settings)
 * sit on top; arrows move, Enter picks.
 */
export function ModelSheet({ client, provider, model, session = null, onClose }: Props): ReactElement {
  const [models, setModels] = useState<LiveModel[] | null>(null);
  const [favorites, setFavorites] = useState<ModelRef[]>([]);
  const [recents, setRecents] = useState<ModelRef[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [effort, setEffort] = useState<Effort | null>(null);
  const [highlight, setHighlight] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);
  useModalFocus(wrap, true, onClose);

  useEffect(() => {
    let alive = true;
    setModels(null);
    setError(null);
    setQuery("");
    setHighlight(0);
    if (provider === null) return;
    void (async () => {
      try {
        const answer = await client.request<{ models?: LiveModel[]; error?: string }>("models_list", {
          id: provider,
        });
        if (!alive) return;
        if (answer.error !== undefined) setError(answer.error);
        setModels(answer.models ?? []);
      } catch {
        if (!alive) return;
        setError("the daemon did not answer — check the connection and reopen this sheet");
        setModels([]);
      }
    })();
    void client
      .request<{ favorites?: ModelRef[]; recents?: ModelRef[] }>("model_prefs")
      .then((answer) => {
        if (!alive) return;
        setFavorites(answer.favorites ?? []);
        setRecents(answer.recents ?? []);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
    // The sheet reloads whenever it opens for a (new) provider.
  }, [client, provider]);

  // How hard the model thinks is a setting of its own, not of one model.
  useEffect(() => {
    let alive = true;
    void client
      .request<{ effort?: string }>("effort")
      .then((answer) => {
        if (alive && isEffort(answer.effort)) setEffort(answer.effort);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [client]);

  function pickEffort(level: Effort): void {
    const previous = effort;
    setEffort(level);
    void client
      .request<{ ok?: boolean; error?: string }>("effort", { effort: level })
      .then((answer) => {
        if (answer.ok !== true) {
          setEffort(previous);
          setError(answer.error ?? "could not change the thinking effort");
        }
      })
      .catch(() => setEffort(previous));
  }

  const sections = useMemo(
    () => (models === null ? [] : groupModels(models, favorites, recents, provider, query)),
    [models, favorites, recents, provider, query],
  );
  const flat = useMemo(() => sections.flatMap((section) => section.models), [sections]);

  // Start on the model in use, so Enter without arrows keeps it and the
  // first arrow moves away from where the owner actually is.
  const seeded = useRef(false);
  useEffect(() => {
    if (seeded.current || flat.length === 0) return;
    seeded.current = true;
    const index = flat.findIndex((entry) => entry.id === model);
    if (index > 0) setHighlight(index);
  }, [flat, model]);

  useEffect(() => {
    setHighlight((previous) =>
      flat.length === 0 ? 0 : Math.min(previous, flat.length - 1),
    );
  }, [flat.length]);

  const starredIds = useMemo(
    () =>
      new Set(
        favorites.filter((ref) => ref.provider === provider).map((ref) => ref.model),
      ),
    [favorites, provider],
  );

  function toggleStar(entry: LiveModel): void {
    if (provider === null) return;
    const on = !starredIds.has(entry.id);
    const previous = favorites;
    setFavorites(
      on
        ? [...favorites, { provider, model: entry.id }]
        : favorites.filter((ref) => !(ref.provider === provider && ref.model === entry.id)),
    );
    void client
      .request<{ ok?: boolean; favorites?: ModelRef[]; error?: string }>("model_prefs", {
        provider,
        model: entry.id,
        favorite: on,
      })
      .then((answer) => {
        if (answer.ok === false) {
          setFavorites(previous);
          setError(answer.error ?? "could not save the favorite");
        } else if (answer.favorites !== undefined) {
          setFavorites(answer.favorites);
        }
      })
      .catch(() => {
        setFavorites(previous);
        setError("could not save the favorite");
      });
  }

  function pick(entry: LiveModel): void {
    if (provider === null || busy) return;
    setBusy(true);
    // A pick in the conversation belongs to the conversation:
    // the next turn here uses this model, other chats keep
    // the chain's default. Only a sheet without a session
    // (a provider switch) writes the global setting.
    const picked =
      session === null || session.length === 0
        ? client.request("provider_pick", { id: provider, model: entry.id })
        : client.setSessionModel(session, entry.id);
    void Promise.resolve(picked)
      .then((answer) => {
        const reply = answer as { ok?: boolean; error?: string } | null;
        if (reply !== null && (reply.ok === false || reply.error !== undefined)) {
          setError(reply.error ?? "could not pick that model");
          return;
        }
        onClose();
      })
      .catch((failure: unknown) => {
        setError(failure instanceof Error ? failure.message : "could not pick that model");
      })
      .finally(() => setBusy(false));
  }

  function onSearchKey(event: ReactKeyboardEvent<HTMLInputElement>): void {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (flat.length === 0) return;
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setHighlight((previous) => (previous + delta + flat.length) % flat.length);
    } else if (event.key === "Enter") {
      const entry = flat[highlight];
      if (entry !== undefined) {
        event.preventDefault();
        pick(entry);
      }
    }
  }

  let rowIndex = -1;
  return (
    <div ref={wrap} className="sheet__wrap" role="dialog" aria-modal="true" aria-label="Select a model">
      <button type="button" className="sheet__scrim" aria-label="Close" onClick={onClose} />
      <div className="sheet">
        <div className="sheet__grip" aria-hidden="true" />
        <header className="sheet__head">
          <h2 className="sheet__title">Select a model</h2>
          <button type="button" className="sheet__close" aria-label="Close" onClick={onClose}>
            ✕
          </button>
        </header>

        {provider === null ? (
          <div className="sheet__body">
            <p className="sheet__note">No provider yet — add one with its key in Settings first.</p>
          </div>
        ) : (
          <div className="sheet__body">
            <div
              className="sheet__effort"
              role="group"
              aria-label="Thinking effort"
              style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10, fontSize: "calc(13px * var(--font-scale))" }}
            >
              <span style={{ color: "var(--faint)" }}>Thinking effort</span>
              {EFFORTS.map((level) => (
                <button
                  key={level}
                  type="button"
                  aria-pressed={effort === level}
                  onClick={() => pickEffort(level)}
                  style={{
                    padding: "5px 12px",
                    border: "1px solid var(--line-soft)",
                    borderRadius: 999,
                    background: effort === level ? "color-mix(in srgb, var(--accent) 14%, transparent)" : "transparent",
                    color: effort === level ? "var(--accent)" : "inherit",
                    cursor: "pointer",
                  }}
                >
                  {EFFORT_LABEL[level]}
                </button>
              ))}
            </div>
            <input
              className="sheet__search"
              aria-label="Search models"
              placeholder="Search models"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setHighlight(0);
              }}
              onKeyDown={onSearchKey}
              role="combobox"
              aria-expanded="true"
              aria-controls="sheet-model-list"
              aria-activedescendant={
                flat[highlight] === undefined ? undefined : `sheet-model-${String(highlight)}`
              }
              spellCheck={false}
              autoComplete="off"
            />
            {error !== null ? <p className="sheet__note sheet__note--bad" role="alert">{error}</p> : null}
            {models === null ? <p className="sheet__note">Loading models…</p> : null}
            {models !== null && models.length === 0 && error === null ? (
              <p className="sheet__note">This provider lists no models.</p>
            ) : null}
            {models !== null && models.length > 0 && flat.length === 0 ? (
              <p className="sheet__note" role="status">
                No models match “{query.trim()}”.
              </p>
            ) : null}
            <div id="sheet-model-list">
              {sections.map((section) => (
                <div key={section.title ?? "all"}>
                  {section.title !== null ? (
                    <h3 className="sheet__section">{section.title}</h3>
                  ) : null}
                  <ul className="sheet__list">
                    {section.models.map((entry) => {
                      rowIndex += 1;
                      const index = rowIndex;
                      const starred = starredIds.has(entry.id);
                      return (
                        <li key={entry.id} className="sheet__item">
                          <button
                            type="button"
                            id={`sheet-model-${String(index)}`}
                            className={[
                              "sheet__row",
                              entry.id === model ? "sheet__row--active" : "",
                              index === highlight ? "sheet__row--highlighted" : "",
                            ]
                              .filter((name) => name.length > 0)
                              .join(" ")}
                            disabled={busy}
                            onMouseEnter={() => setHighlight(index)}
                            onClick={() => pick(entry)}
                          >
                            <span className="sheet__model">{entry.name}</span>
                            <span className="sheet__id">{entry.id}</span>
                          </button>
                          <button
                            type="button"
                            className={starred ? "sheet__star sheet__star--on" : "sheet__star"}
                            aria-pressed={starred}
                            aria-label={
                              starred
                                ? `Remove ${entry.name} from favorites`
                                : `Add ${entry.name} to favorites`
                            }
                            title={starred ? "Remove from favorites" : "Add to favorites"}
                            onClick={() => toggleStar(entry)}
                          >
                            {starred ? "★" : "☆"}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
