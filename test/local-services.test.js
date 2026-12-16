const test = require("node:test");
const assert = require("node:assert/strict");
const {
  studioModel,
  verifyOllama,
  discover,
  transcribe,
  spokenLanguages,
} = require("../app/local-services");

const ok = (data) => ({ ok: true, json: async () => data });
const wav = "data:audio/wav;base64,UklGRg==";

test("studioModel and verifyOllama reject JSON null and non-array metadata cleanly", async () => {
  await assert.rejects(
    studioModel(async () => ok(null)),
    /MonstarX Studio/,
  );
  await assert.rejects(
    studioModel(async () => ok({ data: "bad" })),
    /MonstarX Studio/,
  );
  await assert.rejects(
    verifyOllama("qwen3-vl:2b", async () => ok(null)),
    /vision support/,
  );
  await assert.rejects(
    verifyOllama("qwen3-vl:2b", async () => ok({ capabilities: "vision" })),
    /vision support/,
  );
});

test("discover skips null or malformed Ollama model entries instead of failing discovery", async () => {
  const result = await discover(
    "ollama",
    async () =>
      ok({
        models: [
          null,
          { name: 123 },
          { name: "qwen3-vl:2b-instruct" },
          { name: "remote-tag", remote_host: "https://example.com" },
        ],
      }),
    false,
  );
  assert.equal(result.error, "");
  assert.deepEqual(result.models, ["qwen3-vl:2b-instruct"]);

  const nonArray = await discover(
    "ollama",
    async () => ok({ models: "bad" }),
    false,
  );
  assert.deepEqual(nonArray.models, []);
  assert.match(nonArray.error, /Install a local vision model/);
});

test("transcribe reports clean errors on JSON null and non-JSON 200 responses", async () => {
  await assert.rejects(
    transcribe(wav, async () => ok(null), new AbortController().signal, "en"),
    /Missing local transcript/,
  );
  await assert.rejects(
    transcribe(
      wav,
      async () => ({
        ok: true,
        json: async () => {
          throw new SyntaxError("Unexpected token <");
        },
      }),
      new AbortController().signal,
      "en",
    ),
    /Local speech recognition failed/,
  );
});

test("auto-detect retranscribes a guess outside the computer's languages", async () => {
  const sent = [];
  const whisper = async (_, { body }) => {
    const lang = body.get("language");
    sent.push(lang + ":" + body.get("response_format"));
    return lang === "auto"
      ? ok({ text: "苦労したのクレート", language_probabilities: { ja: 0.6 } })
      : ok({ text: " Close the calculator." });
  };
  const signal = new AbortController().signal;
  spokenLanguages(["en-US"]);
  try {
    assert.equal(
      await transcribe(wav, whisper, signal, "auto"),
      "Close the calculator",
    );
    assert.deepEqual(sent, ["auto:verbose_json", "en:verbose_json"]);

    // A language the owner reads is kept, with no second request.
    spokenLanguages(["en_US", "ja-JP"]);
    sent.length = 0;
    assert.equal(
      await transcribe(wav, whisper, signal, "auto"),
      "苦労したのクレート",
    );
    assert.deepEqual(sent, ["auto:verbose_json"]);

    // A chosen language is never second-guessed.
    spokenLanguages(["en-US"]);
    sent.length = 0;
    await transcribe(wav, whisper, signal, "ja");
    assert.deepEqual(sent, ["ja:verbose_json"]);
  } finally {
    spokenLanguages([]);
  }
});

test("sound descriptions are not commands", async () => {
  const signal = new AbortController().signal;
  for (const text of ["*sad sound*", "[Music]", "(coughs)"])
    assert.equal(
      await transcribe(wav, async () => ok({ text }), signal, "en"),
      "",
      text,
    );
});

test("a clip Whisper marks as probably not speech is dropped", async () => {
  const signal = new AbortController().signal;
  const reply = (no_speech_prob, avg_logprob) => async () =>
    ok({ text: " Fun.", segments: [{ no_speech_prob, avg_logprob }] });
  assert.equal(await transcribe(wav, reply(0.8, -1.4), signal, "en"), "");
  assert.equal(await transcribe(wav, reply(0.8, -0.3), signal, "en"), "Fun");
  assert.equal(await transcribe(wav, reply(0.1, -1.4), signal, "en"), "Fun");
});
