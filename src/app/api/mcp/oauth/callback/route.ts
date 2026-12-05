import type { NextRequest } from "next/server";
import { loadServerTools } from "@/lib/mcp";
import { completeAuthorization } from "@/lib/mcpOAuth";
import { getRequestSession } from "@/lib/auth/session";

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Where the OAuth provider sends the browser back. Exchanges the code, then tells the opener window. */
export async function GET(req: NextRequest) {
  // The popup carries the session cookie (SameSite=Lax allows top-level redirects back to us).
  const session = getRequestSession(req);
  if (!session) return Response.redirect(new URL("/login", req.url), 303);
  // Sign-in is started by an admin; finishing it in another account's browser must not attach tokens.
  if (session.user.role !== "admin") return new Response("Only admins can connect MCP servers.", { status: 403 });
  let ok = true;
  let title = "Connected";
  let detail = "";
  let serverId = "";
  try {
    const server = await completeAuthorization(req.nextUrl.searchParams);
    serverId = server.id;
    try {
      const tools = await loadServerTools(server);
      detail = `${server.name} is connected with ${tools.length} tools. You can close this window.`;
    } catch (e) {
      detail = `Signed in to ${server.name}, but listing its tools failed: ${(e as Error).message}`;
    }
  } catch (e) {
    ok = false;
    title = "Sign-in failed";
    detail = (e as Error).message;
  }
  const message = JSON.stringify({ type: "mcp-oauth", ok, serverId });
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>:root{color-scheme:light dark}body{font:15px/1.5 system-ui,sans-serif;max-width:480px;margin:15vh auto;padding:0 16px}h1{font-size:18px;color:${ok ? "#16a34a" : "#dc2626"}}a{color:#6366f1}</style></head>
<body><h1>${title}</h1><p>${escape(detail)}</p><p><a href="/mcp">Back to MCP servers</a></p>
<script>try{window.opener&&window.opener.postMessage(${message},location.origin)}catch(e){}${ok ? "setTimeout(function(){window.close()},1500)" : ""}</script></body></html>`;
  return new Response(html, { status: ok ? 200 : 400, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}
