import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface AppConfig {
  port: number;
  host: string;
  dataDir: string;
  jwtSecret: string;
  demoSeed: boolean;
  nodeEnv: string;
  cookieSecure: boolean | undefined;
  corsOrigins: string[];
  chromiumExecutablePath: string | undefined;
  wecomApiProxy: string | undefined;
  appVersion: string;
}

export interface ConfigOverrides {
  dataDir?: string;
  demoSeed?: boolean;
  jwtSecret?: string;
  cookieSecure?: boolean;
  corsOrigins?: string[];
}

/**
 * Probes standard Chromium/Chrome binary locations in priority order.
 */
export function detectChromiumExecutablePath(): string | undefined {
  const candidates = [
    process.env.CHROMIUM_EXECUTABLE_PATH,
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ];

  for (const candidate of candidates) {
    if (candidate && candidate.trim().length > 0 && fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return undefined;
}

function resolveJwtSecret(dataDir: string, explicitSecret?: string): string {
  const envOrExplicit = explicitSecret?.trim() || process.env.JWT_SECRET?.trim();
  if (envOrExplicit) {
    return envOrExplicit;
  }

  const secretDir = path.join(dataDir, 'db');
  const secretPath = path.join(secretDir, '.jwt-secret');
  fs.mkdirSync(secretDir, { recursive: true });

  if (fs.existsSync(secretPath)) {
    const stored = fs.readFileSync(secretPath, 'utf8').trim();
    if (stored.length >= 32) {
      return stored;
    }
  }

  const generated = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(secretPath, `${generated}\n`, { encoding: 'utf8', mode: 0o600 });
  return generated;
}

function parseOptionalBoolean(raw: string | undefined): boolean | undefined {
  const normalized = raw?.trim().toLowerCase();
  if (normalized === 'true') {
    return true;
  }
  if (normalized === 'false') {
    return false;
  }
  return undefined;
}

const DEFAULT_CAPACITOR_ORIGINS = [
  'http://localhost',
  'https://localhost',
  'capacitor://localhost',
] as const;

function resolveCorsOrigins(explicitOrigins?: string[]): string[] {
  const merged = new Set<string>(DEFAULT_CAPACITOR_ORIGINS);
  const rawList = explicitOrigins ?? (process.env.CORS_ORIGINS ? process.env.CORS_ORIGINS.split(',') : []);

  for (const item of rawList) {
    const normalized = item.trim().replace(/\/+$/, '');
    if (normalized && normalized !== '*') {
      merged.add(normalized);
    }
  }

  return Array.from(merged);
}

/**
 * Loads server configuration from environment variables and optional overrides.
 */
export function loadConfig(overrides: ConfigOverrides = {}): AppConfig {
  const rawDataDir = overrides.dataDir ?? process.env.DATA_DIR ?? path.join(process.cwd(), 'data');
  const dataDir = path.resolve(rawDataDir);
  const parsedPort = Number.parseInt(process.env.PORT ?? '3000', 10);

  return {
    port: Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 3000,
    host: process.env.HOST ?? '0.0.0.0',
    dataDir,
    jwtSecret: resolveJwtSecret(dataDir, overrides.jwtSecret),
    demoSeed: overrides.demoSeed ?? process.env.DEMO_SEED !== 'false',
    nodeEnv: process.env.NODE_ENV ?? 'development',
    cookieSecure: overrides.cookieSecure ?? parseOptionalBoolean(process.env.COOKIE_SECURE),
    corsOrigins: resolveCorsOrigins(overrides.corsOrigins),
    chromiumExecutablePath: detectChromiumExecutablePath(),
    wecomApiProxy: process.env.WECOM_API_PROXY?.trim() || undefined,
    appVersion: process.env.APP_VERSION?.trim() || '0.1.0',
  };
}
