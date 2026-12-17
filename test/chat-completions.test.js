const test = require("node:test");
const assert = require("node:assert/strict");
const { CustomGateway } = require("../app/vercel");

function makeClient(request, errors) {
  return new CustomGateway(
    "sample",
    {
      baseUrl: "http://127.0.0.1:8081/v1",
      model: "vision/model",
      preferences: "",
      arm() {},
      cancel() {},
      status() {},
      frame: async () => "data:image/jpeg;base64,AA==",
      act: assert.fail,
      done: assert.fail,
      error: (message) => errors.push(message),
    },
    request,
  );
}

test("null or non-JSON gateway responses report clean provider errors", async () => {
  const errors = [];
  await makeClient(
    async () => new Response("null", { status: 200 }),
    errors,
  ).ask("What is on screen?");
  await makeClient(
    async () => new Response("<html>proxy error</html>", { status: 200 }),
    errors,
  ).ask("What is on screen?");
  assert.equal(errors[0], "No response from Custom gateway.");
  assert.equal(errors[1], "Invalid response from Custom gateway.");
});

test("malformed tool call arguments report clean errors instead of raw TypeError or SyntaxError", async () => {
  const toolResponse = (args) =>
    Response.json({
      choices: [
        {
          message: {
            role: "assistant",
            tool_calls: [
              {
                id: "call-1",
                type: "function",
                function: { name: "desktop", arguments: args },
              },
            ],
          },
        },
      ],
    });

  const errors = [];
  await makeClient(async () => toolResponse("{truncated"), errors).ask(
    "Scroll down",
  );
  await makeClient(async () => toolResponse("null"), errors).ask("Scroll down");
  assert.equal(errors[0], "Invalid tool arguments from Custom gateway.");
  assert.match(errors[1], /Expected 1–8 actions/);
});

test("closed ChatCompletions client ignores late ask() and duplicate fail()", async () => {
  let requests = 0;
  const errors = [];
  const client = makeClient(async () => {
    requests++;
    return Response.json({ choices: [{ message: { content: "ok" } }] });
  }, errors);
  client.close();
  client.fail("late error");
  await client.ask("Hello");
  assert.equal(requests, 0);
  assert.deepEqual(errors, []);
});

test("a 429 waits for the time the provider asks for, then sends again", async () => {
  const ChatCompletions = require("../app/chat-completions");
  const headers = (h) => ({ headers: new Headers(h) });
  const delay = (h) => ChatCompletions.retryDelay(headers(h));
  assert.equal(delay({ "retry-after": "7" }), 7000);
  assert.equal(delay({ "x-ratelimit-reset-tokens": "6.98s" }), 6980);
  assert.equal(delay({ "x-ratelimit-reset-requests": "1m2.5s" }), 62500);
  assert.equal(delay({ "x-ratelimit-reset-tokens": "250ms" }), 250);
  assert.equal(delay({}), 5000);

  const statuses = [];
  const answers = [];
  let calls = 0;
  const client = makeClient(async () => {
    calls++;
    if (calls === 1)
      return new Response("{}", {
        status: 429,
        headers: { "retry-after": "0.01" },
      });
    return Response.json({
      choices: [{ message: { role: "assistant", content: "A calculator." } }],
    });
  }, []);
  client.status = (s) => statuses.push(s);
  client.done = (s) => answers.push(s);
  await client.ask("What is on screen?");
  assert.equal(calls, 2);
  assert.deepEqual(answers, ["A calculator."]);
  assert.ok(statuses.some((s) => /rate limit · trying again in 1 s/.test(s)));
});

test("a long or repeated 429 is reported instead of waited out", async () => {
  for (const [headers, expected] of [
    [{ "retry-after": "120" }, 1],
    [{ "retry-after": "0.01" }, 4],
  ]) {
    const errors = [];
    let calls = 0;
    await makeClient(async () => {
      calls++;
      return new Response("{}", { status: 429, headers });
    }, errors).ask("What is on screen?");
    assert.equal(calls, expected);
    assert.equal(
      errors[0],
      "Custom gateway rate limit reached. Try again shortly.",
    );
  }
});

test("a dropped connection is tried once more", async () => {
  const answers = [];
  let calls = 0;
  const client = makeClient(async () => {
    if (++calls === 1)
      throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
    return Response.json({
      choices: [{ message: { role: "assistant", content: "Done." } }],
    });
  }, []);
  client.done = (s) => answers.push(s);
  await client.ask("What is on screen?");
  assert.equal(calls, 2);
  assert.deepEqual(answers, ["Done."]);
});
