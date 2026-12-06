import { describe, expect, it } from "vitest";
import { COMMANDS, SOON, distance, firstTask, firstUrl, helpText, readCommand, readOptions, suggest } from "./commands";

const nameOf = (text: string): string | null => {
  const r = readCommand(text);
  return r.kind === "command" ? r.spec.name : null;
};

describe("readCommand", () => {
  it.each([
    ["/repro", "repro"],
    ["  /look status.stripe.com", "look"],
    ["@UltraPals /dupes", "dupes"],
    ["@Ultra Pals /done please", "done"],
    ["[~accountid:557058:abc] /ready", "ready"],
    ["/DEBATE ship it?", "battle"],
    ["/commands", "help"],
  ])("reads %j as /%s", (text, name) => {
    expect(nameOf(text)).toBe(name);
  });
  it.each([["please /run this"], ["The log is in /var/log/app.log"], ["see https://example.com/repro"], ["no command here"], [""], ["/ alone"]])("leaves %j to the playbooks", (text) => {
    expect(readCommand(text)).toEqual({ kind: "none" });
  });
  it("keeps everything after the command as its argument, later lines included, and takes the options out", () => {
    const r = readCommand("@UltraPals /battle teams:4 level:high Postgres or DynamoDB?\nContext: 2k writes a second");
    expect(r).toEqual({ kind: "command", spec: COMMANDS.find((c) => c.name === "battle"), arg: "Postgres or DynamoDB?\nContext: 2k writes a second", options: { teams: 4, level: "high" } });
  });
  it("suggests the command a typo meant, and says when a command is coming soon", () => {
    expect(readCommand("/repo")).toEqual({ kind: "unknown", typed: "repo", suggestion: "repro" });
    expect(readCommand("/waitfro x")).toMatchObject({ kind: "unknown", suggestion: "waitfor" });
    expect(readCommand("/zzzzzz")).toEqual({ kind: "unknown", typed: "zzzzzz", suggestion: null });
    expect(readCommand("/bounty $50")).toMatchObject({ kind: "soon", name: "bounty" });
  });
});

describe("readOptions", () => {
  it("clamps sizes, ignores unknown values and keeps the rest of the line", () => {
    expect(readOptions("teams:9 rounds:1 level:galaxy every:45 the question")).toEqual({ options: { teams: 4, rounds: 2, every: 45 }, rest: "the question" });
    expect(readOptions("ratio 3:2 stays")).toEqual({ options: {}, rest: "ratio 3:2 stays" });
  });
});

describe("the registry", () => {
  it("has unique names, an example that reads as its own command, and no clash with the coming-soon list", () => {
    const names = COMMANDS.map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
    for (const c of COMMANDS) expect(nameOf(c.example)).toBe(c.name);
    for (const s of SOON) expect(names).not.toContain(s.name);
  });
  it("only lets a team command start with a tool it is allowed to use", () => {
    for (const c of COMMANDS) if (c.kind === "team" && c.first) expect(c.deny ?? []).not.toContain(c.first);
  });
});

describe("help", () => {
  it("lists every command by group, the options and what is coming", () => {
    const h = helpText();
    for (const c of COMMANDS) expect(h).toContain(`\`/${c.name}`);
    expect(h).toContain("**Standing orders**");
    expect(h).toContain("**Coming soon:** /estimate");
  });
  it("explains one command, a coming one, or a typo", () => {
    expect(helpText("/waitfor")).toContain('Example: `/waitfor github.com/acme/sdk/releases shows "v2.3.0" then to To Do`');
    expect(helpText("court")).toContain("coming soon");
    expect(helpText("smok")).toBe("There is no /smok command. Did you mean /smoke? Type /help for the list.");
  });
});

describe("helpers", () => {
  it("measures edit distance and refuses wild guesses", () => {
    expect(distance("kitten", "sitting")).toBe(3);
    expect(suggest("xy")).toBeNull();
  });
  it("finds the first web address, bare domains included", () => {
    expect(firstUrl("check https://status.stripe.com/incidents, then reply")).toBe("https://status.stripe.com/incidents");
    expect(firstUrl("the page github.com/acme/sdk/releases.")).toBe("https://github.com/acme/sdk/releases");
    expect(firstUrl("version 1.2.3 and e.g. this")).toBeNull();
  });
  it("writes a self-contained first task with the page", () => {
    const look = COMMANDS.find((c) => c.name === "look");
    if (look?.kind !== "team") throw new Error("look");
    const t = firstTask(look, "is the API degraded?", "https://status.stripe.com");
    expect(t).toContain("What the person asked (/look): is the API degraded?");
    expect(t).toContain("The page: https://status.stripe.com");
  });
});
