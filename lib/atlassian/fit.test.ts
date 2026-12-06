import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { describe, expect, it } from "vitest";
import { LEEWAY_S, bearer, createKeyCache, normalizeAppId, parseJwks, verifyFit } from "./fit";

const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
const stranger = generateKeyPairSync("rsa", { modulusLength: 2048 });
const weak = generateKeyPairSync("rsa", { modulusLength: 1024 });

const RSA_KID = "forge/invocation-token/wf-154b200c-b1dd-4d49-83fb-6e567fcc2583";
const jwk = (k: KeyObject, extra: Record<string, unknown>): Record<string, unknown> => ({ ...k.export({ format: "jwk" }), ...extra });
const rsaJwk = jwk(rsa.publicKey, { kid: RSA_KID, alg: "RS256", use: "sig" });
const ecJwk = jwk(ec.publicKey, { kid: "ec-1", alg: "ES256", use: "sig" });
const keys = parseJwks({ keys: [rsaJwk, ecJwk] });

// Claims shaped like the FIT example on the Forge Remote essentials page, for a Jira site.
const APP = "ari:cloud:ecosystem::app/8db33809-1f32-48bb-8c52-5877dab48107";
const CLOUD = "d0d52620-3203-4cfa-8db5-f2587155f0dd";
const INSTALL = "ari:cloud:ecosystem::installation/0a3a7799-53ae-4a5b-9e7e-03338980abb5";
const NOW = Date.UTC(2026, 11, 6, 12);
const claimsAt = (ms: number, over: Record<string, unknown> = {}, app: Record<string, unknown> = {}): Record<string, unknown> => {
  const s = Math.floor(ms / 1000);
  return {
    app: {
      id: APP,
      version: "16",
      appVersion: "16.0.1",
      installationId: INSTALL,
      apiBaseUrl: `https://api.atlassian.com/ex/jira/${CLOUD}`,
      installation: { id: INSTALL, contexts: [{ name: "jira", apiBaseUrl: `https://api.atlassian.com/ex/jira/${CLOUD}`, cloudId: CLOUD }] },
      environment: { type: "DEVELOPMENT", id: "ari:cloud:ecosystem::environment/8db33809-1f32-48bb-8c52-5877dab48107/aa911f10-c54b-4b93-9e27-dd2947840b9e" },
      module: { type: "core:endpoint", key: "ultrapals-a2a" },
      ...app,
    },
    context: { cloudId: CLOUD },
    aud: APP,
    iss: "forge/invocation-token",
    iat: s,
    nbf: s,
    exp: s + 25,
    jti: "d8a496253ec8c18a54631e4c82cbedd5d0ae8570",
    ...over,
  };
};
const claims = (over: Record<string, unknown> = {}, app: Record<string, unknown> = {}) => claimsAt(NOW, over, app);

const b64 = (v: unknown): string => Buffer.from(JSON.stringify(v)).toString("base64url");
function mint(payload: unknown, o: { alg?: "RS256" | "ES256" | "HS256"; kid?: string | null; key?: KeyObject; header?: Record<string, unknown> } = {}): string {
  const alg = o.alg ?? "RS256";
  const kid = o.kid === undefined ? (alg === "ES256" ? "ec-1" : RSA_KID) : o.kid;
  const head = b64({ alg, ...(kid === null ? {} : { kid }), typ: "JWT", ...o.header });
  const input = `${head}.${b64(payload)}`;
  const key = o.key ?? (alg === "ES256" ? ec.privateKey : rsa.privateKey);
  const sig = alg === "ES256" ? sign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" }) : sign("sha256", Buffer.from(input), key);
  return `${input}.${sig.toString("base64url")}`;
}

describe("verifyFit", () => {
  it("accepts a good RS256 token and reads the installation, site and environment", () => {
    expect(verifyFit(mint(claims()), keys, APP, NOW)).toEqual({
      ok: true,
      fit: { appId: APP, installationId: INSTALL, apiBaseUrl: `https://api.atlassian.com/ex/jira/${CLOUD}`, cloudId: CLOUD, environment: "DEVELOPMENT", expMs: (Math.floor(NOW / 1000) + 25) * 1000 },
    });
  });
  it("accepts an ES256 token from an EC key", () => {
    expect(verifyFit(mint(claims(), { alg: "ES256" }), keys, APP, NOW).ok).toBe(true);
  });
  it("refuses a payload changed after signing", () => {
    const [h, , s] = mint(claims()).split(".");
    const forged = `${h}.${b64(claims({}, { installationId: "ari:cloud:ecosystem::installation/someone-else" }))}.${s}`;
    expect(verifyFit(forged, keys, APP, NOW)).toEqual({ ok: false, reason: "BAD_SIGNATURE" });
  });
  it("refuses a token signed by another key under a known kid", () => {
    expect(verifyFit(mint(claims(), { key: stranger.privateKey }), keys, APP, NOW)).toEqual({ ok: false, reason: "BAD_SIGNATURE" });
  });
  it("refuses an algorithm swap: a header that names ES256 over an RSA kid, or HS256", () => {
    expect(verifyFit(mint(claims(), { alg: "ES256", kid: RSA_KID }), keys, APP, NOW)).toEqual({ ok: false, reason: "BAD_ALG" });
    expect(verifyFit(mint(claims(), { alg: "HS256" }), keys, APP, NOW)).toEqual({ ok: false, reason: "BAD_ALG" });
  });
  it("asks for fresh keys only when the kid is unknown", () => {
    expect(verifyFit(mint(claims(), { kid: "forge/invocation-token/wf-new" }), keys, APP, NOW)).toEqual({ ok: false, reason: "UNKNOWN_KEY" });
  });
  it.each([
    ["an empty string", ""],
    ["two segments", "a.b"],
    ["four segments", "a.b.c.d"],
    ["an unsigned token (alg none)", `${b64({ alg: "none", kid: RSA_KID })}.${b64(claims())}.`],
    ["a header that is not JSON", `bm90IGpzb24.${b64(claims())}.c2ln`],
    ["a token past the size cap", "a".repeat(20_000)],
    ["a header without a kid", mint(claims(), { kid: null })],
    ["a header with crit", mint(claims(), { header: { crit: ["exp"] } })],
  ])("treats %s as malformed", (_name, token) => {
    expect(verifyFit(token, keys, APP, NOW)).toEqual({ ok: false, reason: "MALFORMED" });
  });
  const other = "ari:cloud:ecosystem::app/00000000-0000-4000-8000-000000000000";
  it.each([
    ["another issuer", claims({ iss: "someone-else" }), "BAD_ISSUER"],
    ["another audience", claims({ aud: other }), "BAD_AUDIENCE"],
    ["another app id", claims({}, { id: other }), "BAD_APP"],
    ["expired past the leeway", claims({ exp: Math.floor(NOW / 1000) - LEEWAY_S - 1 }), "EXPIRED"],
    ["not valid yet past the leeway", claims({ nbf: Math.floor(NOW / 1000) + LEEWAY_S + 5 }), "NOT_YET_VALID"],
    ["an Isolated Cloud label", claims({ icLabel: "orange" }), "ISOLATED_CLOUD"],
    ["a Confluence site", claims({}, { apiBaseUrl: `https://api.atlassian.com/ex/confluence/${CLOUD}` }), "NOT_JIRA"],
    ["a gateway that is not Atlassian's", claims({}, { apiBaseUrl: `https://api.atlassian.com.evil.example/ex/jira/${CLOUD}` }), "NOT_JIRA"],
    ["a path that escapes the site", claims({}, { apiBaseUrl: `https://api.atlassian.com/ex/jira/${CLOUD}/../../admin` }), "NOT_JIRA"],
    ["an exp that is not a number", claims({ exp: "soon" }), "BAD_CLAIMS"],
    ["no app at all", { iss: "forge/invocation-token", aud: APP, exp: Math.floor(NOW / 1000) + 25 }, "BAD_CLAIMS"],
  ])("refuses %s", (_name, payload, reason) => {
    expect(verifyFit(mint(payload), keys, APP, NOW)).toEqual({ ok: false, reason });
  });
  it("allows clock skew inside the leeway, an audience list, and odd fields it does not need", () => {
    expect(verifyFit(mint(claims({ exp: Math.floor(NOW / 1000) - 10 })), keys, APP, NOW).ok).toBe(true);
    expect(verifyFit(mint(claims({ aud: [other, APP] })), keys, APP, NOW).ok).toBe(true);
    const odd = verifyFit(mint(claims({ context: "weird", principal: 42 }, { environment: "PRODUCTION" })), keys, APP, NOW);
    expect(odd.ok && odd.fit.environment).toBeNull();
  });
});

describe("parseJwks", () => {
  it("keeps the RSA and EC signing keys by kid", () => {
    expect([...keys.keys()]).toEqual([RSA_KID, "ec-1"]);
  });
  it.each([
    ["an encryption key", { ...rsaJwk, kid: "enc", use: "enc" }],
    ["a symmetric key", { kty: "oct", kid: "oct", k: "c2VjcmV0" }],
    ["a 1024-bit RSA key", jwk(weak.publicKey, { kid: "weak", alg: "RS256" })],
    ["an RSA key that claims ES256", { ...rsaJwk, kid: "confused", alg: "ES256" }],
    ["a key without a kid", { ...rsaJwk, kid: undefined }],
    ["a key with a broken modulus", { ...rsaJwk, kid: "broken", n: "AAAA" }],
  ])("skips %s", (_name, key) => {
    expect(parseJwks({ keys: [key] }).size).toBe(0);
  });
  it("reads nothing from a body that is not a JWKS", () => {
    expect(parseJwks(null).size).toBe(0);
    expect(parseJwks({ keys: "no" }).size).toBe(0);
  });
});

describe("normalizeAppId", () => {
  it.each([
    ["8db33809-1f32-48bb-8c52-5877dab48107", APP],
    [APP, APP],
    [`  ${APP.toUpperCase().replace("ARI:CLOUD:ECOSYSTEM::APP/", "ari:cloud:ecosystem::app/")}  `, APP],
    ["ari:cloud:ecosystem::app/not-a-uuid", null],
    ["my-app", null],
    ["", null],
    [undefined, null],
  ])("reads %j as %j", (raw, want) => {
    expect(normalizeAppId(raw)).toBe(want);
  });
});

describe("bearer", () => {
  it.each([
    ["Bearer abc.def.ghi", "abc.def.ghi"],
    ["bearer abc", "abc"],
    ["Basic abc", null],
    ["Bearer", null],
    ["Bearer a b", null],
    [null, null],
  ])("reads %j as %j", (header, want) => {
    expect(bearer(header)).toBe(want);
  });
});

describe("createKeyCache", () => {
  const rsaOnly = { keys: [rsaJwk] };
  const both = { keys: [rsaJwk, ecJwk] };
  const loader = (bodies: unknown[]) => {
    const calls: number[] = [];
    const load = async (): Promise<unknown> => {
      calls.push(calls.length);
      const next = bodies[Math.min(calls.length - 1, bodies.length - 1)];
      if (next instanceof Error) throw next;
      return next;
    };
    return { load, calls };
  };

  it("loads once and reuses the keys until they are an hour old", async () => {
    const l = loader([both]);
    const cache = createKeyCache(l.load);
    expect((await cache.verify(mint(claims()), APP, NOW)).ok).toBe(true);
    expect((await cache.verify(mint(claimsAt(NOW + 60_000)), APP, NOW + 60_000)).ok).toBe(true);
    expect(l.calls.length).toBe(1);
    const later = NOW + 3_600_001;
    expect((await cache.verify(mint(claimsAt(later)), APP, later)).ok).toBe(true);
    expect(l.calls.length).toBe(2);
  });
  it("refetches for an unknown kid at most once a minute", async () => {
    const l = loader([rsaOnly, both]);
    const cache = createKeyCache(l.load);
    expect(await cache.verify(mint(claims(), { alg: "ES256" }), APP, NOW)).toEqual({ ok: false, reason: "UNKNOWN_KEY" });
    expect(await cache.verify(mint(claimsAt(NOW + 30_000), { alg: "ES256" }), APP, NOW + 30_000)).toEqual({ ok: false, reason: "UNKNOWN_KEY" });
    expect(l.calls.length).toBe(1);
    expect((await cache.verify(mint(claimsAt(NOW + 60_000), { alg: "ES256" }), APP, NOW + 60_000)).ok).toBe(true);
    expect(l.calls.length).toBe(2);
  });
  it("keeps the keys it has when a reload fails or returns nothing usable", async () => {
    const l = loader([both, new Error("cdn down"), { keys: [] }]);
    const cache = createKeyCache(l.load);
    expect((await cache.verify(mint(claims()), APP, NOW)).ok).toBe(true);
    const t1 = NOW + 3_600_001;
    expect((await cache.verify(mint(claimsAt(t1)), APP, t1)).ok).toBe(true);
    const t2 = t1 + 3_600_001;
    expect((await cache.verify(mint(claimsAt(t2)), APP, t2)).ok).toBe(true);
    expect(l.calls.length).toBe(3);
  });
  it("answers UNKNOWN_KEY instead of throwing when the first load fails", async () => {
    const cache = createKeyCache(loader([new Error("offline")]).load);
    expect(await cache.verify(mint(claims()), APP, NOW)).toEqual({ ok: false, reason: "UNKNOWN_KEY" });
  });
  it("shares one load between requests that arrive together", async () => {
    let release: (v: unknown) => void = () => undefined;
    let calls = 0;
    const cache = createKeyCache(() => {
      calls += 1;
      return new Promise((r) => {
        release = r;
      });
    });
    const a = cache.verify(mint(claims()), APP, NOW);
    const b = cache.verify(mint(claims()), APP, NOW);
    release(both);
    expect([(await a).ok, (await b).ok]).toEqual([true, true]);
    expect(calls).toBe(1);
  });
});
