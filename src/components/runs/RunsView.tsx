"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Activity, CornerDownRight, Loader2, RefreshCw, Search } from "lucide-react";
import type { RunListRow } from "@/lib/runs";
import { RUN_STATUSES, RUN_TRIGGERS, runFiltersQuery, type RunFilters, type RunPeriod, type RunStatus } from "@/lib/runFilters";
import { Badge, Button, Card, EmptyState, Input, Select, StatusDot, Toggle, api, cn, duration, formatTokens, formatUsd } from "@/components/ui";
import { TimeAgo } from "@/components/Time";

export interface RunsPage {
  runs: RunListRow[];
  nextCursor: string | null;
  counts: Record<RunStatus, number>;
}

interface Options {
  agents: { id: string; name: string }[];
  workflows: { id: string; name: string; agentId: string }[];
}

const PERIODS: { value: RunPeriod; label: string }[] = [
  { value: "24h", label: "Last 24 hours" },
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "all", label: "All time" },
];

const DEFAULTS: RunFilters = { period: "all", subRuns: false };
const isFiltered = (f: RunFilters) => runFiltersQuery(f) !== "";

export function RunsView({ initial, initialFilters, options }: { initial: RunsPage; initialFilters: RunFilters; options: Options }) {
  const [filters, setFilters] = useState(initialFilters);
  const [search, setSearch] = useState(initialFilters.q ?? "");
  const [data, setData] = useState(initial);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Only the newest request may update the list (filters can change faster than responses arrive).
  const requestId = useRef(0);
  const first = useRef(true);
  const pages = useRef(1);

  const load = async (f: RunFilters, opts: { quiet?: boolean } = {}) => {
    const id = ++requestId.current;
    if (!opts.quiet) setLoading(true);
    try {
      const res = await api<RunsPage>(`/api/runs?${runFiltersQuery(f)}`);
      if (id !== requestId.current) return;
      setData(res);
      pages.current = 1;
      setError(null);
    } catch (e) {
      if (id === requestId.current) setError((e as Error).message);
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  };

  // Filters live in the URL, so a filtered view can be shared or reloaded.
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const q = runFiltersQuery(filters);
    window.history.replaceState(null, "", q ? `/runs?${q}` : "/runs");
    void load(filters);
  }, [filters]);

  // Typing in the search box filters after a short pause.
  useEffect(() => {
    const t = setTimeout(() => setFilters((f) => ((f.q ?? "") === search.trim() ? f : { ...f, q: search.trim() || undefined })), 300);
    return () => clearTimeout(t);
  }, [search]);

  // While something on the first page is running, keep it fresh. Extra loaded pages aren't refreshed.
  const active = data.runs.some((r) => r.status === "running" || r.status === "queued");
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => {
      if (document.visibilityState === "visible" && pages.current === 1) void load(filters, { quiet: true });
    }, 5000);
    return () => clearInterval(t);
  }, [active, filters]);

  const loadMore = async () => {
    if (!data.nextCursor) return;
    const id = requestId.current;
    setLoadingMore(true);
    try {
      const res = await api<RunsPage>(`/api/runs?${runFiltersQuery(filters)}&cursor=${encodeURIComponent(data.nextCursor)}`);
      if (id !== requestId.current) return;
      pages.current++;
      setData((d) => ({ ...res, runs: [...d.runs, ...res.runs] }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoadingMore(false);
    }
  };

  const set = (patch: Partial<RunFilters>) => setFilters((f) => ({ ...f, ...patch }));
  const total = RUN_STATUSES.reduce((n, s) => n + data.counts[s], 0);
  const workflows = filters.agentId ? options.workflows.filter((w) => w.agentId === filters.agentId) : options.workflows;
  const agentName = (id: string) => options.agents.find((a) => a.id === id)?.name;
  const showAgent = options.agents.length > 1 && !filters.agentId;

  return (
    <div className="mx-auto max-w-6xl space-y-4 px-6 py-6">
      <div className="flex flex-wrap items-center gap-1 border-b border-border" role="tablist" aria-label="Status">
        {([undefined, ...RUN_STATUSES] as (RunStatus | undefined)[]).map((s) => {
          const n = s ? data.counts[s] : total;
          const selected = filters.status === s;
          if (s && !n && !selected) return null;
          return (
            <button
              key={s ?? "all"}
              role="tab"
              aria-selected={selected}
              onClick={() => set({ status: s })}
              className={cn("-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm capitalize", selected ? "border-accent font-medium text-fg" : "border-transparent text-muted hover:text-fg")}
            >
              {s && <StatusDot status={s} />}
              {s ?? "All"}
              <span className="text-xs text-muted">{n.toLocaleString()}</span>
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-64">
          <Search size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Run id, workflow or error" className="h-8 pl-8" aria-label="Search runs" />
        </div>
        {options.agents.length > 1 && (
          <Select value={filters.agentId ?? ""} onChange={(e) => set({ agentId: e.target.value || undefined, workflowId: undefined })} className="w-auto" aria-label="Agent">
            <option value="">All agents</option>
            {options.agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>
        )}
        <Select value={filters.workflowId ?? ""} onChange={(e) => set({ workflowId: e.target.value || undefined })} className="w-auto max-w-56" aria-label="Workflow">
          <option value="">All workflows</option>
          {workflows.map((w) => (
            <option key={w.id} value={w.id}>
              {showAgent ? `${agentName(w.agentId)} / ${w.name}` : w.name}
            </option>
          ))}
        </Select>
        <Select value={filters.trigger ?? ""} onChange={(e) => set({ trigger: (e.target.value || undefined) as RunFilters["trigger"] })} className="w-auto" aria-label="Trigger">
          <option value="">All triggers</option>
          {RUN_TRIGGERS.map((t) => (
            <option key={t} value={t}>
              {t === "poll" ? "feed" : t === "workflow" ? "another workflow" : t}
            </option>
          ))}
        </Select>
        <Select value={filters.period} onChange={(e) => set({ period: e.target.value as RunPeriod })} className="w-auto" aria-label="Period">
          {PERIODS.map((p) => (
            <option key={p.value} value={p.value}>
              {p.label}
            </option>
          ))}
        </Select>
        <Toggle checked={filters.subRuns} onChange={(v) => set({ subRuns: v })} label={<span className="text-xs text-muted">Sub-runs</span>} />
        <div className="ml-auto flex items-center gap-2">
          {isFiltered(filters) && (
            <button
              className="text-xs text-muted hover:text-fg"
              onClick={() => {
                setSearch("");
                setFilters(DEFAULTS);
              }}
            >
              Clear filters
            </button>
          )}
          <Button size="sm" variant="ghost" onClick={() => void load(filters)} aria-label="Refresh">
            <RefreshCw size={13} className={cn(loading && "animate-spin")} />
          </Button>
        </div>
      </div>

      {error && <p className="text-sm text-danger">{error}</p>}

      {data.runs.length === 0 ? (
        <EmptyState icon={<Activity size={22} />} title={isFiltered(filters) ? "No runs match these filters" : "No runs yet"}>
          {isFiltered(filters) ? "Try a longer period, or clear the filters." : "Runs from the editor, the API, webhooks, schedules and other workflows show up here."}
        </EmptyState>
      ) : (
        <Card className={cn("overflow-hidden transition-opacity", loading && "opacity-60")}>
          <div className="grid grid-cols-[110px_minmax(0,1fr)_96px_56px_80px_64px_72px_72px] gap-3 border-b border-border px-4 py-2 text-[11px] font-medium tracking-wide text-muted uppercase">
            <span>Status</span>
            <span>Workflow</span>
            <span>Trigger</span>
            <span>Version</span>
            <span>Started</span>
            <span className="text-right">Duration</span>
            <span className="text-right">Tokens</span>
            <span className="text-right">Cost</span>
          </div>
          {data.runs.map((r) => (
            <Link
              key={r.id}
              href={`/runs/${r.id}`}
              className="grid grid-cols-[110px_minmax(0,1fr)_96px_56px_80px_64px_72px_72px] items-center gap-3 border-b border-border px-4 py-2 text-sm last:border-b-0 hover:bg-surface-2"
            >
              <span className="flex items-center gap-2 capitalize">
                <StatusDot status={r.status} /> {r.status}
              </span>
              <span className="min-w-0">
                <span className="flex items-center gap-1.5">
                  {r.parentRunId && <CornerDownRight size={12} className="shrink-0 text-muted" aria-label="Sub-run" />}
                  <span className="truncate font-medium">{r.workflowName}</span>
                  {showAgent && <span className="truncate text-xs text-muted">{r.agentName}</span>}
                </span>
                {r.error && (
                  <span className="block truncate text-xs text-danger" title={r.error}>
                    {r.error}
                  </span>
                )}
              </span>
              <span>
                <Badge>{r.trigger === "poll" ? "feed" : r.trigger}</Badge>
              </span>
              <span className="font-mono text-xs text-muted">{r.isDraft ? "draft" : r.workflowVersion ? `v${r.workflowVersion}` : ""}</span>
              <span className="text-xs text-muted">
                <TimeAgo ts={r.startedAt} />
              </span>
              <span className="text-right text-xs text-muted">{r.finishedAt ? duration(r.startedAt, r.finishedAt) : ""}</span>
              <span className="text-right text-xs text-muted">{r.llmCalls ? formatTokens(r.inputTokens + r.outputTokens) : ""}</span>
              <span className="text-right text-xs">{r.llmCalls ? formatUsd(r.costUsd, r.costIncomplete) : ""}</span>
            </Link>
          ))}
        </Card>
      )}

      {data.nextCursor && (
        <div className="flex justify-center">
          <Button size="sm" onClick={() => void loadMore()} disabled={loadingMore}>
            {loadingMore && <Loader2 size={13} className="animate-spin" />} Load more
          </Button>
        </div>
      )}
    </div>
  );
}
