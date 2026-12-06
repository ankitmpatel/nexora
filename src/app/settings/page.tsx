import { getPublicSettings } from "@/lib/settings";
import { getCatalog } from "@/lib/llm/catalog";
import { PageHeader } from "@/components/PageHeader";
import { SettingsForm } from "@/components/SettingsForm";
import { SecuritySettings } from "@/components/settings/SecuritySettings";
import { getAuthConfig, getPublicAuthConfig } from "@/lib/auth/config";
import { listUsers } from "@/lib/auth/users";
import { listApiKeys } from "@/lib/auth/apiKeys";
import { listAgents, listWorkflows } from "@/lib/repo";
import { requireUser } from "@/lib/auth/dal";
import { listEmailAccounts } from "@/lib/emailAccounts";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const me = await requireUser();
  const agentNames = new Map(listAgents().map((a) => [a.id, a.name]));
  const workflows = listWorkflows().map((w) => ({ id: w.id, name: w.name, agentName: agentNames.get(w.agentId) ?? "" }));
  return (
    <>
      <PageHeader
        title="Settings"
        description="Model providers, which models workflows can use, embeddings, and security. Stored locally in data/app.db; environment variables are used as fallbacks."
      />
      <div className="mx-auto max-w-3xl px-6 py-6">
        <SettingsForm initial={getPublicSettings()} initialCatalog={getCatalog()} emailAccounts={me.role === "admin" ? listEmailAccounts() : undefined} />
        <div className="mt-8">
          <SecuritySettings
            me={me}
            minLength={getAuthConfig().passwordMinLength}
            apiKeys={listApiKeys(me.id)}
            workflows={workflows}
            users={me.role === "admin" ? listUsers() : undefined}
            config={me.role === "admin" ? getPublicAuthConfig() : undefined}
          />
        </div>
      </div>
    </>
  );
}
