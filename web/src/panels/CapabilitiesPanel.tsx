import { useEffect, useState, type ReactElement } from "react";
import type { ChainClient } from "../chain.js";

interface Skill {
  name: string;
  description: string;
  files: number;
}

interface ToolInfo {
  name: string;
  description: string;
}

interface Props {
  client: ChainClient;
}

type Tab = "tools" | "skills";

/**
 * What the agent can actually do, on this device.
 *
 * Two lists, because they are two different things: tools are the functions
 * a turn may call, and skills are procedures on disk that load only when
 * relevant. MCP servers are chain config, managed on the Tools and
 * Connections screens — there is no second file describing them.
 */
export function CapabilitiesPanel({ client }: Props): ReactElement {
  const [tab, setTab] = useState<Tab>("tools");
  const [tools, setTools] = useState<ToolInfo[]>([]);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [skillsRoot, setSkillsRoot] = useState<string>("");

  useEffect(() => {
    void (async () => {
      const answer = await client.request<{ tools?: ToolInfo[] }>("tools_list");
      setTools(answer.tools ?? []);
      const skillAnswer = await client.request<{ skills?: Skill[]; root?: string }>("skills_list");
      setSkills(skillAnswer.skills ?? []);
      setSkillsRoot(skillAnswer.root ?? "");
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <section className="panel">
      <header className="panel__head">
        <h2 className="panel__title">Agent</h2>
      </header>

      <div className="panel__tabs">
        {(["tools", "skills"] as const).map((id) => (
          <button
            key={id}
            type="button"
            className={tab === id ? "panel__tab panel__tab--active" : "panel__tab"}
            onClick={() => setTab(id)}
          >
            {id === "tools" ? "Tools" : "Skills"}
          </button>
        ))}
      </div>


      {tab === "tools" ? (
        <>
          <p className="panel__sub">{tools.length} tools</p>
          <ul className="panel__list">
            {tools.map((tool) => (
              <li key={tool.name} className="panel__item">
                <span className="panel__path">{tool.name}</span>
                <span className="panel__sub">{tool.description}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}

      {tab === "skills" ? (
        <>
          <p className="panel__sub">{skills.length} skills · {skillsRoot}</p>
          <ul className="panel__list">
            {skills.map((skill) => (
              <li key={skill.name} className="panel__item">
                <span className="panel__path">{skill.name}</span>
                <span className="panel__sub">{skill.description}</span>
              </li>
            ))}
            {skills.length === 0 ? <li className="panel__empty">No skills on this device yet.</li> : null}
          </ul>
        </>
      ) : null}

    </section>
  );
}
