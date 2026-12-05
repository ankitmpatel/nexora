import { NextResponse } from "next/server";
import { publicRoute } from "@/lib/api";
import { clearedSessionCookie, deleteSessionToken, readSessionToken } from "@/lib/auth/session";

export const POST = publicRoute(async (req: Request) => {
  deleteSessionToken(readSessionToken(req));
  const res = NextResponse.json({ ok: true });
  res.cookies.set(clearedSessionCookie(req));
  return res;
});
