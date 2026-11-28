import { listKnowledgeBases } from "@/lib/rag/kb";
import { getSetting } from "@/lib/settings";
import { PageHeader } from "@/components/PageHeader";
import { KnowledgeView } from "@/components/knowledge/KnowledgeView";

export const dynamic = "force-dynamic";

export default function KnowledgePage() {
  return (
    <>
      <PageHeader title="Knowledge bases" description="Documents are chunked, embedded, and stored in SQLite. Use them with the Retrieve node or the agent's knowledge base search tool." />
      <KnowledgeView
        initial={listKnowledgeBases()}
        defaults={{ provider: getSetting("embedding_provider") ?? "openai", model: getSetting("embedding_model") ?? "text-embedding-3-small" }}
      />
    </>
  );
}
