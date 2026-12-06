import { createPublicKey, verify, type JsonWebKey, type KeyObject } from "node:crypto";
import { z } from "zod";

/**
 * Verifies a Forge Invocation Token (FIT), the JWT Atlassian sends as `authorization: Bearer <FIT>` on every request from Jira
 * to a Forge Remote. Claims and checks follow developer.atlassian.com/platform/forge/remote/essentials ("The Forge Invocation
 * Token", "Verifying remote requests"): signature against Forge's JWKS, iss "forge/invocation-token", aud = our app id, and
 * app.id = our app id taken from the environment, never from the token itself.
 * Everything here except createKeyCache is pure: no network, no clock (time comes in as nowMs).
 * The live JWKS (read 2026-12-06) holds RS256 keys only. ES256 is also accepted so a key rotation during judging cannot lock Jira out.
 */

export const FIT_ISSUER = "forge/invocation-token";
export const FORGE_JWKS_URL = "https://forge.cdn.prod.atlassian-dev.net/.well-known/jwks.json";
/** Seconds of clock skew allowed on exp and nbf. A FIT lives about 25 seconds. */
export const LEEWAY_S = 30;

const UUID = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
const JIRA_API_BASE = new RegExp(`^https://api\\.atlassian\\.com/ex/jira/(${UUID})$`);
/** The only place a user token is ever sent: Atlassian's API gateway for one Jira site. */
export const isJiraApiBase = (u: string): boolean => JIRA_API_BASE.test(u);

/** Closed set. Each one maps to a 401 at the route; none of them is ever shown with the token. */
export const FIT_REASONS = [
  "NO_TOKEN",
  "MALFORMED",
  "BAD_ALG",
  "UNKNOWN_KEY",
  "BAD_SIGNATURE",
  "BAD_CLAIMS",
  "ISOLATED_CLOUD",
  "BAD_ISSUER",
  "BAD_AUDIENCE",
  "BAD_APP",
  "EXPIRED",
  "NOT_YET_VALID",
  "NOT_JIRA",
] as const;
export type FitReason = (typeof FIT_REASONS)[number];

export interface Fit {
  appId: string;
  /** ari:cloud:ecosystem::installation/<uuid>. The key for everything stored or counted per customer. */
  installationId: string;
  /** https://api.atlassian.com/ex/jira/<cloudId>. Every Jira call goes here and nowhere else. */
  apiBaseUrl: string;
  cloudId: string;
  /** DEVELOPMENT, STAGING or PRODUCTION, when the token says. */
  environment: string | null;
  expMs: number;
}
export type FitCheck = { ok: true; fit: Fit } | { ok: false; reason: FitReason };
const no = (reason: FitReason): FitCheck => ({ ok: false, reason });

export type Alg = "RS256" | "ES256";
export interface ForgeKey {
  kid: string;
  alg: Alg;
  key: KeyObject;
}
export type ForgeKeys = ReadonlyMap<string, ForgeKey>;

/** Pure. The token from an `authorization: Bearer <token>` header, or null. */
export function bearer(header: string | null): string | null {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header ?? "");
  return m ? m[1] : null;
}

const APP_ARI = new RegExp(`^ari:cloud:ecosystem::app/${UUID}$`);
const BARE_UUID = new RegExp(`^${UUID}$`);
/** Pure. The app id as the FIT writes it (ari:cloud:ecosystem::app/<uuid>, lower case). A bare uuid is accepted; anything else is null. */
export function normalizeAppId(raw: string | undefined): string | null {
  const s = (raw ?? "").trim().toLowerCase();
  if (APP_ARI.test(s)) return s;
  if (BARE_UUID.test(s)) return `ari:cloud:ecosystem::app/${s}`;
  return null;
}

const algFor = (kty: string, alg: string | undefined): Alg | null => {
  if (kty === "RSA" && (alg === undefined || alg === "RS256")) return "RS256";
  if (kty === "EC" && (alg === undefined || alg === "ES256")) return "ES256";
  return null;
};

function importKey(jwk: JsonWebKey, alg: Alg): KeyObject | null {
  try {
    const key = createPublicKey({ key: jwk, format: "jwk" });
    const d = key.asymmetricKeyDetails;
    if (alg === "RS256") return key.asymmetricKeyType === "rsa" && (d?.modulusLength ?? 0) >= 2048 ? key : null;
    return key.asymmetricKeyType === "ec" && d?.namedCurve === "prime256v1" ? key : null;
  } catch {
    return null;
  }
}

const Jwk = z.object({ kid: z.string().min(1).max(200), kty: z.string().max(10), alg: z.string().max(20).optional(), use: z.string().max(10).optional() }).passthrough();
const JwksBody = z.object({ keys: z.array(z.unknown()).max(100) });

/** Pure. The usable signing keys in a JWKS body, by kid. A key that is malformed, weak, or not for signatures is skipped. */
export function parseJwks(body: unknown): Map<string, ForgeKey> {
  const out = new Map<string, ForgeKey>();
  const p = JwksBody.safeParse(body);
  if (!p.success) return out;
  for (const raw of p.data.keys) {
    const j = Jwk.safeParse(raw);
    if (!j.success || (j.data.use !== undefined && j.data.use !== "sig")) continue;
    const alg = algFor(j.data.kty, j.data.alg);
    const key = alg ? importKey(j.data, alg) : null;
    if (alg && key) out.set(j.data.kid, { kid: j.data.kid, alg, key });
  }
  return out;
}

export interface JwtParts {
  alg: string;
  kid: string | null;
  payload: unknown;
  signingInput: string;
  signature: Buffer;
}
const MAX_TOKEN_CHARS = 16_384;
const SEGMENT = /^[A-Za-z0-9_-]+$/;
const Header = z.object({ alg: z.string().max(20), kid: z.string().min(1).max(200).optional() }).passthrough();
const jsonOf = (segment: string): unknown => {
  try {
    return JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
};

/** Pure. The three parts of a compact JWS, or null. A header with `crit` is refused: this verifier knows no extensions. */
export function splitJwt(token: string): JwtParts | null {
  if (token.length > MAX_TOKEN_CHARS) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || !parts.every((p) => SEGMENT.test(p))) return null;
  const h = Header.safeParse(jsonOf(parts[0]));
  const payload = jsonOf(parts[1]);
  if (!h.success || "crit" in h.data || payload === undefined) return null;
  return { alg: h.data.alg, kid: h.data.kid ?? null, payload, signingInput: `${parts[0]}.${parts[1]}`, signature: Buffer.from(parts[2], "base64url") };
}

/** Pure. RS256 is RSASSA-PKCS1-v1_5 with SHA-256; ES256 is P-256 with the raw 64-byte r||s signature JWS uses. */
export function verifySignature(alg: Alg, signingInput: string, signature: Buffer, key: KeyObject): boolean {
  try {
    const data = Buffer.from(signingInput, "ascii");
    if (alg === "RS256") return verify("sha256", data, key, signature);
    return signature.length === 64 && verify("sha256", data, { key, dsaEncoding: "ieee-p1363" }, signature);
  } catch {
    return false;
  }
}

// Fields we do not need are read leniently (`catch`), so a new or odd value from Atlassian cannot reject a good token.
const Claims = z.object({
  iss: z.string(),
  aud: z.union([z.string(), z.array(z.string()).max(10)]),
  exp: z.number(),
  nbf: z.number().optional(),
  icLabel: z.string().optional(),
  app: z.object({
    id: z.string().max(200),
    installationId: z.string().min(1).max(200),
    apiBaseUrl: z.string().max(300),
    environment: z.object({ type: z.string().max(40).optional() }).optional().catch(undefined),
  }),
});

/** Pure. The claim checks, in the order the guide lists them, after the signature is known to be good. */
export function checkClaims(payload: unknown, appId: string, nowMs: number): FitCheck {
  const c = Claims.safeParse(payload);
  if (!c.success) return no("BAD_CLAIMS");
  const k = c.data;
  if (k.icLabel !== undefined) return no("ISOLATED_CLOUD");
  if (k.iss !== FIT_ISSUER) return no("BAD_ISSUER");
  const audiences = Array.isArray(k.aud) ? k.aud : [k.aud];
  if (!audiences.some((a) => a.toLowerCase() === appId)) return no("BAD_AUDIENCE");
  if (k.app.id.toLowerCase() !== appId) return no("BAD_APP");
  if (nowMs > (k.exp + LEEWAY_S) * 1000) return no("EXPIRED");
  if (k.nbf !== undefined && nowMs < (k.nbf - LEEWAY_S) * 1000) return no("NOT_YET_VALID");
  const site = JIRA_API_BASE.exec(k.app.apiBaseUrl);
  if (!site) return no("NOT_JIRA");
  return {
    ok: true,
    fit: { appId, installationId: k.app.installationId, apiBaseUrl: k.app.apiBaseUrl, cloudId: site[1].toLowerCase(), environment: k.app.environment?.type ?? null, expMs: k.exp * 1000 },
  };
}

/** Pure. A FIT is good only if its key is known, its signature checks, and every claim matches `appId` (already normalized). */
export function verifyFit(token: string, keys: ForgeKeys, appId: string, nowMs: number): FitCheck {
  const jwt = splitJwt(token);
  if (!jwt || jwt.kid === null) return no("MALFORMED");
  if (jwt.alg !== "RS256" && jwt.alg !== "ES256") return no("BAD_ALG");
  const key = keys.get(jwt.kid);
  if (!key) return no("UNKNOWN_KEY");
  if (key.alg !== jwt.alg) return no("BAD_ALG");
  if (!verifySignature(key.alg, jwt.signingInput, jwt.signature, key.key)) return no("BAD_SIGNATURE");
  return checkClaims(jwt.payload, appId, nowMs);
}

export interface KeyCache {
  verify(token: string, appId: string, nowMs: number): Promise<FitCheck>;
}

/**
 * The one stateful helper here: a JWKS cache for this process. Keys are kept for `ttlMs`; an unknown kid refetches, but never
 * more than once per `minRefetchMs`, so a flood of bad tokens cannot become a flood of requests to Atlassian's CDN.
 * A failed load keeps the keys already held. `load` returns the raw JWKS body (anything unusable counts as a failed load).
 */
export function createKeyCache(load: () => Promise<unknown>, ttlMs = 3_600_000, minRefetchMs = 60_000): KeyCache {
  let keys: ForgeKeys = new Map();
  let loadedAt: number | null = null;
  let triedAt: number | null = null;
  let inflight: Promise<void> | null = null;
  const refresh = (nowMs: number): Promise<void> => {
    if (inflight) return inflight;
    if (triedAt !== null && nowMs - triedAt < minRefetchMs) return Promise.resolve();
    triedAt = nowMs;
    inflight = (async () => {
      try {
        const fresh = parseJwks(await load());
        if (fresh.size > 0) {
          keys = fresh;
          loadedAt = nowMs;
        }
      } catch {
        // keep the keys already held; the next refresh is at least minRefetchMs away
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  };
  return {
    async verify(token, appId, nowMs) {
      if (loadedAt === null || nowMs - loadedAt > ttlMs) await refresh(nowMs);
      const first = verifyFit(token, keys, appId, nowMs);
      if (first.ok || first.reason !== "UNKNOWN_KEY") return first;
      await refresh(nowMs);
      return verifyFit(token, keys, appId, nowMs);
    },
  };
}
