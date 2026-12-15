import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import type { Request, RequestHandler, Response } from "express";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

export interface SupabaseIdentity {
  subject: string;
  issuer: string;
  audience: string;
  aal: "aal2";
}

/** Operator roles from public.profiles. STANDARD is never a production controller. */
export const PRODUCTION_CONTROL_ROLES = new Set(["DEVELOPER", "ADMIN"]);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Only successful JWT verification can associate an identity with a session.
// Neither a profile role nor a structurally identical identity conveys it.
type VerifiedSession = Readonly<{
  owner: string;
  issuer: string;
  digest: string;
  expires: number;
  bearerDigest: string;
}>;
const verifiedSessions = new WeakMap<SupabaseIdentity, VerifiedSession>();
type ArmSession = {
  owner: string;
  digest: string;
  expires: number;
  closed: boolean;
  request: WeakRef<Request>;
  response: WeakRef<Response>;
};
const armSession = new AsyncLocalStorage<ArmSession | undefined>();

/** Call again before committing a session-bound decision. Background tasks
 * cannot retain the bearer or use a completed HTTP request as authority. */
export function authenticatedArmSession(owner: string): { digest: string; expires: number } {
  const session = armSession.getStore();
  const req = session?.request.deref();
  const res = session?.response.deref();
  if (!session || session.owner !== owner || Date.now() >= session.expires ||
      session.closed || !req || !res || req.aborted || req.socket?.destroyed !== false ||
      res.destroyed || res.writableEnded) {
    throw new Error("owner_arm_current_session_required");
  }
  return { digest: session.digest, expires: session.expires };
}

export function supabaseIssuer(supabaseUrl: string): string {
  return `${supabaseUrl.replace(/\/+$/, "")}/auth/v1`;
}

export function remoteJwks(supabaseUrl: string): JWTVerifyGetKey {
  return createRemoteJWKSet(new URL(`${supabaseIssuer(supabaseUrl)}/.well-known/jwks.json`));
}

/**
 * Verifies a Supabase access token. Signature, issuer, audience, expiration and
 * subject are all required. AAL1 is rejected because launch sessions are AAL2.
 */
export async function verifySupabaseAccessToken(
  token: string,
  options: { supabaseUrl: string; keys: JWTVerifyGetKey },
): Promise<SupabaseIdentity> {
  const issuer = supabaseIssuer(options.supabaseUrl);
  const { payload } = await jwtVerify(token, options.keys, {
    issuer,
    audience: "authenticated",
    requiredClaims: ["exp"],
  });
  if (typeof payload.sub !== "string" || !UUID.test(payload.sub)) {
    throw new Error("invalid subject");
  }
  if (payload.aal !== "aal2") throw new Error("aal");
  const identity: SupabaseIdentity = { subject: payload.sub, issuer, audience: "authenticated", aal: "aal2" };
  // Preserve the legacy identity contract when session claims are absent.
  if (payload.role === "authenticated" && typeof payload.session_id === "string" &&
      UUID.test(payload.session_id) && typeof payload.exp === "number" &&
      Number.isSafeInteger(payload.exp) && Number.isSafeInteger(payload.exp * 1000)) {
    verifiedSessions.set(identity, {
      owner: payload.sub,
      issuer,
      digest: createHash("sha256").update(JSON.stringify([payload.sub, issuer, payload.session_id])).digest("hex"),
      expires: payload.exp * 1000,
      bearerDigest: createHash("sha256").update(token).digest("hex"),
    });
  }
  return identity;
}

function bearer(header: string | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

export interface StrataAccessDeps {
  verifyToken: (token: string) => Promise<SupabaseIdentity>;
  roleOf: (subject: string) => Promise<string | null>;
}

export function createStrataAccess(deps: StrataAccessDeps): {
  requireUser: RequestHandler;
  requireDeveloper: RequestHandler;
} {
  const requireUser: RequestHandler = async (req, res, next) => {
    const token = bearer(req.header("authorization"));
    if (!token) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    let identity: SupabaseIdentity;
    try {
      identity = await deps.verifyToken(token);
    } catch {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    let role: string | null;
    try {
      role = await deps.roleOf(identity.subject);
    } catch {
      res.status(503).json({ error: "Profile role is unavailable" });
      return;
    }
    res.locals.strata = { subject: identity.subject, role };
    const verified = verifiedSessions.get(identity);
    // Scope even a missing binding so a nested request cannot inherit another
    // owner's session. Only the current verified bearer can supply context.
    const session = verified && identity.subject === verified.owner && identity.issuer === verified.issuer &&
      verified.bearerDigest === createHash("sha256").update(token).digest("hex")
      ? { owner: verified.owner, digest: verified.digest, expires: verified.expires,
          closed: false, request: new WeakRef(req), response: new WeakRef(res) }
      : undefined;
    if (session) res.once("close", () => { session.closed = true; });
    armSession.run(session, () => next());
  };

  const requireDeveloper: RequestHandler = (req, res, next) => {
    return requireUser(req, res, (error?: unknown) => {
      if (error) {
        next(error);
        return;
      }
      if (res.headersSent) return;
      const role = (res.locals.strata as { role?: string | null } | undefined)?.role ?? null;
      if (!role || !PRODUCTION_CONTROL_ROLES.has(role)) {
        res.status(403).json({ error: "Forbidden" });
        return;
      }
      next();
    });
  };

  return { requireUser, requireDeveloper };
}
