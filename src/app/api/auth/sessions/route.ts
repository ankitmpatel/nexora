import { currentSession, route } from "@/lib/api";
import { listUserSessions, revokeOtherSessions } from "@/lib/auth/session";

/** Your active sessions. Ids are never sent; `current` marks this browser. */
export const GET = route(async (req: Request) => {
  const { user, session } = currentSession(req);
  return {
    sessions: listUserSessions(user.id).map((s) => ({
      current: s.id === session.id,
      userAgent: s.userAgent,
      createdAt: s.createdAt,
      lastSeenAt: s.lastSeenAt,
      expiresAt: s.expiresAt,
    })),
  };
});

/** Signs out everywhere except this browser. */
export const DELETE = route(async (req: Request) => {
  const { user, session } = currentSession(req);
  return { revoked: revokeOtherSessions(user.id, session.id) };
});
