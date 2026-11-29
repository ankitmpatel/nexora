import { getQuickJS, shouldInterruptAfterDeadline } from "quickjs-emscripten";

export interface SandboxResult {
  result: unknown;
  logs: string[];
}

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/**
 * Run untrusted JS in an isolated QuickJS (WASM) VM: no fs, network, or host access.
 * `code` is a function body; use `return` to produce a value. Scope values are JSON-copied in.
 */
export async function runSandboxed(
  code: string,
  scope: Record<string, unknown> = {},
  { timeoutMs = 2000, memoryLimitBytes = 64 * 1024 * 1024 } = {},
): Promise<SandboxResult> {
  const QuickJS = await getQuickJS();
  const runtime = QuickJS.newRuntime();
  runtime.setMemoryLimit(memoryLimitBytes);
  runtime.setMaxStackSize(1024 * 1024);
  runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + timeoutMs));
  const vm = runtime.newContext();
  try {
    const names = Object.keys(scope).filter((k) => IDENT.test(k));
    const src = `"use strict";
const __scope = ${JSON.stringify(scope, (_k, v) => (v === undefined ? null : v)) ?? "{}"};
const __logs = [];
const __fmt = (a) => a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ");
const console = { log: (...a) => { __logs.push(__fmt(a)); }, info: (...a) => { __logs.push(__fmt(a)); }, warn: (...a) => { __logs.push(__fmt(a)); }, error: (...a) => { __logs.push(__fmt(a)); } };
const { ${names.join(", ")} } = __scope;
const __result = (function () {
${code}
})();
JSON.stringify({ result: __result === undefined ? null : __result, logs: __logs });`;
    const res = vm.evalCode(src, "sandbox.js");
    if (res.error) {
      const err = vm.dump(res.error) as { name?: string; message?: string } | string;
      res.error.dispose();
      const msg = typeof err === "string" ? err : `${err?.name ?? "Error"}: ${err?.message ?? JSON.stringify(err)}`;
      throw new Error(msg.includes("interrupted") ? `Code timed out after ${timeoutMs}ms` : msg);
    }
    const json = vm.getString(res.value);
    res.value.dispose();
    return JSON.parse(json) as SandboxResult;
  } finally {
    vm.dispose();
    runtime.dispose();
  }
}

const MATH_NAMES = Object.getOwnPropertyNames(Math).filter((n) => IDENT.test(n));

/** Evaluate a math expression (Math functions/constants available unqualified, e.g. sqrt(2)*PI). */
export async function evalMath(expression: string): Promise<number> {
  const { result } = await runSandboxed(
    // Models write `^` for powers; in JS it is bitwise XOR and silently gives wrong answers.
    `const { ${MATH_NAMES.join(", ")} } = Math;\nreturn (${expression.replace(/\^/g, "**")});`,
    {},
    { timeoutMs: 500 },
  );
  if (typeof result !== "number" || Number.isNaN(result)) throw new Error(`Not a number: ${JSON.stringify(result)}`);
  return result;
}
