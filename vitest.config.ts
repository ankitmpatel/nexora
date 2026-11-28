import { defineConfig } from "vitest/config";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "agentflow-test-"));

export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
  test: {
    environment: "node",
    env: { DATA_DIR: dataDir },
    testTimeout: 30000,
    fileParallelism: false,
  },
});
