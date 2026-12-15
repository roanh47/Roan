import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  RECENT_MODELS_CAP,
  parseModelRefs,
  withFavorite,
  withRecent,
  type ModelRef,
} from "./model-prefs.js";

const ref = (provider: string, model: string): ModelRef => ({ provider, model });

describe("model prefs", () => {
  it("parsing drops malformed entries and duplicates, keeps order, caps", () => {
    const parsed = parseModelRefs(
      [
        ref("openai", "gpt-x"),
        { provider: "openai" },
        "gpt-x",
        ref("openai", "gpt-x"),
        ref(" groq ", " llama "),
        ref("", "nobody"),
        null,
      ],
      10,
    );
    assert.deepEqual(parsed, [ref("openai", "gpt-x"), ref("groq", "llama")]);
    assert.deepEqual(parseModelRefs("nope", 10), []);
    assert.equal(
      parseModelRefs(
        Array.from({ length: 20 }, (_, i) => ref("p", `m${String(i)}`)),
        3,
      ).length,
      3,
    );
  });

  it("the same model id on two providers is two favorites", () => {
    let favorites = withFavorite([], ref("openai", "shared"), true);
    favorites = withFavorite(favorites, ref("groq", "shared"), true);
    assert.equal(favorites.length, 2);
    favorites = withFavorite(favorites, ref("openai", "shared"), false);
    assert.deepEqual(favorites, [ref("groq", "shared")]);
    // Starring twice does not duplicate.
    favorites = withFavorite(favorites, ref("groq", "shared"), true);
    assert.deepEqual(favorites, [ref("groq", "shared")]);
  });

  it("recents move the newest pick to the front and cap the tail", () => {
    let recents: ModelRef[] = [];
    for (let i = 0; i < RECENT_MODELS_CAP + 3; i += 1) {
      recents = withRecent(recents, ref("p", `m${String(i)}`));
    }
    assert.equal(recents.length, RECENT_MODELS_CAP);
    assert.equal(recents[0]?.model, `m${String(RECENT_MODELS_CAP + 2)}`);
    recents = withRecent(recents, ref("p", "m5"));
    assert.equal(recents[0]?.model, "m5");
    assert.equal(recents.filter((entry) => entry.model === "m5").length, 1);
  });
});
