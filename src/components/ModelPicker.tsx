"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { List, PencilLine } from "lucide-react";
import { Input, Label, Select, cn } from "./ui";
import { MODEL_SUGGESTIONS, PROVIDERS, type ModelCatalog } from "@/lib/llm/models";
import type { ProviderId } from "@/engine/types";
import { useModelCatalog } from "./useModelCatalog";

const OTHER = "\u0000other";

/** Enabled models for a provider, from the catalog (or the built-in suggestions before it loads). */
function enabledModels(catalog: ModelCatalog | null, provider: string): { model: string; label: string }[] {
  if (!provider) return [];
  if (!catalog) return (MODEL_SUGGESTIONS[provider as ProviderId] ?? []).map((model) => ({ model, label: "" }));
  return catalog.models.filter((m) => m.provider === provider && m.enabled);
}

/**
 * Provider + model inputs. The model list holds the models enabled in Settings → Models & providers;
 * "Other…" accepts any id. With allowDefault, empty values mean "use the agent default".
 */
export function ModelPicker({
  provider,
  model,
  onChange,
  allowDefault,
}: {
  provider: string;
  model: string;
  onChange: (provider: string, model: string) => void;
  allowDefault?: boolean;
}) {
  const listId = useId();
  const catalog = useModelCatalog();
  const [typing, setTyping] = useState(false);
  const options = enabledModels(catalog, provider);
  const listed = options.some((o) => o.model === model);
  const status = catalog?.providers.find((p) => p.id === provider);
  const entry = catalog?.models.find((m) => m.provider === provider && m.model === model);
  // Free text when asked for, or when there's nothing to choose from.
  const freeText = typing || (Boolean(provider) && options.length === 0);

  const pickProvider = (p: string) => {
    setTyping(false);
    onChange(p, p ? (enabledModels(catalog, p)[0]?.model ?? "") : "");
  };

  let warning: { tone: "danger" | "warning"; text: string } | null = null;
  if (status && !status.enabled) warning = { tone: "danger", text: `${status.label} is turned off, so runs using it will fail.` };
  else if (status && !status.configured) warning = { tone: "warning", text: `${status.label} has no API key yet.` };
  else if (catalog && provider && model && !entry?.enabled) warning = { tone: "warning", text: `"${model}" isn't one of your enabled ${status?.label ?? ""} models.` };
  else if (catalog && provider && options.length === 0) warning = { tone: "warning", text: `No ${status?.label ?? ""} models are enabled yet.` };

  return (
    <div className="space-y-1">
      <div className="grid grid-cols-2 gap-2">
        <div>
          <Label>Provider</Label>
          <Select value={provider} onChange={(e) => pickProvider(e.target.value)}>
            {allowDefault && <option value="">Agent default</option>}
            {PROVIDERS.map((p) => {
              const s = catalog?.providers.find((x) => x.id === p.id);
              const note = s && !s.enabled ? " (off)" : s && !s.configured ? " (not set up)" : "";
              return (
                <option key={p.id} value={p.id}>
                  {p.label}
                  {note}
                </option>
              );
            })}
          </Select>
        </div>
        <div>
          <Label
            hint={
              provider && options.length > 0 ? (
                <button
                  type="button"
                  className="inline-flex items-center gap-0.5 text-[11px] text-muted hover:text-fg"
                  onClick={() => {
                    if (typing && !listed) onChange(provider, options[0].model);
                    setTyping(!typing);
                  }}
                  title={typing ? "Choose from enabled models" : "Type any model id"}
                >
                  {typing ? <List size={11} /> : <PencilLine size={11} />}
                  {typing ? "List" : "Type id"}
                </button>
              ) : undefined
            }
          >
            Model
          </Label>
          {freeText || (allowDefault && !provider) ? (
            <>
              <Input
                list={listId}
                value={model}
                disabled={allowDefault && !provider}
                placeholder={allowDefault && !provider ? "Agent default" : "model id"}
                onChange={(e) => onChange(provider, e.target.value)}
                className="font-mono text-xs"
              />
              <datalist id={listId}>
                {(catalog?.models.filter((m) => m.provider === provider && m.inCatalog) ?? options).map((m) => (
                  <option key={m.model} value={m.model} />
                ))}
              </datalist>
            </>
          ) : (
            <Select
              value={listed ? model : model ? `\u0000current` : ""}
              onChange={(e) => (e.target.value === OTHER ? setTyping(true) : onChange(provider, e.target.value))}
              className="font-mono text-xs"
            >
              {!listed && <option value={`\u0000current`}>{model ? `${model} (not enabled)` : "Choose a model"}</option>}
              {options.map((o) => (
                <option key={o.model} value={o.model}>
                  {o.model}
                  {o.label ? ` · ${o.label}` : ""}
                </option>
              ))}
              <option value={OTHER}>Other model id…</option>
            </Select>
          )}
        </div>
      </div>
      {warning && (
        <p className={cn("text-[11px]", warning.tone === "danger" ? "text-danger" : "text-warning")}>
          {warning.text}{" "}
          <Link href={`/settings?tab=models#provider-${provider}`} target="_blank" className="underline underline-offset-2 hover:text-fg">
            Manage in Settings
          </Link>
        </p>
      )}
    </div>
  );
}
