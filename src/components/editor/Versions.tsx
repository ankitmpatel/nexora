"use client";

import { useEffect, useState } from "react";
import { Loader2, RotateCcw, GitCompare } from "lucide-react";
import { diffGraphs, summarizeDiff, type GraphDiff } from "@/engine/diff";
import type { GraphIssue } from "@/engine/validate";
import type { WorkflowGraph } from "@/engine/types";
import { Badge, Button, Input, Label, Modal, api, cn, type ApiError } from "@/components/ui";
import { TimeAgo } from "@/components/Time";
import { toGraph, useEditor, type DraftState } from "./store";

/** What the workflow endpoints return after a change (editorView in lib/repo). */
export interface EditorView {
  graph: WorkflowGraph;
  issues: GraphIssue[];
  draft: DraftState;
}

interface VersionRow {
  version: number;
  note: string;
  publishedBy: string | null;
  createdAt: number;
  runCount: number;
  /** Since the version before it; null when that one isn't kept. */
  changes: string | null;
}

/** Turn a refused change into a save conflict when it's one; otherwise return the message to show. */
export function handleChangeError(e: unknown): string | null {
  const err = e as ApiError;
  const d = err.details as { code?: string; draftRevision?: number } | undefined;
  if (err.status === 409 && d?.code === "stale_draft" && typeof d.draftRevision === "number") {
    useEditor.getState().setConflict({ message: err.message, draftRevision: d.draftRevision });
    return null;
  }
  const issues = Array.isArray(err.details) ? (err.details as { message?: string }[]).map((i) => i.message).filter(Boolean) : [];
  return issues.length ? `${err.message} ${issues.join(" ")}` : err.message;
}

const published = (workflowId: string, version: number) => api<{ graph: WorkflowGraph }>(`/api/workflows/${workflowId}/versions/${version}`).then((v) => v.graph);

/** The steps a diff names, grouped. */
function DiffDetails({ diff, emptyText }: { diff: GraphDiff; emptyText: string }) {
  const groups: [string, string[]][] = [
    ["Added", diff.nodesAdded.map((n) => n.label)],
    ["Removed", diff.nodesRemoved.map((n) => n.label)],
    ["Changed", diff.nodesChanged.map((n) => `${n.label} (${n.fields.join(", ")})`)],
  ];
  const conns = [diff.edgesAdded && `${diff.edgesAdded} added`, diff.edgesRemoved && `${diff.edgesRemoved} removed`].filter(Boolean).join(", ");
  if (diff.same) return <p className="text-sm text-muted">{diff.layoutChanged ? "Only the layout differs: steps were moved." : emptyText}</p>;
  return (
    <dl className="grid grid-cols-[80px_1fr] gap-x-3 gap-y-1 text-sm">
      {groups
        .filter(([, items]) => items.length)
        .map(([title, items]) => (
          <div key={title} className="contents">
            <dt className="text-muted">{title}</dt>
            <dd className="min-w-0 break-words">{items.join(", ")}</dd>
          </div>
        ))}
      {conns && (
        <>
          <dt className="text-muted">Connections</dt>
          <dd>{conns}</dd>
        </>
      )}
      {diff.layoutChanged && (
        <>
          <dt className="text-muted">Layout</dt>
          <dd>Steps were moved</dd>
        </>
      )}
    </dl>
  );
}

/** Confirm what's about to go live, with an optional note, and publish it. */
export function PublishDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  // Mounted only while open, so every opening starts fresh.
  return open ? <PublishBody onClose={onClose} /> : null;
}

function PublishBody({ onClose }: { onClose: () => void }) {
  const [diff, setDiff] = useState<GraphDiff | null>(null);
  const [compareError, setCompareError] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const s = useEditor.getState();
    published(s.meta.id, s.draft.version)
      .then((g) => setDiff(diffGraphs(g, toGraph(s.nodes, s.edges))))
      .catch(() => setCompareError(`v${s.draft.version} isn't kept, so there's nothing to compare with.`));
  }, []);

  const publish = async () => {
    const s = useEditor.getState();
    setBusy(true);
    setError(null);
    try {
      const res = await api<EditorView>(`/api/workflows/${s.meta.id}/publish`, { method: "POST", json: { baseRevision: s.draft.draftRevision, note } });
      s.setDraftState(res.draft);
      s.setSaveState({ issues: res.issues });
      onClose();
    } catch (e) {
      const msg = handleChangeError(e);
      if (msg === null) onClose();
      else setError(msg);
    } finally {
      setBusy(false);
    }
  };

  const version = useEditor((s) => s.draft.version);
  return (
    <Modal
      open
      onClose={onClose}
      title={`Publish as v${version + 1}`}
      wide
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={publish} disabled={busy}>
            {busy && <Loader2 size={13} className="animate-spin" />} Publish v{version + 1}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-sm text-muted">Triggers, the run API and other workflows will use v{version + 1} from now on. Runs already going keep the version they started on.</p>
        <div>
          <Label>Changes since v{version}</Label>
          {diff ? <DiffDetails diff={diff} emptyText="No changes." /> : compareError ? <p className="text-sm text-muted">{compareError}</p> : <Loader2 size={14} className="animate-spin text-muted" />}
        </div>
        <div>
          <Label hint="optional">Note</Label>
          <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="What changed and why" onKeyDown={(e) => e.key === "Enter" && !busy && void publish()} autoFocus />
        </div>
        {error && <p className="text-sm text-danger">{error}</p>}
      </div>
    </Modal>
  );
}

/** Every published version: compare one with the canvas, restore one into the draft, or discard the draft. */
export function VersionsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return open ? <VersionsBody onClose={onClose} /> : null;
}

function VersionsBody({ onClose }: { onClose: () => void }) {
  const [rows, setRows] = useState<VersionRow[] | null>(null);
  const [comparing, setComparing] = useState<{ version: number; diff: GraphDiff | null } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const workflowId = useEditor((s) => s.meta.id);
  const draft = useEditor((s) => s.draft);
  // A change made while an edit is still being saved would be refused as stale.
  const settling = useEditor((s) => s.dirty || s.saving || !!s.conflict);

  useEffect(() => {
    api<VersionRow[]>(`/api/workflows/${workflowId}/versions`)
      .then(setRows)
      .catch((e) => setError((e as Error).message));
  }, [workflowId, draft.version]);

  const compare = async (version: number) => {
    if (comparing?.version === version) return setComparing(null);
    setComparing({ version, diff: null });
    const s = useEditor.getState();
    try {
      const g = await published(workflowId, version);
      setComparing({ version, diff: diffGraphs(g, toGraph(s.nodes, s.edges)) });
    } catch (e) {
      setComparing(null);
      setError((e as Error).message);
    }
  };

  /** Restore a version or discard the draft; both replace the canvas with what the server sends back. */
  const change = async (key: string, req: () => Promise<EditorView>) => {
    setBusy(key);
    setError(null);
    try {
      const res = await req();
      useEditor.getState().loadGraph(res.graph, res.issues, res.draft);
      onClose();
    } catch (e) {
      const msg = handleChangeError(e);
      if (msg === null) onClose();
      else setError(msg);
    } finally {
      setBusy(null);
    }
  };

  const restore = (version: number) =>
    change(`restore-${version}`, () =>
      api<EditorView>(`/api/workflows/${workflowId}/versions/${version}/restore`, { method: "POST", json: { baseRevision: useEditor.getState().draft.draftRevision } }),
    );

  const discard = () => {
    if (!confirmDiscard) return setConfirmDiscard(true);
    void change("discard", () => api<EditorView>(`/api/workflows/${workflowId}/draft?baseRevision=${useEditor.getState().draft.draftRevision}`, { method: "DELETE" }));
  };

  return (
    <Modal open onClose={onClose} title="Version history" wide>
      <div className="space-y-3">
        <p className="text-sm text-muted">
          {draft.hasDraft ? (
            <>
              You have unpublished changes. Triggers, the run API and other workflows still run <b className="text-fg">v{draft.version}</b>.
            </>
          ) : (
            <>
              <b className="text-fg">v{draft.version}</b> is live, and the canvas matches it.
            </>
          )}{" "}
          Restoring a version copies it into your draft; it goes live when you publish.
        </p>
        {draft.hasDraft && (
          <div className="flex items-center gap-2">
            <Button size="sm" variant="danger" onClick={discard} disabled={settling || busy !== null}>
              {busy === "discard" ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />}
              {confirmDiscard ? `Click again to go back to v${draft.version}` : "Discard unpublished changes"}
            </Button>
            {confirmDiscard && (
              <button className="text-xs text-muted hover:text-fg" onClick={() => setConfirmDiscard(false)}>
                Keep them
              </button>
            )}
          </div>
        )}
        {error && <p className="text-sm text-danger">{error}</p>}
        {!rows && !error && <Loader2 size={14} className="animate-spin text-muted" />}
        {rows && (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {rows.map((v) => {
              const live = v.version === draft.version;
              return (
                <li key={v.version} className="px-3 py-2">
                  <div className="flex items-center gap-2 text-sm">
                    <span className="w-10 font-mono font-medium">v{v.version}</span>
                    {live && <Badge tone="success">live</Badge>}
                    <span className="min-w-0 flex-1 truncate" title={v.note || undefined}>
                      {v.note || <span className="text-muted">{v.changes ?? "No note"}</span>}
                    </span>
                    <span className="shrink-0 text-xs text-muted">
                      {v.runCount} run{v.runCount === 1 ? "" : "s"} · {v.publishedBy ?? "app"} · <TimeAgo ts={v.createdAt} />
                    </span>
                  </div>
                  {v.note && v.changes && <div className="ml-12 text-xs text-muted">{v.changes}</div>}
                  <div className="mt-1 ml-12 flex gap-1">
                    <Button size="sm" variant="ghost" onClick={() => void compare(v.version)} className={cn(comparing?.version === v.version && "bg-surface-2")}>
                      <GitCompare size={12} /> Compare with canvas
                    </Button>
                    {!(live && !draft.hasDraft) && (
                      <Button size="sm" variant="ghost" onClick={() => void restore(v.version)} disabled={settling || busy !== null}>
                        {busy === `restore-${v.version}` ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />} Restore to draft
                      </Button>
                    )}
                  </div>
                  {comparing?.version === v.version && (
                    <div className="mt-2 ml-12 rounded-lg bg-surface-2 p-3">
                      {comparing.diff ? (
                        <>
                          <div className="mb-1 text-xs font-medium text-muted">From v{v.version} to the canvas: {summarizeDiff(comparing.diff)}</div>
                          <DiffDetails diff={comparing.diff} emptyText="The canvas is the same as this version." />
                        </>
                      ) : (
                        <Loader2 size={14} className="animate-spin text-muted" />
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Modal>
  );
}
