import { CapyError } from "./errors.mjs";
export const PROMPT_CHAR_LIMIT = 1e6;
function textOfContent(content) {
  if (typeof content === "string")
    return content;
  const parts = [];
  for (const part of content) {
    if (part.type === "text" || part.type === "input_text" || part.type === "output_text") {
      parts.push(part.text);
    } else if (part.type === "image_url" || part.type === "input_image" || part.type === "image") {
      parts.push(`[图片: ${part.name ?? "image"}]`);
    } else {
      const name = "name" in part && typeof part.name === "string" ? part.name : "file";
      parts.push(`[附件: ${name}]`);
    }
  }
  return parts.join(`
`);
}
const SAFE_TOOL_NAME = /^[A-Za-z0-9_.:-]{1,64}$/u;
export function buildPrompt(messages, options = {}) {
  if (messages.length === 0)
    throw promptError("messages 为空");
  const systems = [];
  const turns = [];
  for (const message of messages) {
    const text = textOfContent(message.content).trim();
    if (message.role === "system" || message.role === "developer") {
      if (text)
        systems.push(text);
      continue;
    }
    if (message.role === "user") {
      if (text)
        turns.push({ role: "user", text });
      continue;
    }
    if (message.role === "assistant") {
      const calls = (message.toolCalls ?? []).filter((call) => SAFE_TOOL_NAME.test(call.name));
      const suffix = calls.length > 0 ? ` [调用工具: ${calls.map((call) => call.name).join(", ")}]` : "";
      if (text || suffix) {
        turns.push({
          role: "assistant",
          text: `${text}${suffix}`.trim(),
          ...calls.length > 0 ? { toolCalls: calls } : {}
        });
      }
      continue;
    }
    if (message.role === "tool") {
      turns.push({
        role: "tool",
        name: message.name ?? "tool",
        ...message.toolCallId ? { toolCallId: message.toolCallId } : {},
        text: text || "(无输出)"
      });
    }
  }
  if (turns.length === 0)
    throw promptError("messages 里没有 user/assistant 内容");
  const toolInstruction = options.toolInstruction ?? "";
  const trimmedInstruction = toolInstruction.trim();
  if (turns.length === 1 && turns[0]?.role === "user" && systems.length === 0 && !trimmedInstruction) {
    if (turns[0].text.length > PROMPT_CHAR_LIMIT) {
      throw promptError(`提示词超过 ${PROMPT_CHAR_LIMIT} 字符上限，请缩短对话历史后重试`);
    }
    return turns[0].text;
  }
  const nonce = String(options.nonce ?? "").trim();
  if (!nonce)
    throw promptError("缺少 prompt nonce");
  const tag = (label) => `<<<CAPY:${nonce}:${label}>>>`;
  const blocks = [];
  if (systems.length > 0) {
    blocks.push(`${tag("SYSTEM")}
${escapeForPrompt(systems.join(`

`))}`);
  }
  blocks.push(tag("CONVERSATION"));
  for (const turn of turns) {
    if (turn.role === "tool") {
      const name = SAFE_TOOL_NAME.test(turn.name ?? "") ? String(turn.name) : "tool";
      const callId = turn.toolCallId && SAFE_TOOL_NAME.test(turn.toolCallId) ? ` call_id=${turn.toolCallId}` : "";
      blocks.push(`${tag(`TOOL name=${name}${callId}`)}
${escapeForPrompt(turn.text)}`);
      continue;
    }
    blocks.push(`${tag(turn.role === "assistant" ? "ASSISTANT" : "USER")}
${escapeForPrompt(turn.text)}`);
    if (turn.role === "assistant" && turn.toolCalls && turn.toolCalls.length > 0) {
      blocks.push(`${tag("TOOL-CALLS")}
${escapeForPrompt(JSON.stringify(turn.toolCalls.map((call) => ({ id: call.id, name: call.name, arguments: call.arguments }))))}`);
    }
  }
  blocks.push(tag("END-CONVERSATION"));
  const last = turns[turns.length - 1];
  blocks.push(last?.role === "assistant" ? "Continue the last assistant message." : "Reply to the last user message.");
  if (trimmedInstruction)
    blocks.push(escapeForPrompt(toolInstruction));
  const prompt = blocks.join(`

`);
  if (prompt.length > PROMPT_CHAR_LIMIT) {
    throw promptError(`提示词超过 ${PROMPT_CHAR_LIMIT} 字符上限，请缩短对话历史后重试`);
  }
  return prompt;
}
export function escapeForPrompt(text) {
  return text.replaceAll("<<<CAPY:", "<<<CAPY-ESCAPED:");
}
function promptError(message) {
  return new CapyError("invalid_request", message);
}
