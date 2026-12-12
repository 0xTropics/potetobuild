export interface RuntimeEnvViolation {
  key: string;
  reason: string;
}

export interface RuntimeEnvCheckOptions {
  allowedHosts?: string[];
  dbUrlKeys?: string[];
  backendUrlKeys?: string[];
  liveKeyPrefixes?: string[];
}

export interface RuntimeEnvCheckResult {
  safe: boolean;
  violations: RuntimeEnvViolation[];
}

const DEFAULT_LIVE_KEY_PREFIXES = ["sk_live_", "pk_live_", "rk_live_", "whsec_live_"];
const DEFAULT_DB_URL_KEYS = [
  "DATABASE_URL",
  "DIRECT_URL",
  "POSTGRES_URL",
  "POSTGRES_PRISMA_URL",
  "POSTGRES_URL_NON_POOLING",
  "MONGODB_URI",
  "REDIS_URL",
];
const DEFAULT_BACKEND_URL_KEYS = [
  "SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_URL",
  "EXPO_PUBLIC_SUPABASE_URL",
  "CONVEX_URL",
  "NEXT_PUBLIC_CONVEX_URL",
  "UPSTASH_REDIS_REST_URL",
  "TURSO_DATABASE_URL",
  "LIBSQL_URL",
  "PLANETSCALE_DATABASE_URL",
];
const CLOUD_HOST_SUFFIXES = [
  ".supabase.co",
  ".neon.tech",
  ".rds.amazonaws.com",
  ".planetscale.com",
  ".upstash.io",
  ".convex.cloud",
  ".turso.io",
];
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "0.0.0.0"]);

function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/^\[(.*)\]$/, "$1");
}

function isLocalHost(host: string, allowedHosts: ReadonlySet<string>): boolean {
  const normalized = normalizeHost(host);
  return LOCAL_HOSTS.has(normalized) || normalized.endsWith(".localhost") || allowedHosts.has(normalized);
}

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function describeHost(url: URL, raw: string): string {
  const credentialsMisparsed = raw.includes("@") && url.username === "" && url.password === "";
  return credentialsMisparsed ? "a non-local host" : `non-local host "${normalizeHost(url.hostname)}"`;
}

function localUrlViolation(value: string, allowedHosts: ReadonlySet<string>): string | null {
  const trimmed = value.trim();
  if (trimmed === "" || trimmed === ":memory:" || trimmed.toLowerCase().startsWith("file:")) return null;

  const url = parseUrl(trimmed);
  if (!url) return "value is not a parseable URL, so it cannot be confirmed as local";

  const socketHosts = url.searchParams.getAll("host").map((h) => h.trim());
  const queryHosts = socketHosts.filter((h) => !h.startsWith("/"));
  if (url.hostname === "" && socketHosts.length === 0) {
    return "URL names no host or local socket path, so it cannot be confirmed as local";
  }
  if (url.hostname !== "" && !isLocalHost(url.hostname, allowedHosts)) {
    return `points at ${describeHost(url, trimmed)}`;
  }
  const remoteQueryHost = queryHosts.find((h) => !isLocalHost(h, allowedHosts));
  if (remoteQueryHost !== undefined) {
    return `'host' parameter points at non-local host "${normalizeHost(remoteQueryHost)}"`;
  }
  return null;
}

function cloudHostViolation(value: string, allowedHosts: ReadonlySet<string>): string | null {
  const trimmed = value.trim();
  const url = parseUrl(trimmed);
  if (!url || url.hostname === "") return null;
  const host = normalizeHost(url.hostname);
  if (isLocalHost(host, allowedHosts)) return null;
  const suffix = CLOUD_HOST_SUFFIXES.find((s) => host.endsWith(s) || host === s.slice(1));
  return suffix ? `points at hosted service (${suffix}) via ${describeHost(url, trimmed)}` : null;
}

/**
 * Inspect `env` (default `process.env`) for live payment keys and database or hosted-backend URLs that point
 * outside the local machine. Violations name only the variable and a reason; they never include its value,
 * credentials, or tokens.
 */
export function checkRuntimeEnv(
  env: Record<string, string | undefined> = process.env,
  options: RuntimeEnvCheckOptions = {}
): RuntimeEnvCheckResult {
  const allowedHosts = new Set((options.allowedHosts ?? []).map(normalizeHost));
  const liveKeyPrefixes = options.liveKeyPrefixes ?? DEFAULT_LIVE_KEY_PREFIXES;
  const localOnlyKeys = new Set([
    ...DEFAULT_DB_URL_KEYS,
    ...DEFAULT_BACKEND_URL_KEYS,
    ...(options.dbUrlKeys ?? []),
    ...(options.backendUrlKeys ?? []),
  ]);

  const violations: RuntimeEnvViolation[] = [];
  for (const key of Object.keys(env).sort()) {
    const value = env[key];
    if (value === undefined) continue;

    const livePrefix = liveKeyPrefixes.find((prefix) => prefix.length > 0 && value.trim().startsWith(prefix));
    if (livePrefix !== undefined) {
      violations.push({ key, reason: `value is a live payment key (prefix ${livePrefix})` });
    }

    const urlReason = localOnlyKeys.has(key)
      ? localUrlViolation(value, allowedHosts)
      : key.endsWith("_URL")
        ? cloudHostViolation(value, allowedHosts)
        : null;
    if (urlReason !== null) violations.push({ key, reason: urlReason });
  }
  return { safe: violations.length === 0, violations };
}

/**
 * Throw if `checkRuntimeEnv` finds any violation, listing each variable and reason (never its value).
 */
export function assertSafeRuntimeEnv(
  env: Record<string, string | undefined> = process.env,
  options: RuntimeEnvCheckOptions = {}
): void {
  const { safe, violations } = checkRuntimeEnv(env, options);
  if (safe) return;
  throw new Error(
    [
      "Refusing to run runtime verification against live or shared services:",
      ...violations.map((v) => `  - ${v.key}: ${v.reason}`),
      "Point these variables at a local or isolated test environment (local database, test-mode keys) before running verify:runtime.",
    ].join("\n")
  );
}
