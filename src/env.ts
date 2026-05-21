import fs from "node:fs/promises";
import path from "node:path";
import dotenv from "dotenv";
import { ensureDir, pathExists, writeTextAtomic } from "./fs-json.js";
import { globalPaths } from "./paths.js";

export const linearApiKeyEnvName = "TASK_OS_LINEAR_API_KEY";
export const taskOsEnvFileEnvName = "TASK_OS_ENV_FILE";

export type EnvSource = "process.env" | "TASK_OS_ENV_FILE" | "~/.task-os/.env" | "none";

export type EnvLoadResult = {
  source: EnvSource;
  path?: string;
};

export type EnvFileCheck = {
  path: string;
  exists: boolean;
  secure: boolean;
  mode?: string;
};

export type LinearApiKeyImportResult = {
  envPath: string;
  source: "process.env" | "env_file";
  sourcePath?: string;
  checkedPaths: string[];
};

const envExample = `# task-os secrets
# Copy this file to ~/.task-os/.env or run:
#   printf '%s' 'lin_api_...' | task setup linear --api-key-stdin

TASK_OS_LINEAR_API_KEY=lin_api_replace_me
`;

let lastLoad: EnvLoadResult | undefined;
let lastLoadedApiKey: string | undefined;

export function loadTaskOsEnv(): EnvLoadResult {
  const currentApiKey = process.env[linearApiKeyEnvName];
  if (lastLoad && currentApiKey && currentApiKey === lastLoadedApiKey) return lastLoad;

  const hadProcessEnv = Boolean(process.env[linearApiKeyEnvName]);
  const explicitPath = process.env[taskOsEnvFileEnvName];
  const envPath = explicitPath ? path.resolve(explicitPath) : globalPaths().env;

  dotenv.config({ path: envPath, override: false, quiet: true });

  if (hadProcessEnv) {
    lastLoad = { source: "process.env" };
  } else if (process.env[linearApiKeyEnvName]) {
    lastLoad = {
      source: explicitPath ? "TASK_OS_ENV_FILE" : "~/.task-os/.env",
      path: envPath,
    };
  } else {
    lastLoad = { source: "none", path: envPath };
  }
  lastLoadedApiKey = process.env[linearApiKeyEnvName];
  return lastLoad;
}

export function currentEnvSource(): EnvLoadResult {
  return loadTaskOsEnv();
}

export async function ensureEnvExample(): Promise<string> {
  const paths = globalPaths();
  await ensureDir(paths.home);
  if (!(await pathExists(paths.envExample))) {
    await writeTextAtomic(paths.envExample, envExample);
  }
  return paths.envExample;
}

export async function writeEnvExample(): Promise<string> {
  const paths = globalPaths();
  await ensureDir(paths.home);
  await writeTextAtomic(paths.envExample, envExample);
  return paths.envExample;
}

export async function writeLinearApiKeyEnv(apiKey: string): Promise<string> {
  const trimmed = apiKey.trim();
  if (!trimmed) throw new Error(`${linearApiKeyEnvName} cannot be empty`);
  const paths = globalPaths();
  await ensureDir(paths.home);
  const existing = (await pathExists(paths.env)) ? await fs.readFile(paths.env, "utf8") : "";
  await writeTextAtomic(paths.env, upsertEnvValue(existing, linearApiKeyEnvName, quoteEnvValue(trimmed)));
  await fs.chmod(paths.env, 0o600);
  process.env[linearApiKeyEnvName] = trimmed;
  lastLoad = { source: "~/.task-os/.env", path: paths.env };
  lastLoadedApiKey = trimmed;
  return paths.env;
}

export async function importLinearApiKeyFromEnvFiles(options: { cwd?: string; from?: string } = {}): Promise<LinearApiKeyImportResult> {
  const candidates = await resolveEnvImportCandidates(options);
  const checkedPaths = candidates.map((candidate) => candidate.path);
  let apiKey = process.env[linearApiKeyEnvName]?.trim();
  let source: LinearApiKeyImportResult["source"] = "process.env";
  let sourcePath: string | undefined;

  for (const candidate of candidates) {
    if (!(await pathExists(candidate.path))) continue;
    const parsed = dotenv.parse(await fs.readFile(candidate.path, "utf8"));
    const value = parsed[linearApiKeyEnvName]?.trim();
    if (value) {
      apiKey = value;
      source = "env_file";
      sourcePath = candidate.path;
    }
  }

  if (!apiKey) {
    throw new Error(`${linearApiKeyEnvName} was not found in process.env or env files: ${checkedPaths.join(", ")}`);
  }

  return {
    envPath: await writeLinearApiKeyEnv(apiKey),
    source,
    sourcePath,
    checkedPaths,
  };
}

export async function checkDefaultEnvFile(): Promise<EnvFileCheck> {
  const envPath = globalPaths().env;
  if (!(await pathExists(envPath))) {
    return { path: envPath, exists: false, secure: true };
  }
  const stat = await fs.stat(envPath);
  const mode = stat.mode & 0o777;
  return {
    path: envPath,
    exists: true,
    secure: (mode & 0o077) === 0,
    mode: `0${mode.toString(8)}`,
  };
}

function quoteEnvValue(value: string): string {
  if (/^[A-Za-z0-9_./:@-]+$/.test(value)) return value;
  return JSON.stringify(value);
}

async function resolveEnvImportCandidates(options: { cwd?: string; from?: string }): Promise<Array<{ path: string }>> {
  if (options.from) {
    const resolved = path.resolve(options.cwd ?? process.cwd(), options.from);
    if (await pathExists(resolved)) {
      const stat = await fs.stat(resolved);
      if (stat.isDirectory()) return (await discoverEnvFilesInDirectory(resolved)).map((item) => ({ path: item }));
    }
    return [{ path: resolved }];
  }

  const cwd = path.resolve(options.cwd ?? process.cwd());
  const candidates = [
    process.env[taskOsEnvFileEnvName] ? path.resolve(process.env[taskOsEnvFileEnvName] as string) : undefined,
    globalPaths().env,
    ...(await discoverEnvFilesInDirectory(cwd)),
  ].filter((item): item is string => Boolean(item));

  return [...new Set(candidates)].map((item) => ({ path: item }));
}

async function discoverEnvFilesInDirectory(directory: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .filter((name) => name === ".env" || name.startsWith(".env."))
      .filter((name) => !name.endsWith(".example") && !name.endsWith(".sample") && !name.endsWith(".template"))
      .sort()
      .map((name) => path.join(directory, name));
  } catch {
    return [];
  }
}

function upsertEnvValue(existing: string, key: string, value: string): string {
  const assignment = `${key}=${value}`;
  const keyPattern = new RegExp(`^\\s*(?:export\\s+)?${escapeRegExp(key)}\\s*=`);
  const lines = existing.length > 0 ? existing.split(/\r?\n/) : [];
  let replaced = false;
  const next = lines.map((line) => {
    if (!replaced && keyPattern.test(line)) {
      replaced = true;
      return assignment;
    }
    return line;
  });
  while (next.length > 0 && next.at(-1) === "") next.pop();
  if (!replaced) next.push(assignment);
  return `${next.join("\n")}\n`;
}

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
