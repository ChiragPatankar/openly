const { Speech } = require("./speech");
const { readMessage } = require("./chat-stream");
const { instructions } = require("./realtime");
const {
  tool,
  validate,
  LocalCommands,
  fragment,
  WakeWord,
} = require("./commands");

const { setTimeout: sleep } = require("node:timers/promises");

// Free tiers such as Groq's allow a few screenshots a minute. A 429 says how
// long to wait (Retry-After, or Groq's x-ratelimit-reset-* such as "6.9s" or
// "1m2.5s"), so wait that long and send the same request again. Waits longer
// than maxWait are reported instead.
const maxWait = 30000;
function duration(value) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  if (/^\d+(?:\.\d+)?$/.test(text)) return Number(text) * 1000;
  const parts =
    /^(?:(\d+)h)?(?:(\d+)m(?!s))?(?:(\d+(?:\.\d+)?)s)?(?:(\d+(?:\.\d+)?)ms)?$/.exec(
      text,
    );
  if (parts && parts.slice(1).some(Boolean)) {
    const [h, m, sec, ms] = parts.slice(1).map((n) => Number(n || 0));
    return ((h * 60 + m) * 60 + sec) * 1000 + ms;
  }
  const date = Date.parse(text);
  return Number.isNaN(date) ? null : Math.max(0, date - Date.now());
}
const droppedCodes = new Set([
  "ECONNRESET",
  "EPIPE",
  "UND_ERR_SOCKET",
  "UND_ERR_CLOSED",
]);
const dropped = (e) =>
  e?.name === "TypeError" && droppedCodes.has(e.cause?.code);
function retryDelay(res) {
  const header = (name) => res.headers?.get?.(name);
  const wait = [
    "retry-after",
    "x-ratelimit-reset-tokens",
    "x-ratelimit-reset-requests",
  ]
    .map((name) => duration(header(name)))
    .find((ms) => ms != null);
  return wait ?? 5000;
}

class ChatCompletions {
  constructor(key, callbacks, request = fetch) {
    Object.assign(this, callbacks);
    this.shortcuts ??= new LocalCommands();
    this.key = key;
    this.request = request;
    this.history = [];
    this.rate = this.constructor.rate;
    this.speech = new Speech(
      () => {
        this.interrupt();
        this.status("Listening…");
      },
      (audio, pending) => this.ask(null, audio, pending),
      this.prepare,
      this.rate,
    );
  }
  audio(data) {
    this.speech.push(data);
  }
  async ask(text, audio, pending) {
    if (this.closed) return;
    this.turn?.abort();
    const { label } = this.constructor;
    const endpoint = this.constructor.endpoint ?? this.endpoint;
    const turn = pending?.controller ?? new AbortController();
    this.turn = turn;
    try {
      if (audio && this.speech.recognize) {
        // Nothing has looked at the screen yet, so moving the mouse while
        // the words are transcribed changes nothing. Watch from "Looking…".
        this.status("Transcribing locally…");
        text = await this.speech.transcript(audio, turn.signal, pending);
        if (turn.signal.aborted) return;
        if (!text) return this.done("Listening…");
        // With the wake word on, speech not addressed to Openly is ignored.
        if (this.wakeWord?.()) {
          this.wake ??= new WakeWord();
          text = this.wake.filter(text);
          if (text === "") return this.done("Listening for your request…");
          if (!text) return this.done("Listening…");
        }
        const step = this.shortcuts.match(text, this.language);
        if (step) {
          const result = await this.act(validate([step]), true);
          if (turn.signal.aborted) return;
          this.shortcuts.completed(step);
          this.done(result || "Done · " + text);
          return;
        }
        if (fragment(text)) return this.done("Listening…");
        const opened = await this.openFirst?.(text);
        if (turn.signal.aborted) return;
        if (opened?.result != null)
          return this.done(opened.result || "Done · " + text);
        if (opened?.text) text = opened.text;
        if (this.point && (await this.point(text))) {
          if (!turn.signal.aborted) this.done("Marked");
          return;
        }
        if (turn.signal.aborted) return;
        audio = null;
      }
      const messages = [
        { role: "system", content: instructions + "\n" + this.preferences },
        ...this.history,
      ];
      const prompt = audio
        ? {
            type: "input_audio",
            input_audio: { format: "wav", data: audio.split(",")[1] },
          }
        : { type: "text", text };
      const seen = new Set();
      for (let i = 0; i < 20; i++) {
        this.arm();
        this.status("Looking…");
        const url = await this.frame();
        if (turn.signal.aborted) return;
        const hint = this.observe && (await this.observe(url));
        if (turn.signal.aborted) return;
        const content = [
          i
            ? { type: "text", text: "Updated screen after your actions." }
            : prompt,
          ...(hint ? [{ type: "text", text: hint }] : []),
          { type: "image_url", image_url: { url } },
        ];
        messages.push({ role: "user", content });
        this.status("Thinking…");
        const requestSignal = AbortSignal.any([
          turn.signal,
          AbortSignal.timeout(90000),
        ]);
        const send = () =>
          this.request(endpoint, {
            method: "POST",
            redirect: "error",
            signal: requestSignal,
            headers: {
              ...(this.key ? { Authorization: "Bearer " + this.key } : {}),
              "Content-Type": "application/json",
              ...this.constructor.headers,
            },
            body: JSON.stringify({
              model: this.model,
              ...(this.constructor.stream ? { stream: true } : {}),
              messages,
              tools: [
                {
                  type: "function",
                  function: {
                    name: tool.name,
                    description: tool.description,
                    parameters: tool.parameters,
                  },
                },
              ],
              ...this.options?.(),
            }),
          });
        let res;
        for (let attempt = 0; ; attempt++) {
          try {
            res = await send();
          } catch (e) {
            // A dropped keep-alive connection fails at once; try it once more.
            // Anything else, such as a refused redirect, fails straight away.
            if (turn.signal.aborted || attempt || !dropped(e)) throw e;
            continue;
          }
          if (res.status !== 429 || attempt >= 3) break;
          const wait = retryDelay(res);
          if (wait > maxWait) break;
          await res.body?.cancel().catch(() => {});
          this.status(
            label +
              " rate limit · trying again in " +
              Math.ceil(wait / 1000) +
              " s…",
          );
          try {
            await sleep(wait + 250, null, { signal: turn.signal });
          } catch {
            return;
          }
          this.status("Thinking…");
        }
        if (!res.ok)
          throw Error(
            {
              401: "Check your " + label + " API key.",
              402: label + " needs more credits.",
              429: label + " rate limit reached. Try again shortly.",
            }[res.status] ||
              label + " returned " + res.status + ". Check model availability.",
          );
        const message = await readMessage(
          res,
          requestSignal,
          (partial) => {
            if (!turn.signal.aborted) this.status(partial);
          },
          label,
        );
        if (turn.signal.aborted) return;
        if (!message) throw Error("No response from " + label + ".");
        if (!message.tool_calls?.length) {
          if (typeof message.content !== "string" || !message.content.trim())
            throw Error("No answer from this model.");
          this.history = [
            ...this.history,
            { role: "user", content: text || "Previous spoken request" },
            { role: "assistant", content: message.content },
          ].slice(-8);
          this.done(message.content);
          return;
        }
        if (
          message.tool_calls.length !== 1 ||
          !message.tool_calls[0]?.id ||
          message.tool_calls[0].function?.name !== tool.name
        )
          throw Error("Unsupported tool request.");
        const call = message.tool_calls[0];
        if (typeof call.id !== "string" || seen.has(call.id))
          throw Error("Paused · Duplicate tool request.");
        seen.add(call.id);
        let parsed;
        try {
          parsed = JSON.parse(call.function.arguments);
        } catch {
          throw Error("Invalid tool arguments from " + label + ".");
        }
        const result = await this.act(validate(parsed?.steps));
        if (turn.signal.aborted) return;
        content.splice(1);
        messages.push(message, {
          role: "tool",
          tool_call_id: call.id,
          content: result || "Executed",
        });
      }
      throw Error("Paused after 20 steps.");
    } catch (e) {
      if (!turn.signal.aborted) this.fail(e.message);
    }
  }
  interrupt() {
    this.turn?.abort();
    this.speech.reset();
    this.cancel();
  }
  close() {
    this.closed = true;
    this.turn?.abort();
    this.speech.reset();
    this.history = [];
  }
  fail(message) {
    if (this.closed) return;
    this.close();
    this.error(message);
  }
}
module.exports = ChatCompletions;
ChatCompletions.retryDelay = retryDelay;
