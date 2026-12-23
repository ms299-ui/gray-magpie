import assert from "node:assert/strict";
import test from "node:test";
import { CapyError } from "../src/capy/domain/errors.mjs";
import {
  encodeResponsesCompletion,
  encodeResponsesStream,
  encodeResponsesToolStream,
  parseResponsesRequest,
} from "../src/capy/protocol/responses.mjs";

async function readSse(response) {
  const text = await response.text();
  const events = [];
  for (const block of text.split(/\n\n/u)) {
    const trimmed = block.trim();
    if (!trimmed)
      continue;
    let event = "";
    let data = "";
    for (const line of trimmed.split(/\n/u)) {
      if (line.startsWith("event: "))
        event = line.slice(7).trim();
      else if (line.startsWith("data: "))
        data += line.slice(6);
    }
    if (data)
      events.push({ event, data: JSON.parse(data) });
  }
  return events;
}

test("parseResponsesRequest：字符串 input、instructions、tools、reasoning、previous_response_id", () => {
  const parsed = parseResponsesRequest({
    model: "m",
    instructions: "be brief",
    input: "hello",
    stream: true,
    reasoning: { effort: "high" },
    tools: [{ type: "function", name: "weather", description: "d", parameters: { type: "object" } }],
    tool_choice: { type: "function", name: "weather" },
    previous_response_id: "resp_1",
    conversation: "conv_1",
    metadata: { conversation_id: "meta_conv" },
    prompt_cache_key: "cache_1",
    store: false,
  });
  assert.equal(parsed.model, "m");
  assert.equal(parsed.stream, true);
  assert.equal(parsed.reasoningEffort, "high");
  assert.equal(parsed.previousResponseId, "resp_1");
  assert.equal(parsed.conversationId, "conv_1");
  assert.equal(parsed.store, false);
  assert.deepEqual(parsed.messages, [
    { role: "system", content: "be brief" },
    { role: "user", content: "hello" },
  ]);
  assert.deepEqual(parsed.tools, [{
    type: "function",
    function: { name: "weather", description: "d", parameters: { type: "object" } },
  }]);
  assert.deepEqual(parsed.toolChoice, { type: "function", function: { name: "weather" } });
});

test("parseResponsesRequest：数组 input 支持 message / function_call / function_call_output / 图片", () => {
  const parsed = parseResponsesRequest({
    model: "m",
    input: [
      {
        type: "message",
        role: "user",
        content: [
          { type: "input_text", text: "look" },
          { type: "input_image", image_url: "https://example.com/a.png" },
        ],
      },
      { type: "function_call", call_id: "c1", name: "weather", arguments: "{\"city\":\"x\"}" },
      { type: "function_call_output", call_id: "c1", output: "sunny" },
      { type: "reasoning", summary: [] },
    ],
  });
  assert.equal(parsed.messages.length, 3);
  assert.equal(parsed.messages[0].role, "user");
  assert.deepEqual(parsed.messages[0].content, [
    { type: "text", text: "look" },
    { type: "image_url", url: "https://example.com/a.png" },
  ]);
  assert.equal(parsed.messages[1].role, "assistant");
  assert.deepEqual(parsed.messages[1].toolCalls, [{ id: "c1", name: "weather", arguments: "{\"city\":\"x\"}" }]);
  assert.equal(parsed.messages[2].role, "tool");
  assert.equal(parsed.messages[2].toolCallId, "c1");
  assert.equal(parsed.messages[2].content, "sunny");
});

test("parseResponsesRequest：metadata / prompt_cache_key 可作为会话 id，非法请求报 invalid_request", () => {
  const meta = parseResponsesRequest({ model: "m", input: "hi", metadata: { session_id: "sess_meta" } });
  assert.equal(meta.conversationId, "sess_meta");
  const cache = parseResponsesRequest({ model: "m", input: "hi", prompt_cache_key: "cache_key" });
  assert.equal(cache.conversationId, "cache_key");
  for (const body of [null, {}, { model: "m" }, { model: "m", input: [] }, { model: "m", input: 1 }]) {
    assert.throws(() => parseResponsesRequest(body), (error) => error instanceof CapyError && error.kind === "invalid_request");
  }
});

test("encodeResponsesCompletion：输出 reasoning / message / function_call 与 usage", async () => {
  const response = encodeResponsesCompletion({
    id: "resp_1",
    model: "m",
    createdAt: 123,
    text: "hello",
    reasoning: "think",
    calls: [{ id: "call_1", name: "weather", arguments: "{}" }],
    usage: { promptTokens: 10, completionTokens: 5, reasoningTokens: 2 },
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.id, "resp_1");
  assert.equal(body.object, "response");
  assert.equal(body.status, "completed");
  assert.equal(body.created_at, 123);
  assert.equal(body.model, "m");
  assert.deepEqual(body.output.map((item) => item.type), ["reasoning", "message", "function_call"]);
  assert.equal(body.output[1].content[0].text, "hello");
  assert.equal(body.output[2].call_id, "call_1");
  assert.equal(body.output[2].name, "weather");
  assert.deepEqual(body.usage, {
    input_tokens: 10,
    output_tokens: 5,
    total_tokens: 15,
    output_tokens_details: { reasoning_tokens: 2 },
  });
});

test("encodeResponsesStream：reasoning + text 事件序列完整", async () => {
  async function* events() {
    yield { type: "reasoning", text: "think" };
    yield { type: "delta", text: "hel" };
    yield { type: "delta", text: "lo" };
    yield { type: "done" };
  }
  const response = encodeResponsesStream(events(), { id: "resp_1", model: "m", created: 123 }, {
    promptTokens: 10,
    estimateCompletionTokens: (text) => text.length,
  });
  const sse = await readSse(response);
  const names = sse.map((item) => item.event);
  assert.ok(names.includes("response.created"));
  assert.ok(names.includes("response.output_item.added"));
  assert.ok(names.includes("response.reasoning_summary_text.delta"));
  assert.ok(names.includes("response.output_text.delta"));
  assert.ok(names.includes("response.output_text.done"));
  assert.ok(names.includes("response.output_item.done"));
  assert.equal(names.at(-1), "response.completed");
  const completed = sse.at(-1).data.response;
  assert.equal(completed.status, "completed");
  assert.deepEqual(completed.output.map((item) => item.type), ["reasoning", "message"]);
  assert.equal(completed.output[1].content[0].text, "hello");
  assert.equal(completed.usage.input_tokens, 10);
  assert.equal(completed.usage.output_tokens, 10);
  assert.equal(completed.usage.output_tokens_details.reasoning_tokens, 5);
  assert.equal(sse.every((item, index) => item.data.sequence_number === index), true);
});

test("encodeResponsesStream：fallback 正文作为 message 输出", async () => {
  async function* events() {
    yield { type: "reasoning", text: "think" };
    yield { type: "delta", text: "think", fallback: true };
    yield { type: "done" };
  }
  const response = encodeResponsesStream(events(), { id: "resp_fallback", model: "m", created: 1 }, {
    promptTokens: 2,
    estimateCompletionTokens: (text) => text.length,
  });
  const sse = await readSse(response);
  assert.equal(sse.some((item) => item.event === "response.output_text.delta" && item.data.delta === "think"), true);
  const completed = sse.at(-1).data.response;
  assert.deepEqual(completed.output.map((item) => item.type), ["reasoning", "message"]);
  assert.equal(completed.output[1].content[0].text, "think");
});

test("encodeResponsesStream：reasoning 后 tool 事件输出 function_call 并完成", async () => {
  async function* events() {
    yield { type: "reasoning", text: "think" };
    yield { type: "tool", calls: [{ name: "read", arguments: '{"path":"a"}' }] };
  }
  const response = encodeResponsesStream(events(), { id: "resp_tool_stream", model: "m", created: 1 }, {
    promptTokens: 2,
    estimateCompletionTokens: (text) => text.length,
  });
  const sse = await readSse(response);
  const names = sse.map((item) => item.event);
  assert.ok(names.includes("response.reasoning_summary_text.delta"));
  assert.ok(names.includes("response.function_call_arguments.delta"));
  assert.ok(names.includes("response.function_call_arguments.done"));
  assert.equal(names.at(-1), "response.completed");
  const completed = sse.at(-1).data.response;
  assert.deepEqual(completed.output.map((item) => item.type), ["reasoning", "function_call"]);
  assert.equal(completed.output[1].name, "read");
  assert.equal(completed.output[1].arguments, '{"path":"a"}');
  assert.equal(sse.every((item, index) => item.data.sequence_number === index), true);
});

test("encodeResponsesStream：final 兜底、空输出与错误事件", async () => {
  async function* finalOnly() {
    yield { type: "final", text: "hi" };
    yield { type: "done" };
  }
  const finalSse = await readSse(encodeResponsesStream(finalOnly(), { id: "resp_2", model: "m", created: 1 }, {
    promptTokens: 1,
    estimateCompletionTokens: (text) => text.length,
  }));
  assert.equal(finalSse.some((item) => item.event === "response.output_text.delta" && item.data.delta === "hi"), true);

  async function* empty() {
    yield { type: "done" };
  }
  const emptySse = await readSse(encodeResponsesStream(empty(), { id: "resp_3", model: "m", created: 1 }, {
    promptTokens: 1,
    estimateCompletionTokens: (text) => text.length,
  }));
  assert.deepEqual(emptySse.at(-1).data.response.output, []);

  async function* failed() {
    yield { type: "error", error: new CapyError("upstream_unavailable", "boom") };
  }
  const failedSse = await readSse(encodeResponsesStream(failed(), { id: "resp_4", model: "m", created: 1 }, {
    promptTokens: 1,
    estimateCompletionTokens: (text) => text.length,
  }));
  assert.equal(failedSse.some((item) => item.event === "error" && item.data.code === "upstream_unavailable"), true);
  assert.equal(failedSse.at(-1).event, "response.failed");
  assert.equal(failedSse.at(-1).data.response.status, "failed");
});

test("encodeResponsesToolStream：function_call 参数流与完成事件", async () => {
  const response = encodeResponsesToolStream(
    { id: "resp_tool", model: "m", created: 1 },
    [{ id: "call_1", name: "weather", arguments: "{\"city\":\"x\"}" }],
    { promptTokens: 3, completionTokens: 4 },
  );
  const sse = await readSse(response);
  const names = sse.map((item) => item.event);
  assert.ok(names.includes("response.function_call_arguments.delta"));
  assert.ok(names.includes("response.function_call_arguments.done"));
  assert.equal(names.at(-1), "response.completed");
  const completed = sse.at(-1).data.response;
  assert.equal(completed.output.length, 2);
  assert.equal(completed.output[0].type, "message");
  assert.equal(completed.output[1].type, "function_call");
  assert.equal(completed.output[1].call_id, "call_1");
  assert.equal(completed.output[1].arguments, "{\"city\":\"x\"}");
  assert.equal(completed.usage.total_tokens, 7);
});
