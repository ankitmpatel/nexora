"use client";

import { useSyncExternalStore } from "react";
import { timeAgo } from "./ui";

/*
 * Times depend on the clock and on the reader's locale and time zone, none of which the server
 * shares with the browser. So the server render (and hydration) shows a fixed ISO date, and the
 * browser switches to its own format right after hydrating, then keeps relative times fresh.
 */

const TICK_MS = 30_000;
const subscribe = (onChange: () => void) => {
  const t = setInterval(onChange, TICK_MS);
  return () => clearInterval(t);
};
/** Changes every 30 s, so relative times re-render. Never 0 in the browser. */
const clientTick = () => Math.floor(Date.now() / TICK_MS);
/** 0: rendering on the server, or hydrating. */
const serverTick = () => 0;

const useHydrated = () =>
  useSyncExternalStore(subscribe, clientTick, serverTick) !== 0;

const iso = (ts: number) => new Date(ts).toISOString();

/** "5m ago", "3h ago", or a date; the full local time on hover. */
export function TimeAgo({
  ts,
  empty = "—",
}: {
  ts: number | null | undefined;
  empty?: string;
}) {
  const hydrated = useHydrated();
  if (!ts) return <>{empty}</>;
  return (
    <time
      dateTime={iso(ts)}
      title={hydrated ? new Date(ts).toLocaleString() : undefined}
    >
      {hydrated ? timeAgo(ts) : iso(ts).slice(0, 10)}
    </time>
  );
}

/** A date ("date") or date and time ("datetime", the default) in the reader's locale and time zone. */
export function LocalTime({
  ts,
  format = "datetime",
}: {
  ts: number;
  format?: "date" | "datetime";
}) {
  const hydrated = useHydrated();
  const d = new Date(ts);
  const text = hydrated
    ? format === "date"
      ? d.toLocaleDateString()
      : d.toLocaleString()
    : format === "date"
      ? iso(ts).slice(0, 10)
      : `${iso(ts).slice(0, 16).replace("T", " ")} UTC`;
  return <time dateTime={iso(ts)}>{text}</time>;
}
