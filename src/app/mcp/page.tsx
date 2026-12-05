import { listMcpServers, publicServer } from "@/lib/mcp";
import { PageHeader } from "@/components/PageHeader";
import { McpView } from "@/components/mcp/McpView";
import { requireUser } from "@/lib/auth/dal";

export const dynamic = "force-dynamic";

export default async function McpPage() {
  const user = await requireUser();
  return (
    <>
      <PageHeader
        title="MCP servers"
        description="Connect Model Context Protocol servers, then select them in an Agent node to give it their tools. stdio servers run as local processes with your user's permissions."
      />
      <McpView initial={listMcpServers().map(publicServer)} canManage={user.role === "admin"} />
    </>
  );
}
