import { describe, expect, test } from "bun:test";

import { readConfig, usingDevSecret, usingDevStoreToken } from "../../lib/control-plane/config.ts";
import { bootControlPlane } from "../../lib/control-plane/index.ts";
import { counts, loadSeed, openGovernance } from "../../lib/control-plane/policy-store.ts";

/**
 * The `PERSONA_*_EMAIL` contract is gone (#33). Until then these four role
 * variables named the four personas' addresses and were read at first seed;
 * now nobody is seeded, people are added with `bun run users`, and nothing
 * reads a persona variable. A leftover one in somebody's `.env` changes
 * nothing, and refusing it would stop an upgraded checkout from booting over a
 * line that no longer means anything.
 */
describe("no persona email configuration (#33)", () => {
  const PERSONAS = {
    PERSONA_LOAN_OFFICER_EMAIL: "  Alice@Example.com ",
    PERSONA_CREDIT_ANALYST_EMAIL: "bob@example.com",
    PERSONA_VP_CREDIT_EMAIL: "charlie@example.com",
    PERSONA_CHIEF_CREDIT_OFFICER_EMAIL: "michael@example.com",
    PERSONA_DANA_EMAIL: "dana@example.com",
  };

  test("the config carries no persona addresses, and the persona variables do not change it", () => {
    const without = readConfig({ APP_PUBLIC_HOST: "localhost:1" });
    const withThem = readConfig({ APP_PUBLIC_HOST: "localhost:1", ...PERSONAS });
    expect(Object.keys(without)).not.toContain("personaEmails");
    expect(withThem).toEqual(without);
  });

  test("a first boot with them set still seeds nobody, and the demo cast stays at the fixture's addresses", () => {
    const config = readConfig({ APP_PUBLIC_HOST: "localhost:1", ...PERSONAS });
    const db = openGovernance(":memory:", config);
    try {
      expect(counts(db).subjects).toBe(0);
    } finally {
      db.close();
    }
    expect(loadSeed(config).subjects.map((subject) => subject.user_id).sort()).toEqual([
      "alice@bank.example",
      "bob@bank.example",
      "charlie@bank.example",
      "michael@bank.example",
    ]);
  });
});

/** The development bearers are published in this repository, so only localhost may run on them. */
describe("the development bearers are for localhost only", () => {
  const PUBLIC = "my-app.ngrok.app";
  const HOOK = { ARCADE_HOOK_SIGNING_SECRET: "a-private-hook-secret" };
  const STORE = { APPROVALS_STORE_TOKEN: "a-private-store-token" };

  test.each([undefined, "", "localhost", "localhost:3000", "127.0.0.1:3000", "[::1]:3000"])(
    "APP_PUBLIC_HOST=%p runs with nothing else set",
    (host) => {
      const config = readConfig({ NODE_ENV: "development", APP_PUBLIC_HOST: host });
      expect(usingDevSecret(config)).toBe(true);
      expect(usingDevStoreToken(config)).toBe(true);
    },
  );

  test.each([PUBLIC, `${PUBLIC}:8443`, "localhost.example.com", "192.168.1.20:3000"])(
    "APP_PUBLIC_HOST=%p is refused, naming each blank variable and only those",
    (host) => {
      const read = (extra: Record<string, string>) => () =>
        readConfig({ NODE_ENV: "development", APP_PUBLIC_HOST: host, ...extra });
      expect(read({})).toThrow(/^ARCADE_HOOK_SIGNING_SECRET and APPROVALS_STORE_TOKEN must be set/);
      expect(read({ ...STORE, ARCADE_HOOK_SIGNING_SECRET: "  " })).toThrow(/^ARCADE_HOOK_SIGNING_SECRET must be set/);
      expect(read(HOOK)).toThrow(/^APPROVALS_STORE_TOKEN must be set/);
      expect(read({ ...HOOK, ...STORE })).not.toThrow();
    },
  );

  test("a development value written into .env is refused there too", () => {
    const { signingSecret, approvalsStoreToken } = readConfig({});
    expect(() =>
      readConfig({
        APP_PUBLIC_HOST: PUBLIC,
        ARCADE_HOOK_SIGNING_SECRET: signingSecret,
        APPROVALS_STORE_TOKEN: approvalsStoreToken,
      }),
    ).toThrow("ARCADE_HOOK_SIGNING_SECRET and APPROVALS_STORE_TOKEN must be set");
  });

  test("a localhost boot warns about each bearer it falls back on", () => {
    const warnings = (env: Record<string, string>) => {
      const lines: string[] = [];
      bootControlPlane({
        env: { GOVERNANCE_DB_PATH: ":memory:", POLICY_POLL_MS: "600000", ...env },
        log: (line) => lines.push(line),
      });
      return lines.filter((line) => line.includes("using the development token")).map((line) => line.split(" ")[0]);
    };
    expect(warnings({})).toEqual(["ARCADE_HOOK_SIGNING_SECRET", "APPROVALS_STORE_TOKEN"]);
    expect(warnings({ ...HOOK, ...STORE })).toEqual([]);
  });
});
