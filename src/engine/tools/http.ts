export interface HttpRequestOptions {
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** "manual": don't follow redirects (a 3xx comes back as the response). Default: follow. */
  redirect?: RequestRedirect;
}

export interface HttpResponse {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  body: unknown;
}

export async function httpRequest(opts: HttpRequestOptions): Promise<HttpResponse> {
  const url = new URL(opts.url);
  if (!["http:", "https:"].includes(url.protocol)) throw new Error(`Unsupported protocol: ${url.protocol}`);

  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  let body: string | undefined;
  if (opts.body !== undefined && opts.body !== null && opts.body !== "" && opts.method !== "GET") {
    if (typeof opts.body === "string") {
      body = opts.body;
      try {
        JSON.parse(opts.body);
        headers["content-type"] ??= "application/json";
      } catch {
        headers["content-type"] ??= "text/plain";
      }
    } else {
      body = JSON.stringify(opts.body);
      headers["content-type"] ??= "application/json";
    }
  }

  const timeout = AbortSignal.timeout(opts.timeoutMs ?? 30000);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  const res = await fetch(url, { method: opts.method, headers, body, signal, ...(opts.redirect ? { redirect: opts.redirect } : {}) });
  const text = await res.text();
  let parsed: unknown = text;
  // Some APIs (e.g. wttr.in) send JSON labelled text/plain; parse anything that is clearly a JSON object or array.
  const looksJson = /^\s*[[{]/.test(text) && /[\]}]\s*$/.test(text);
  if ((res.headers.get("content-type") ?? "").includes("json") || looksJson) {
    try {
      parsed = JSON.parse(text);
    } catch {
      /* leave as text */
    }
  }
  return { status: res.status, ok: res.ok, headers: Object.fromEntries(res.headers.entries()), body: parsed };
}
