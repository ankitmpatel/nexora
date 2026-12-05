import { getPublicSettings } from "@/lib/settings";
import { getCatalog } from "@/lib/llm/catalog";
import { PageHeader } from "@/components/PageHeader";
import { SettingsForm } from "@/components/SettingsForm";

export const dynamic = "force-dynamic";

export default function SettingsPage() {
  return (
    <>
      <PageHeader
        title="Settings"
        description="Model providers, which models workflows can use, and embeddings. Stored locally in data/app.db; environment variables are used as fallbacks."
      />
      <div className="mx-auto max-w-3xl px-6 py-6">
        <SettingsForm initial={getPublicSettings()} initialCatalog={getCatalog()} />
      </div>
    </>
  );
}
