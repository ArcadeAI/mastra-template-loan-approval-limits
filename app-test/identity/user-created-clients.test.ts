/**
 * Only the configured OAuth clients may exist. The API takes any token this
 * identity provider issued, and the approval limits and the masking are applied
 * by the Arcade hooks in front of it, so a client of somebody's own is a way
 * around both. Better Auth lets any signed-in user create one unless
 * `clientPrivileges` says otherwise, `allowDynamicClientRegistration: false` or not.
 */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readConfig } from "../../lib/identity/provider/config.ts";
import { openPeople, removePerson } from "../../lib/identity/provider/db.ts";
import { openIdentityProvider, type IdentityProvider } from "../../lib/identity/provider/server.ts";
import { DEMO_PEOPLE } from "../demo-cast.ts";

const bob = DEMO_PEOPLE.find((person) => person.key === "sam")!;
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

async function seeded() {
  const dir = mkdtempSync(join(tmpdir(), "cg-idp-clients-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const config = readConfig({ IDP_DB_PATH: join(dir, "idp.db"), BETTER_AUTH_SECRET: "test-secret-".padEnd(48, "x") });
  const people = DEMO_PEOPLE.map(({ name, email, password }) => ({ name, email, password }));
  (await openPeople(config.dbPath, people)).close();
  const boot = async () => {
    const provider = await openIdentityProvider(config);
    cleanups.push(() => provider.close());
    return provider;
  };
  return { config, boot };
}

async function signIn({ fetch, config }: IdentityProvider): Promise<string> {
  const response = await fetch(
    new Request(`${config.baseURL}/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: config.baseURL },
      body: JSON.stringify({ email: bob.email, password: bob.password }),
    }),
  );
  expect(response.status).toBe(200);
  return response.headers.getSetCookie().map((cookie) => cookie.split(";")[0]).join("; ");
}

describe("a signed-in user", () => {
  test("cannot create, list, read, change, rotate or delete an OAuth client", async () => {
    const { config, boot } = await seeded();
    const provider = await boot();
    const headers = { "content-type": "application/json", origin: config.baseURL, cookie: await signIn(provider) };
    const db = await openPeople(config.dbPath);
    cleanups.push(() => db.close());
    const rows = () => db.query<{ clientId: string }, []>('SELECT * FROM "oauthClient"').all();
    const before = rows();
    expect(before).toHaveLength(1);
    const client_id = before[0]!.clientId;

    const calls: Array<[method: string, path: string, body?: unknown]> = [
      ["POST", "/oauth2/create-client", { redirect_uris: ["https://client.example/callback"] }],
      ["GET", "/oauth2/get-clients"],
      ["GET", `/oauth2/get-client?client_id=${client_id}`],
      ["POST", "/oauth2/update-client", { client_id, update: { client_name: "Mine" } }],
      ["POST", "/oauth2/client/rotate-secret", { client_id }],
      ["POST", "/oauth2/delete-client", { client_id }],
    ];
    for (const [method, path, body] of calls) {
      const response = await provider.fetch(
        new Request(`${config.baseURL}${path}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) }),
      );
      expect([path, response.status]).toEqual([path, 401]);
    }
    expect(rows()).toEqual(before);
  });
});

describe("a client a user created on an earlier build", () => {
  test("is deleted at boot with its tokens, and the configured client keeps its own", async () => {
    const { config, boot } = await seeded();
    const first = await boot();
    first.close();
    cleanups.pop();

    const db = await openPeople(config.dbPath);
    cleanups.push(() => db.close());
    const { id: userId } = db.query<{ id: string }, [string]>('SELECT "id" FROM "user" WHERE "email" = ?').get(bob.email)!;
    const configured = db.query<{ clientId: string }, []>('SELECT * FROM "oauthClient"').get()!;
    const now = new Date().toISOString();
    const later = new Date(Date.now() + 3_600_000).toISOString();
    // Named after the real one, which is the name an old row is adopted by.
    db.query(
      `INSERT INTO "oauthClient" ("id", "clientId", "name", "redirectUris", "userId", "createdAt", "updatedAt")
       VALUES ('theirs', 'client-theirs', 'Arcade', '[]', ?, ?, ?)`,
    ).run(userId, now, now);
    for (const clientId of ["client-theirs", configured.clientId]) {
      db.query(
        `INSERT INTO "oauthRefreshToken" ("id", "token", "clientId", "userId", "expiresAt", "createdAt", "scopes") VALUES (?, ?, ?, ?, ?, ?, 'openid')`,
      ).run(`r-${clientId}`, `r-${clientId}`, clientId, userId, later, now);
      db.query(
        `INSERT INTO "oauthAccessToken" ("id", "token", "clientId", "userId", "expiresAt", "createdAt", "scopes") VALUES (?, ?, ?, ?, ?, ?, 'openid')`,
      ).run(`a-${clientId}`, `a-${clientId}`, clientId, userId, later, now);
      db.query(
        `INSERT INTO "oauthConsent" ("id", "clientId", "userId", "scopes", "createdAt", "updatedAt") VALUES (?, ?, ?, 'openid', ?, ?)`,
      ).run(`c-${clientId}`, clientId, userId, now, now);
    }
    // Owning it is also what kept the person from being removed.
    expect(() => removePerson(db, bob.email)).toThrow(/owns an OAuth client/);

    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      await boot();
      expect(log.mock.calls.flat().join("\n")).toContain('removed OAuth client client-theirs ("Arcade")');
    } finally {
      log.mockRestore();
    }

    expect(db.query<{ clientId: string }, []>('SELECT * FROM "oauthClient"').all()).toEqual([configured]);
    for (const table of ["oauthAccessToken", "oauthRefreshToken", "oauthConsent"]) {
      expect([table, db.query(`SELECT "clientId" FROM "${table}"`).all()]).toEqual([table, [{ clientId: configured.clientId }]]);
    }
    expect(removePerson(db, bob.email)?.accessTokens).toBe(1);
  });
});
