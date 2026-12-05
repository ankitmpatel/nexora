"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { Button, Input, Label, Modal, Textarea, api } from "@/components/ui";
import { ModelPicker } from "@/components/ModelPicker";
import { DEFAULT_MODEL, DEFAULT_PROVIDER } from "@/lib/llm/models";
import { loadModelCatalog } from "@/components/useModelCatalog";

export function NewAgentButton() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [provider, setProvider] = useState<string>(DEFAULT_PROVIDER);
  const [model, setModel] = useState(DEFAULT_MODEL);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const create = async () => {
    setBusy(true);
    setError("");
    try {
      const agent = await api<{ id: string }>("/api/agents", { method: "POST", json: { name, description, defaultProvider: provider, defaultModel: model } });
      router.push(`/agents/${agent.id}`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <>
      <Button
        variant="primary"
        onClick={() => {
          setOpen(true);
          // Start from the default chosen in Settings → Models & providers.
          loadModelCatalog()
            .then((c) => (setProvider(c.defaults.provider), setModel(c.defaults.model)))
            .catch(() => {});
        }}
      >
        <Plus size={14} /> New agent
      </Button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="New agent"
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" disabled={!name.trim() || busy} onClick={create}>
              Create agent
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div>
            <Label>Name</Label>
            <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Customer support" onKeyDown={(e) => e.key === "Enter" && name.trim() && create()} />
          </div>
          <div>
            <Label>Description</Label>
            <Textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What does this agent do?" />
          </div>
          <ModelPicker provider={provider} model={model} onChange={(p, m) => (setProvider(p), setModel(m))} />
          {error && <p className="text-sm text-danger">{error}</p>}
        </div>
      </Modal>
    </>
  );
}
