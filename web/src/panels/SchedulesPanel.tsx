import { useEffect, useState, type ReactElement } from "react";
import type { ChainClient } from "../chain";

interface CronJob {
  id: string;
  title: string;
  prompt: string;
  /** Current spelling: `every 30m`, `daily 07:30`, `weekly mon 07:30`, `once …`. */
  schedule?: string;
  /** Legacy bare interval (`30m`) from before `schedule` existed. */
  every?: string;
  enabled?: boolean;
}

/** The rhythm to show: the daemon's schedule, or the legacy interval. */
function rhythmOf(job: CronJob): string {
  return job.schedule ?? job.every ?? "";
}

/**
 * What the owner typed, in the daemon's schedule language: a bare interval
 * (`30m`, `2h`, `1d`) becomes `every 30m` (a day is `every 24h`, the
 * largest unit the schedule parser speaks), anything else is passed
 * through for the daemon to judge (`daily 07:30`, `every 2h`).
 */
export function scheduleFromInput(input: string): string {
  const text = input.trim();
  const bare = /^(\d+)\s*([mhd])$/i.exec(text);
  if (bare === null) return text;
  const amount = Number(bare[1]);
  const unit = (bare[2] ?? "m").toLowerCase();
  if (unit === "d") return `every ${String(amount * 24)}h`;
  return `every ${String(amount)}${unit}`;
}

interface Props {
  client: ChainClient;
}

/**
 * Turns Roan takes on his own. The list travels with the agent; the "last run"
 * clock stays on the machine that ran it.
 */
export function SchedulesPanel({ client }: Props): ReactElement {
  const [jobs, setJobs] = useState<CronJob[]>([]);
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [every, setEvery] = useState("every 1h");
  const [status, setStatus] = useState<string | null>(null);

  async function refresh(): Promise<void> {
    const answer = await client.request<{ jobs?: CronJob[]; error?: string }>("cron_list");
    if (answer.error !== undefined) setStatus(answer.error);
    setJobs(answer.jobs ?? []);
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function save(next: CronJob[]): Promise<void> {
    const answer = await client.request<{ ok?: boolean; error?: string; jobs?: CronJob[] }>("cron_save", { jobs: next });
    if (answer.ok !== true) {
      // The daemon refused (an unreadable schedule, say): keep showing the
      // list it actually holds, not the one it just rejected.
      setStatus(answer.error ?? "the daemon refused that schedule");
      return;
    }
    setStatus("saved");
    // The daemon anchors an `in 2h` to the absolute moment it will fire
    // and answers with the stored list; show that, not what was typed.
    setJobs(answer.jobs ?? next);
  }

  async function add(): Promise<void> {
    if (title.trim().length === 0 || prompt.trim().length === 0) {
      setStatus("a title and a prompt, please");
      return;
    }
    const job: CronJob = {
      id: `job-${String(Date.now())}`,
      title: title.trim(),
      prompt: prompt.trim(),
      schedule: scheduleFromInput(every),
    };
    await save([...jobs, job]);
    setTitle("");
    setPrompt("");
  }

  return (
    <section className="panel">
      <header className="panel__head">
        <h2 className="panel__title">Schedules</h2>
        <button type="button" className="rail__button" onClick={() => void refresh()}>
          Refresh
        </button>
      </header>

      <ul className="panel__list">
        {jobs.length === 0 ? <li className="panel__empty">Nothing scheduled.</li> : null}
        {jobs.map((job) => (
          <li key={job.id} className="panel__row panel__row--static">
            <div>
              <div className="panel__path">{job.title}</div>
              <div className="panel__sub">
                {rhythmOf(job)} · {job.prompt.slice(0, 70)}
              </div>
            </div>
            <div className="panel__actions">
              <button
                type="button"
                className="rail__button"
                aria-pressed={job.enabled !== false}
                aria-label={`${job.title} schedule`}
                onClick={() =>
                  void save(jobs.map((entry) => (entry.id === job.id ? { ...entry, enabled: !entry.enabled } : entry)))
                }
              >
                {job.enabled === false ? "Off" : "On"}
              </button>
              <button
                type="button"
                className="rail__button"
                aria-label={`Delete schedule ${job.title}`}
                onClick={() => void save(jobs.filter((entry) => entry.id !== job.id))}
              >
                Delete
              </button>
            </div>
          </li>
        ))}
      </ul>

      <div className="panel__form">
        <input className="panel__input" aria-label="Schedule title" placeholder="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
        <input
          className="panel__input"
          aria-label="What should he do?"
          placeholder="What should he do? (e.g. summarise my inbox)"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
        />
        <input
          className="panel__input"
          placeholder="every 30m · daily 07:30 · weekdays 07:30 · weekly mon 07:30 · once 2026-12-20 07:30 · in 2h"
          aria-label="Schedule"
          value={every}
          onChange={(e) => setEvery(e.target.value)}
        />
        <p className="panel__sub">
          Times are local to the device that runs the job. A one-shot (<code>once …</code> or{" "}
          <code>in 2h</code>) runs a single time, then switches itself off — give it a new time to
          run it again.
        </p>
        <button type="button" className="panel__primary" onClick={() => void add()}>
          Add schedule
        </button>
      </div>

      {status !== null ? <p className="panel__status" role="status">{status}</p> : null}
    </section>
  );
}
