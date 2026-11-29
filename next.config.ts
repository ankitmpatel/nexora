import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Local single-user app backed by SQLite: every page reads live data, so we
  // use plain dynamic rendering instead of Cache Components.
  serverExternalPackages: [
    "better-sqlite3",
    "@langchain/langgraph-checkpoint-sqlite",
    "quickjs-emscripten",
    "node-cron",
    "@langchain/mcp-adapters",
    "@modelcontextprotocol/client",
  ],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
