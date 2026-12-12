import { describe, expect, it } from "vitest";
import { assertSafeRuntimeEnv, checkRuntimeEnv } from "../src/core/env-guard.js";

function violationKeys(env: Record<string, string | undefined>, options = {}): string[] {
  return checkRuntimeEnv(env, options).violations.map((v) => v.key);
}

describe("checkRuntimeEnv", () => {
  it("accepts an empty env and local or isolated database URLs", () => {
    expect(checkRuntimeEnv({})).toEqual({ safe: true, violations: [] });

    const safe = checkRuntimeEnv({
      DATABASE_URL: "postgres://user:pass@localhost:5432/app",
      DIRECT_URL: "postgresql://user:pass@127.0.0.1/app",
      POSTGRES_URL: "postgres://[::1]:5432/app",
      POSTGRES_PRISMA_URL: "postgres://0.0.0.0/app",
      POSTGRES_URL_NON_POOLING: "postgres:///app?host=/var/run/postgresql",
      MONGODB_URI: "mongodb://db.localhost:27017/app",
      REDIS_URL: "",
      SQLITE_URL: "file:./dev.db",
      UNSET_URL: undefined,
    });
    expect(safe).toEqual({ safe: true, violations: [] });

    expect(violationKeys({ DATABASE_URL: "file:./dev.db" })).toEqual([]);
    expect(violationKeys({ DATABASE_URL: ":memory:" })).toEqual([]);
    expect(violationKeys({ DATABASE_URL: "postgres:///app?host=/tmp" })).toEqual([]);
    expect(violationKeys({ DATABASE_URL: "   " })).toEqual([]);
    expect(violationKeys({ DATABASE_URL: "postgres://LOCALHOST/app" })).toEqual([]);
  });

  it("rejects remote, socket-less, and unparseable database URLs", () => {
    expect(violationKeys({ DATABASE_URL: "postgres://user:pass@db.example.com:5432/app" })).toEqual(["DATABASE_URL"]);
    expect(violationKeys({ REDIS_URL: "rediss://:token@cache.internal:6380" })).toEqual(["REDIS_URL"]);
    expect(violationKeys({ MONGODB_URI: "mongodb+srv://u:p@cluster0.abcd.mongodb.net/app" })).toEqual(["MONGODB_URI"]);
    expect(violationKeys({ DATABASE_URL: "postgres:///app?host=db.example.com" })).toEqual(["DATABASE_URL"]);
    expect(violationKeys({ DATABASE_URL: "postgres://localhost/app?host=db.example.com" })).toEqual(["DATABASE_URL"]);
    expect(violationKeys({ DATABASE_URL: "postgres:///app" })).toEqual(["DATABASE_URL"]);
    expect(violationKeys({ DATABASE_URL: "mongodb://a.example.com:27017,b.example.com:27017/app" })).toEqual([
      "DATABASE_URL",
    ]);
    expect(violationKeys({ DATABASE_URL: "not a url" })).toEqual(["DATABASE_URL"]);
  });

  it("honours allowedHosts and extra dbUrlKeys", () => {
    expect(
      violationKeys({ DATABASE_URL: "postgres://u:p@db:5432/app" }, { allowedHosts: ["DB"] })
    ).toEqual([]);
    expect(violationKeys({ ANALYTICS_DB: "postgres://u:p@warehouse.example.com/app" })).toEqual([]);
    expect(
      violationKeys({ ANALYTICS_DB: "postgres://u:p@warehouse.example.com/app" }, { dbUrlKeys: ["ANALYTICS_DB"] })
    ).toEqual(["ANALYTICS_DB"]);
  });

  it("rejects hosted backend URLs and any *_URL pointing at a known cloud host", () => {
    expect(violationKeys({ NEXT_PUBLIC_SUPABASE_URL: "https://abcd.supabase.co" })).toEqual([
      "NEXT_PUBLIC_SUPABASE_URL",
    ]);
    expect(violationKeys({ CONVEX_URL: "https://happy-otter-123.convex.cloud" })).toEqual(["CONVEX_URL"]);
    expect(violationKeys({ SUPABASE_URL: "https://api.example.com" })).toEqual(["SUPABASE_URL"]);
    expect(violationKeys({ SUPABASE_URL: "http://127.0.0.1:54321" })).toEqual([]);
    expect(violationKeys({ EXPO_PUBLIC_SUPABASE_URL: "https://api.example.com" })).toEqual([
      "EXPO_PUBLIC_SUPABASE_URL",
    ]);
    expect(violationKeys({ EXPO_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321" })).toEqual([]);
    expect(violationKeys({ TURSO_DATABASE_URL: "file:local.db" })).toEqual([]);
    expect(violationKeys({ SUPABASE_URL: "https://staging.example.com" }, { allowedHosts: ["staging.example.com"] })).toEqual(
      []
    );
    expect(violationKeys({ MY_API_URL: "https://api.example.com" })).toEqual([]);
    expect(violationKeys({ MY_API_URL: "https://api.example.com" }, { backendUrlKeys: ["MY_API_URL"] })).toEqual([
      "MY_API_URL",
    ]);

    for (const host of [
      "abc.supabase.co",
      "ep-x.us-east-2.aws.neon.tech",
      "db.cluster.us-east-1.rds.amazonaws.com",
      "aws.connect.psdb.planetscale.com",
      "eu1-fine-cat.upstash.io",
      "quiet-fox.convex.cloud",
      "db-org.turso.io",
    ]) {
      expect(violationKeys({ CUSTOM_STORE_URL: `https://${host}/x` }), host).toEqual(["CUSTOM_STORE_URL"]);
    }
    expect(violationKeys({ CUSTOM_STORE_URL: "not a url" })).toEqual([]);
  });

  it("rejects live payment keys in any variable, with overridable prefixes", () => {
    expect(violationKeys({ STRIPE_SECRET_KEY: "sk_live_abc123" })).toEqual(["STRIPE_SECRET_KEY"]);
    expect(violationKeys({ NEXT_PUBLIC_STRIPE_KEY: "  pk_live_abc123" })).toEqual(["NEXT_PUBLIC_STRIPE_KEY"]);
    expect(violationKeys({ STRIPE_RESTRICTED: "rk_live_abc" })).toEqual(["STRIPE_RESTRICTED"]);
    expect(violationKeys({ HOOK: "whsec_live_abc" })).toEqual(["HOOK"]);
    expect(violationKeys({ STRIPE_SECRET_KEY: "sk_test_abc123" })).toEqual([]);
    expect(violationKeys({ PAY_KEY: "live_key_abc" }, { liveKeyPrefixes: ["live_key_"] })).toEqual(["PAY_KEY"]);
    expect(violationKeys({ STRIPE_SECRET_KEY: "sk_live_abc" }, { liveKeyPrefixes: ["live_key_"] })).toEqual([]);
  });

  it("never echoes secret values, passwords, or userinfo in violations", () => {
    const secrets = ["hunter2pass", "sk_live_SUPERSECRET", "tok3nvalue", "adminuser"];
    const result = checkRuntimeEnv({
      DATABASE_URL: "postgres://adminuser:hunter2pass@db.example.com:5432/app",
      DIRECT_URL: "postgres://adminuser:123/hunter2pass@db.example.com/app",
      STRIPE_SECRET_KEY: "sk_live_SUPERSECRET",
      SUPABASE_URL: "https://adminuser:tok3nvalue@abcd.supabase.co",
      REDIS_URL: "tok3nvalue garbage hunter2pass",
    });
    expect(result.safe).toBe(false);
    expect(result.violations.map((v) => v.key).sort()).toEqual(
      ["DATABASE_URL", "DIRECT_URL", "REDIS_URL", "STRIPE_SECRET_KEY", "SUPABASE_URL"].sort()
    );
    const serialized = JSON.stringify(result);
    for (const secret of secrets) expect(serialized).not.toContain(secret);
    expect(result.violations.find((v) => v.key === "DATABASE_URL")?.reason).toContain("db.example.com");
    expect(result.violations.find((v) => v.key === "STRIPE_SECRET_KEY")?.reason).toContain("sk_live_");
  });
});

describe("assertSafeRuntimeEnv", () => {
  it("returns quietly for a safe env and throws one error listing every violation without secrets", () => {
    expect(() => assertSafeRuntimeEnv({ DATABASE_URL: "postgres://localhost/app" })).not.toThrow();

    let message = "";
    try {
      assertSafeRuntimeEnv({
        DATABASE_URL: "postgres://adminuser:hunter2pass@db.example.com/app",
        STRIPE_SECRET_KEY: "sk_live_SUPERSECRET",
      });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain("DATABASE_URL");
    expect(message).toContain("STRIPE_SECRET_KEY");
    expect(message).toMatch(/local|isolated/i);
    expect(message).toContain("verify:runtime");
    for (const secret of ["hunter2pass", "SUPERSECRET", "adminuser"]) expect(message).not.toContain(secret);
  });

  it("defaults to process.env", () => {
    const previous = process.env.PB_GUARD_TEST_KEY;
    process.env.PB_GUARD_TEST_KEY = "sk_live_fromprocess";
    try {
      expect(checkRuntimeEnv().violations.some((v) => v.key === "PB_GUARD_TEST_KEY")).toBe(true);
      expect(() => assertSafeRuntimeEnv()).toThrow(/PB_GUARD_TEST_KEY/);
    } finally {
      if (previous === undefined) delete process.env.PB_GUARD_TEST_KEY;
      else process.env.PB_GUARD_TEST_KEY = previous;
    }
  });
});
