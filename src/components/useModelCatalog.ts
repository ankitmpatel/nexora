"use client";

import { useEffect, useSyncExternalStore } from "react";
import type { ModelCatalog } from "@/lib/llm/models";
import { api } from "./ui";

// One copy of /api/models shared by every picker on the page.
let current: ModelCatalog | null = null;
let fetchedAt = 0;
let inflight: Promise<ModelCatalog> | null = null;
const listeners = new Set<() => void>();
const STALE_MS = 30_000;

export function setModelCatalog(c: ModelCatalog) {
  current = c;
  fetchedAt = Date.now();
  listeners.forEach((l) => l());
}

export function loadModelCatalog(force = false): Promise<ModelCatalog> {
  if (!force && current && Date.now() - fetchedAt < STALE_MS) return Promise.resolve(current);
  inflight ??= api<ModelCatalog>("/api/models")
    .then((c) => (setModelCatalog(c), c))
    .finally(() => (inflight = null));
  return inflight;
}

const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));

/** The model catalog, or null while it loads. Refetched when stale and when the tab regains focus. */
export function useModelCatalog(initial?: ModelCatalog): ModelCatalog | null {
  const catalog = useSyncExternalStore(
    subscribe,
    () => current ?? initial ?? null,
    () => initial ?? null,
  );
  useEffect(() => {
    if (initial && !current) setModelCatalog(initial);
    loadModelCatalog().catch(() => {});
    const onFocus = () => loadModelCatalog().catch(() => {});
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `initial` only seeds the shared copy once
  }, []);
  return catalog;
}
