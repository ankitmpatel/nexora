import { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { AIMessage, type BaseMessage } from "@langchain/core/messages";
import type { ChatResult } from "@langchain/core/outputs";

/** Scripted chat model: returns queued responses (or a function of the input) and records calls. */
export class ScriptedChatModel extends BaseChatModel {
  calls: BaseMessage[][] = [];
  constructor(private script: (AIMessage | ((msgs: BaseMessage[]) => AIMessage))[]) {
    super({});
  }
  _llmType() {
    return "scripted";
  }
  bindTools() {
    return this as unknown as ReturnType<BaseChatModel["bindTools"] & object>;
  }
  async _generate(messages: BaseMessage[]): Promise<ChatResult> {
    this.calls.push(messages);
    const next = this.script.length > 1 ? this.script.shift()! : this.script[0];
    const msg = typeof next === "function" ? next(messages) : next;
    return { generations: [{ message: msg, text: typeof msg.content === "string" ? msg.content : "" }] };
  }
}
