import path from "node:path";
import YAML from "yaml";
import {
  configSchema,
  defaultConfig,
  reposSchema,
  sessionIndexSchema,
  type ReposFile,
  type SessionIndexEntry,
  type SessionIndexFile,
  type TaskOsConfig,
} from "./schemas.js";
import { ensureEnvExample } from "./env.js";
import { ensureDir, pathExists, readJson, readText, writeJsonAtomic, writeTextAtomic } from "./fs-json.js";
import { agentDir, globalPaths, sessionsDir } from "./paths.js";
import { nowIso } from "./time.js";

export async function initGlobal(): Promise<string> {
  const paths = globalPaths();
  await ensureDir(paths.home);
  await ensureDir(paths.logsDir);
  await ensureDir(paths.templatesDir);
  await ensureEnvExample();

  if (!(await pathExists(paths.config))) {
    await writeTextAtomic(paths.config, YAML.stringify(defaultConfig()));
  }
  if (!(await pathExists(paths.repos))) {
    await writeJsonAtomic(paths.repos, { repos: [] satisfies string[] });
  }
  if (!(await pathExists(paths.sessionIndex))) {
    await writeJsonAtomic(paths.sessionIndex, { sessions: [] satisfies SessionIndexEntry[] });
  }
  if (!(await pathExists(paths.outbox))) {
    await writeTextAtomic(paths.outbox, "");
  }

  return paths.home;
}

export async function loadConfig(): Promise<TaskOsConfig> {
  await initGlobal();
  const text = await readText(globalPaths().config);
  const parsed = YAML.parse(text ?? "") as unknown;
  return configSchema.parse(parsed);
}

export async function readRepos(): Promise<ReposFile> {
  await initGlobal();
  return readJson(globalPaths().repos, reposSchema, { repos: [] });
}

export async function writeRepos(repos: ReposFile): Promise<void> {
  await writeJsonAtomic(globalPaths().repos, reposSchema.parse(repos));
}

export async function registerRepo(repoPath: string): Promise<void> {
  await initGlobal();
  const absoluteRepo = path.resolve(repoPath);
  await ensureDir(agentDir(absoluteRepo));
  await ensureDir(sessionsDir(absoluteRepo));

  const repos = await readRepos();
  if (!repos.repos.includes(absoluteRepo)) {
    repos.repos.push(absoluteRepo);
    repos.repos.sort();
    await writeRepos(repos);
  }
}

export async function readSessionIndex(): Promise<SessionIndexFile> {
  await initGlobal();
  return readJson(globalPaths().sessionIndex, sessionIndexSchema, { sessions: [] });
}

export async function upsertSessionIndex(entry: SessionIndexEntry): Promise<void> {
  const index = await readSessionIndex();
  const nextEntry = { ...entry, updated_at: entry.updated_at || nowIso() };
  const existing = index.sessions.findIndex((item) => item.session_id === entry.session_id);
  if (existing >= 0) {
    index.sessions[existing] = nextEntry;
  } else {
    index.sessions.push(nextEntry);
  }
  index.sessions.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  await writeJsonAtomic(globalPaths().sessionIndex, sessionIndexSchema.parse(index));
}

export async function updateSessionIndexPartial(
  sessionId: string,
  update: Partial<SessionIndexEntry>,
): Promise<void> {
  const index = await readSessionIndex();
  const existing = index.sessions.findIndex((item) => item.session_id === sessionId);
  if (existing < 0) return;
  index.sessions[existing] = {
    ...index.sessions[existing],
    ...update,
    updated_at: update.updated_at ?? nowIso(),
  };
  await writeJsonAtomic(globalPaths().sessionIndex, sessionIndexSchema.parse(index));
}
