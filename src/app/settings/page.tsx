import { getPublicSettings } from "@/lib/settings";
import { getCatalog } from "@/lib/llm/catalog";
import { PageHeader } from "@/components/PageHeader";
import { SettingsView } from "@/components/settings/SettingsView";
import { getAuthConfig, getPublicAuthConfig } from "@/lib/auth/config";
import { listUsers } from "@/lib/auth/users";
import { listApiKeys } from "@/lib/auth/apiKeys";
import { listAgents, listWorkflows } from "@/lib/repo";
import { requireUser } from "@/lib/auth/dal";
import { listEmailAccounts } from "@/lib/emailAccounts";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const me = await requireUser();
  const admin = me.role === "admin";
  const agentNames = new Map(listAgents().map((a) => [a.id, a.name]));
  const workflows = listWorkflows().map((w) => ({ id: w.id, name: w.name, agentName: agentNames.get(w.agentId) ?? "" }));
  return (
    <>
      <PageHeader title="Settings" description="Stored locally in data/app.db. Environment variables are used as fallbacks." />
      <SettingsView
        settings={getPublicSettings()}
        catalog={getCatalog()}
        me={me}
        minLength={getAuthConfig().passwordMinLength}
        apiKeys={listApiKeys(me.id)}
        workflows={workflows}
        emailAccounts={admin ? listEmailAccounts() : undefined}
        users={admin ? listUsers() : undefined}
        config={admin ? getPublicAuthConfig() : undefined}
      />
    </>
  );
}
