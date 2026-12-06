import { EventEmitter } from "node:events";
import type { RunEvent } from "./types";

interface RunChannel {
  events: RunEvent[];
  emitter: EventEmitter;
  done: boolean;
  controller: AbortController;
}

// Survive dev hot reloads.
const g = globalThis as unknown as { __runBus?: Map<string, RunChannel> };
const channels: Map<string, RunChannel> = g.__runBus ?? (g.__runBus = new Map());

const RETAIN_MS = 10 * 60 * 1000;

export function openChannel(runId: string): RunChannel {
  const ch: RunChannel = { events: [], emitter: new EventEmitter(), done: false, controller: new AbortController() };
  ch.emitter.setMaxListeners(100);
  channels.set(runId, ch);
  return ch;
}

export function emit(runId: string, event: RunEvent) {
  const ch = channels.get(runId);
  if (!ch) return;
  // Coalesce token events in the replay buffer to keep it small.
  const last = ch.events[ch.events.length - 1];
  if (event.type === "token" && last?.type === "token" && last.nodeId === event.nodeId) {
    ch.events[ch.events.length - 1] = { ...last, text: last.text + event.text };
  } else {
    ch.events.push(event);
  }
  ch.emitter.emit("event", event);
  // A paused run ends its stream too; resuming opens a new channel for the same run id.
  if (event.type === "run_finished" || event.type === "run_waiting") {
    ch.done = true;
    setTimeout(() => channels.get(runId) === ch && channels.delete(runId), RETAIN_MS).unref?.();
  }
}

/** Replay buffered events then stream new ones. Returns null if the run isn't in memory. */
export function subscribe(runId: string, onEvent: (e: RunEvent) => void): (() => void) | null {
  const ch = channels.get(runId);
  if (!ch) return null;
  for (const e of ch.events) onEvent(e);
  if (ch.done) return () => {};
  ch.emitter.on("event", onEvent);
  return () => ch.emitter.off("event", onEvent);
}

export function cancelRun(runId: string): boolean {
  const ch = channels.get(runId);
  if (!ch || ch.done) return false;
  ch.controller.abort(new Error("Run cancelled"));
  return true;
}

export function getSignal(runId: string): AbortSignal | undefined {
  return channels.get(runId)?.controller.signal;
}
