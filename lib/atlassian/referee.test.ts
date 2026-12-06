import { describe, expect, it } from "vitest";
import { extractQuotes, normalize, referee, refereeDetail, refereeLine } from "./referee";

const evidence = [
  "WORK ITEM AW26-11: QA checkout flow updates\nDESCRIPTION:\nRefunds must post within 30 days of the request.",
  "[1] Stripe status: All Systems Operational. API: Degraded performance since 09:12 UTC.",
  "$ node -v\nv22.11.0",
];

describe("extractQuotes", () => {
  it("finds straight, curly and blockquote quotes once each, and skips short spans, code and proposed changes", () => {
    const answer = [
      'The item says "Refunds must post within 30 days". Status: "Done".',
      "Stripe reports \u201cDegraded performance since 09:12 UTC\u201d.",
      "> v22.11.0 is the Node version",
      "```",
      'echo "inside a code block"',
      "```",
      "## Proposed changes",
      '- Add the comment "Blocked on Stripe until it recovers"',
      "## Next steps",
      '- Re-run "Refunds must post within 30 days" check',
    ].join("\n");
    expect(extractQuotes(answer)).toEqual(["Refunds must post within 30 days", "Degraded performance since 09:12 UTC", "v22.11.0 is the Node version"]);
  });
});

describe("referee", () => {
  it("verifies quotes found in the evidence, ignoring case, spacing and quote marks", () => {
    const r = referee('The description says "refunds MUST post   within 30 days" and Stripe shows \u201cAPI: Degraded performance\u201d.', evidence);
    expect(r).toEqual({ status: "VERIFIED", codes: ["QUOTES_VERIFIED"], quotes: [{ text: "refunds MUST post   within 30 days", found: true }, { text: "API: Degraded performance", found: true }], keys: [] });
  });
  it("checks each side of an ellipsis on its own", () => {
    expect(referee('"Refunds must post … of the request"', evidence).status).toBe("VERIFIED");
    expect(referee('"Refunds must post ... in under a week"', evidence).status).toBe("FLAGGED");
  });
  it("flags a quote that nobody read and a key nobody was shown", () => {
    const r = referee('Per AW26-99 the vendor said "we will refund within 7 days". See AW26-11.', evidence);
    expect(r.status).toBe("FLAGGED");
    expect(r.codes).toEqual(["QUOTE_NOT_IN_EVIDENCE", "KEY_NOT_IN_CONTEXT"]);
    expect(r.keys).toEqual([{ key: "AW26-99", found: false }, { key: "AW26-11", found: true }]);
  });
  it("accepts keys the request itself named, and says when there was nothing to check", () => {
    expect(referee("Compared with AW26-40.", evidence, ["AW26-40"])).toMatchObject({ status: "UNCHECKED", codes: ["NO_QUOTES"] });
  });
  it("cannot be satisfied by an empty evidence list", () => {
    expect(referee('"Refunds must post within 30 days"', []).status).toBe("FLAGGED");
  });
});

describe("words", () => {
  it("writes one line per outcome", () => {
    expect(refereeLine(referee('"Refunds must post within 30 days"', evidence))).toBe("**Referee:** all 1 quote was found in what the team read.");
    expect(refereeLine(referee("No quotes.", evidence))).toBe("**Referee:** no quotes to check in this answer.");
    const bad = refereeLine(referee('"made up words here" and "more made up words"', evidence));
    expect(bad).toContain('⚠️ 2 of 2 quotes were not found in anything the team read: "made up words here"; "more made up words"');
    expect(bad).toContain("Treat these as unverified.");
  });
  it("details every quote for /why", () => {
    const d = refereeDetail(referee('"Refunds must post within 30 days" and "invented text here"', evidence));
    expect(d).toContain("**Referee: FLAGGED**");
    expect(d).toContain('- ✅ found: "Refunds must post within 30 days"');
    expect(d).toContain('- ❌ not found: "invented text here"');
  });
  it("normalizes the way both sides are compared", () => {
    expect(normalize("\u201cIt\u2019s   **Done**\u201d \u2014 ok\u2026")).toBe('"it\'s done" - ok...');
  });
});
