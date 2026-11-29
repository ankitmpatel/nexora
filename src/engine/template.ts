/**
 * Template resolution for node config strings.
 *   {{input.text}}            run input
 *   {{prev}} / {{prev.text}}  output of the upstream node that fired this one
 *   {{nodes.llm_1.text}}      output of any node by id
 *   {{vars.name}}             workflow variables (set_variable node)
 *   {{run.id}} {{run.sessionId}}
 * A string that is exactly one placeholder resolves to the raw value (object, number...);
 * otherwise values are interpolated (objects as JSON).
 */
export interface TemplateScope {
  input: unknown;
  prev: unknown;
  nodes: Record<string, unknown>;
  vars: Record<string, unknown>;
  run: { id: string; sessionId: string };
}

const PLACEHOLDER = /\{\{\s*([^{}]+?)\s*\}\}/g;
const SOLE = /^\{\{\s*([^{}]+?)\s*\}\}$/;

export function getPath(root: unknown, path: string): unknown {
  // supports a.b[0].c and a["key with space"]
  const parts: string[] = [];
  path.replace(/\[(?:"([^"]*)"|'([^']*)'|(\d+))\]|([^.[\]]+)/g, (_m, dq, sq, idx, plain) => {
    parts.push(dq ?? sq ?? idx ?? plain);
    return "";
  });
  let cur: unknown = root;
  for (const p of parts) {
    if (cur == null) return undefined;
    if (typeof cur === "string" && p !== "length") {
      // allow drilling into JSON strings, e.g. {{prev.field}} when prev is a JSON text
      try {
        cur = JSON.parse(cur);
      } catch {
        return undefined;
      }
    }
    cur = (cur as Record<string, unknown>)[p];
  }
  return cur;
}

export function stringify(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "object" && v && "text" in v && typeof (v as { text: unknown }).text === "string" && Object.keys(v).length <= 3) {
    // node outputs like {text, usage} interpolate as their text
    return (v as { text: string }).text;
  }
  if (typeof v === "object") return JSON.stringify(v, null, 2);
  return String(v);
}

export function resolveTemplate(tpl: string, scope: TemplateScope): unknown {
  const sole = tpl.match(SOLE);
  if (sole) return getPath(scope, sole[1]);
  return tpl.replace(PLACEHOLDER, (_m, expr: string) => stringify(getPath(scope, expr)));
}

export function resolveString(tpl: string, scope: TemplateScope): string {
  return tpl.replace(PLACEHOLDER, (_m, expr: string) => stringify(getPath(scope, expr)));
}

/** Deep-resolve every string in a config value, skipping keys listed in `raw`. */
export function resolveConfig<T extends Record<string, unknown>>(config: T, scope: TemplateScope, raw: Set<string>): T {
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return v.includes("{{") ? resolveTemplate(v, scope) : v;
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return Object.fromEntries(Object.entries(config).map(([k, v]) => [k, raw.has(k) ? v : walk(v)])) as T;
}

/** Placeholders in a config that resolve to undefined (typos, wrong paths like missing `.body`). */
export function unresolvedRefs(config: Record<string, unknown>, scope: TemplateScope, raw: Set<string>): string[] {
  const missing = new Set<string>();
  const walk = (v: unknown) => {
    if (typeof v === "string") {
      for (const m of v.matchAll(PLACEHOLDER)) if (getPath(scope, m[1]) === undefined) missing.add(m[1]);
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  for (const [k, v] of Object.entries(config)) if (!raw.has(k)) walk(v);
  return [...missing];
}
