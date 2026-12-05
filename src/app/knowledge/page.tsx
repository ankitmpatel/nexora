import { listKnowledgeBases } from "@/lib/rag/kb";
import { getSetting } from "@/lib/settings";
import { PageHeader } from "@/components/PageHeader";
import { KnowledgeView } from "@/components/knowledge/KnowledgeView";
import { requireUser } from "@/lib/auth/dal";

export const dynamic = "force-dynamic";

export default async function KnowledgePage() {
  await requireUser();
  return (
    <>
      <PageHeader title="Knowledge bases" description="Documents are chunked, embedded, and stored in SQLite. Use them with the Retrieve node or the agent's knowledge base search tool." />
      <KnowledgeView
        initial={listKnowledgeBases()}
        defaults={{ provider: getSetting("embedding_provider") ?? "local", model: getSetting("embedding_model") ?? "lexical-v1" }}
      />
    </>
  );
}
