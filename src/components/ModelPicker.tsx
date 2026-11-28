"use client";

import { useId } from "react";
import { Input, Label, Select } from "./ui";
import { MODEL_SUGGESTIONS, PROVIDERS } from "@/lib/llm/models";
import type { ProviderId } from "@/engine/types";

/** Provider + model inputs. With allowDefault, empty values mean "use the agent default". */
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
  const suggestions = provider ? MODEL_SUGGESTIONS[provider as ProviderId] ?? [] : [];
  return (
    <div className="grid grid-cols-2 gap-2">
      <div>
        <Label>Provider</Label>
        <Select
          value={provider}
          onChange={(e) => {
            const p = e.target.value;
            onChange(p, p ? MODEL_SUGGESTIONS[p as ProviderId]?.[0] ?? "" : "");
          }}
        >
          {allowDefault && <option value="">Agent default</option>}
          {PROVIDERS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </Select>
      </div>
      <div>
        <Label>Model</Label>
        <Input
          list={listId}
          value={model}
          disabled={allowDefault && !provider}
          placeholder={allowDefault && !provider ? "Agent default" : "model id"}
          onChange={(e) => onChange(provider, e.target.value)}
          className="font-mono text-xs"
        />
        <datalist id={listId}>
          {suggestions.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
      </div>
    </div>
  );
}
