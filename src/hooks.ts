import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { loadConfig, readRepos, registerRepo } from "./config.js";
import { ensureDir, pathExists, readJson, readText, writeJsonAtomic, writeTextAtomic } from "./fs-json.js";
import { LinearClient } from "./linear.js";
import {
  agentSessionDir,
  agentSessionMappingPath,
  codexHooksPath,
  currentSessionPath,
  sessionPaths,
} from "./paths.js";
import {
  currentSession,
  endSession,
  listRepoSessions,
  loadSession,
  logSession,
  startSession,
} from "./session.js";
import type { SessionState } from "./schemas.js";
import { nowIso } from "./time.js";

export const hookAgents = ["claude-code", "codex"] as const;
export type HookAgent = (typeof hookAgents)[number];

export const hookEvents = ["SessionStart", "UserPromptSubmit", "Stop", "SessionEnd"] as const;
export type HookEvent = (typeof hookEvents)[number];

export type HookTarget = "claude" | "codex";

export type InstallLocalHooksOptions = {
  targets?: HookTarget[];
  cliPath?: string;
};

export type InstallLocalHooksResult = {
  repoPath: string;
  installed: Array<{ target: HookTarget; path: string }>;
  messages: string[];
};

export type RunHookOptions = {
  agent: HookAgent;
  event: HookEvent;
  inputText: string;
};

export type RunHookResult = {
  stdout?: string;
};

const hookTimeoutSeconds: Record<HookEvent, number> = {
  SessionStart: 10,
  UserPromptSubmit: 30,
  Stop: 10,
  SessionEnd: 10,
};

const agentSessionMappingSchema = z.object({
  agent: z.enum(hookAgents),
  external_session_id: z.string(),
  task_os_session_id: z.string(),
  repo_path: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
  last_event: z.string().optional(),
  last_prompt: z.string().optional(),
});
type AgentSessionMapping = z.infer<typeof agentSessionMappingSchema>;

type LooseJson = Record<string, unknown>;

type HookHandler = {
  type?: string;
  command?: string;
  timeout?: number;
  timeoutSec?: number;
  [key: string]: unknown;
};

type HookMatcherGroup = {
  matcher?: string;
  hooks?: HookHandler[];
  [key: string]: unknown;
};

export function parseHookAgent(input: string): HookAgent {
  if ((hookAgents as readonly string[]).includes(input)) return input as HookAgent;
  throw new Error(`Invalid hook agent "${input}". Expected one of: ${hookAgents.join("|")}`);
}

export function parseHookEvent(input: string): HookEvent {
  if ((hookEvents as readonly string[]).includes(input)) return input as HookEvent;
  throw new Error(`Invalid hook event "${input}". Expected one of: ${hookEvents.join("|")}`);
}

export function parseHookTargets(input?: string | boolean): HookTarget[] {
  if (input === false) return [];
  if (input === undefined || input === true) return ["claude", "codex"];
  const parsed = input
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  const targets = parsed.map((item) => {
    if (item === "claude" || item === "codex") return item;
    throw new Error(`Invalid hook target "${item}". Expected claude,codex`);
  });
  return [...new Set(targets)];
}

export async function installLocalHooks(
  repoPath: string,
  options: InstallLocalHooksOptions = {},
): Promise<InstallLocalHooksResult> {
  const absoluteRepo = path.resolve(repoPath);
  await registerRepo(absoluteRepo);
  const targets = options.targets ?? ["claude", "codex"];
  const cliPath = options.cliPath ?? resolveCliEntrypoint();
  const installed: InstallLocalHooksResult["installed"] = [];
  const messages: string[] = [];

  await ensureGitInfoExclude(absoluteRepo, ".agent/");

  if (targets.includes("claude")) {
    const settingsPath = path.join(absoluteRepo, ".claude", "settings.local.json");
    await mergeClaudeHooks(settingsPath, cliPath);
    await ensureGitInfoExclude(absoluteRepo, ".claude/settings.local.json");
    installed.push({ target: "claude", path: settingsPath });
  }

  if (targets.includes("codex")) {
    const hooksPath = codexHooksPath();
    await mergeCodexHooks(hooksPath, cliPath);
    installed.push({ target: "codex", path: hooksPath });
    messages.push("Codex hooks may need trust review. Open /hooks in Codex and trust the new task-os hooks.");
  }

  return { repoPath: absoluteRepo, installed, messages };
}

export async function runHook(options: RunHookOptions): Promise<RunHookResult> {
  const input = parseHookInput(options.inputText);
  const repoPath = await resolveRegisteredRepo(input);
  if (!repoPath) return {};

  switch (options.event) {
    case "SessionStart":
      return runSessionStartHook(repoPath, options.agent, input);
    case "UserPromptSubmit":
      return runUserPromptSubmitHook(repoPath, options.agent, input);
    case "Stop":
      await runStopHook(repoPath, options.agent, input);
      return {};
    case "SessionEnd":
      await runSessionEndHook(repoPath, options.agent, input);
      return {};
  }
}

async function mergeClaudeHooks(settingsPath: string, cliPath: string): Promise<void> {
  const settings = await readLooseJson(settingsPath);
  const events: HookEvent[] = ["SessionStart", "UserPromptSubmit", "Stop", "SessionEnd"];
  for (const event of events) {
    mergeHookEvent(settings, event, "claude-code", cliPath);
  }
  await writeJsonAtomic(settingsPath, settings);
}

async function mergeCodexHooks(hooksPath: string, cliPath: string): Promise<void> {
  const config = await readLooseJson(hooksPath);
  const events: HookEvent[] = ["SessionStart", "UserPromptSubmit", "Stop"];
  for (const event of events) {
    mergeHookEvent(config, event, "codex", cliPath);
  }
  await writeJsonAtomic(hooksPath, config);
}

function mergeHookEvent(root: LooseJson, event: HookEvent, agent: HookAgent, cliPath: string): void {
  const hooks = isRecord(root.hooks) ? root.hooks : {};
  const existingGroups = Array.isArray(hooks[event]) ? (hooks[event] as HookMatcherGroup[]) : [];
  const command = taskOsHookCommand(cliPath, agent, event);
  const filteredGroups = existingGroups
    .map((group) => ({
      ...group,
      hooks: Array.isArray(group.hooks)
        ? group.hooks.filter((handler) => !isTaskOsHookHandler(handler, agent, event))
        : group.hooks,
    }))
    .filter((group) => !Array.isArray(group.hooks) || group.hooks.length > 0);

  filteredGroups.push({
    hooks: [
      {
        type: "command",
        command,
        timeout: hookTimeoutSeconds[event],
      },
    ],
  });
  hooks[event] = filteredGroups;
  root.hooks = hooks;
}

function taskOsHookCommand(cliPath: string, agent: HookAgent, event: HookEvent): string {
  return `TASK_OS_HOOK=1 node ${shellQuote(path.resolve(cliPath))} hook run --agent ${agent} --event ${event}`;
}

function isTaskOsHookHandler(handler: HookHandler, agent: HookAgent, event: HookEvent): boolean {
  const command = typeof handler.command === "string" ? handler.command : "";
  return command.includes("TASK_OS_HOOK=1") || command.includes(`hook run --agent ${agent} --event ${event}`);
}

function resolveCliEntrypoint(): string {
  const argvPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
  if (argvPath.endsWith(path.join("dist", "cli.js"))) return argvPath;
  return path.resolve(process.cwd(), "dist", "cli.js");
}

async function runSessionStartHook(repoPath: string, agent: HookAgent, input: LooseJson): Promise<RunHookResult> {
  const session = await findMappedOrActiveSession(repoPath, agent, externalSessionId(input));
  if (!session) return {};
  return { stdout: hookContextOutput("SessionStart", renderContext(session)) };
}

async function runUserPromptSubmitHook(repoPath: string, agent: HookAgent, input: LooseJson): Promise<RunHookResult> {
  const prompt = typeof input.prompt === "string" ? input.prompt : "";
  const externalId = externalSessionId(input);
  const { session, title } = await ensureSessionForPrompt(repoPath, agent, externalId, prompt);
  return { stdout: hookContextOutput("UserPromptSubmit", renderContext(session), title) };
}

async function runStopHook(repoPath: string, agent: HookAgent, input: LooseJson): Promise<void> {
  const session = await findMappedOrActiveSession(repoPath, agent, externalSessionId(input));
  if (!session) return;
  const lastAssistant = typeof input.last_assistant_message === "string" ? input.last_assistant_message.trim() : "";
  await logSession({
    repoPath,
    sessionId: session.session_id,
    kind: "stop_snapshot",
    agent,
    message: compactText(lastAssistant ? `Stop hook reached. Last assistant message: ${lastAssistant}` : "Stop hook reached."),
  });
}

async function runSessionEndHook(repoPath: string, agent: HookAgent, input: LooseJson): Promise<void> {
  if (agent !== "claude-code") return;
  const session = await findMappedOrActiveSession(repoPath, agent, externalSessionId(input));
  if (!session) return;
  const reason = String(input.reason ?? input.source ?? input.stop_reason ?? "other");
  if (reason === "clear" || reason === "resume") {
    await logSession({
      repoPath,
      sessionId: session.session_id,
      kind: "session_end_snapshot",
      agent,
      message: `Claude Code SessionEnd ${reason}; task-os session left active.`,
    });
    return;
  }
  await endSession({
    repoPath,
    sessionId: session.session_id,
    taskStatus: "needs_review",
    summary: `Claude Code SessionEnd: ${reason}`,
  });
}

async function ensureSessionForPrompt(
  repoPath: string,
  agent: HookAgent,
  externalId: string,
  prompt: string,
): Promise<{ session: SessionState; title: string }> {
  const existing = await findMappedSession(repoPath, agent, externalId);
  if (existing) return { session: existing, title: existing.title };

  const active = await findActiveSession(repoPath);
  const title = titleFromPrompt(prompt);
  if (active) {
    await writeAgentSessionMapping(repoPath, agent, externalId, active.session_id, "UserPromptSubmit", prompt);
    return { session: active, title: active.title };
  }

  const linear = await optionalLinearClient();
  const session = await startSession({
    repoPath,
    title,
    type: "coding",
    agent,
    linear,
  });
  await writeAgentSessionMapping(repoPath, agent, externalId, session.session_id, "UserPromptSubmit", prompt);
  return { session, title };
}

async function findMappedOrActiveSession(
  repoPath: string,
  agent: HookAgent,
  externalId: string,
): Promise<SessionState | undefined> {
  return (await findMappedSession(repoPath, agent, externalId)) ?? (await findActiveSession(repoPath));
}

async function findMappedSession(
  repoPath: string,
  agent: HookAgent,
  externalId: string,
): Promise<SessionState | undefined> {
  const mapping = await readAgentSessionMapping(repoPath, agent, externalId);
  if (!mapping) return undefined;
  try {
    return await loadSession(repoPath, mapping.task_os_session_id);
  } catch {
    return undefined;
  }
}

async function findActiveSession(repoPath: string): Promise<SessionState | undefined> {
  const current = await currentSession(repoPath);
  if (current) {
    try {
      const session = await loadSession(repoPath, current.session_id);
      if (isAttachable(session)) return session;
    } catch {
      // Fall back to scanning sessions below.
    }
  }

  const sessions = await listRepoSessions(repoPath);
  return sessions.find(isAttachable);
}

function isAttachable(session: SessionState): boolean {
  return session.session_status === "active" && session.task_status !== "done";
}

async function optionalLinearClient(): Promise<LinearClient | undefined> {
  try {
    return new LinearClient(await loadConfig());
  } catch {
    return undefined;
  }
}

async function resolveRegisteredRepo(input: LooseJson): Promise<string | undefined> {
  const cwd = path.resolve(typeof input.cwd === "string" ? input.cwd : process.cwd());
  const repos = await readRepos();
  return repos.repos
    .map((repo) => path.resolve(repo))
    .sort((a, b) => b.length - a.length)
    .find((repo) => cwd === repo || cwd.startsWith(`${repo}${path.sep}`));
}

async function readAgentSessionMapping(
  repoPath: string,
  agent: HookAgent,
  externalId: string,
): Promise<AgentSessionMapping | undefined> {
  const mappingPath = agentSessionMappingPath(repoPath, agent, mappingId(externalId));
  if (!(await pathExists(mappingPath))) return undefined;
  return readJson(mappingPath, agentSessionMappingSchema, undefined as never);
}

async function writeAgentSessionMapping(
  repoPath: string,
  agent: HookAgent,
  externalId: string,
  taskOsSessionId: string,
  lastEvent: HookEvent,
  prompt?: string,
): Promise<void> {
  const mappingPath = agentSessionMappingPath(repoPath, agent, mappingId(externalId));
  const existing = await readAgentSessionMapping(repoPath, agent, externalId);
  const now = nowIso();
  await ensureDir(agentSessionDir(repoPath, agent));
  await writeJsonAtomic(
    mappingPath,
    agentSessionMappingSchema.parse({
      agent,
      external_session_id: externalId,
      task_os_session_id: taskOsSessionId,
      repo_path: repoPath,
      created_at: existing?.created_at ?? now,
      updated_at: now,
      last_event: lastEvent,
      last_prompt: prompt ? compactText(prompt, 500) : existing?.last_prompt,
    }),
  );
}

function externalSessionId(input: LooseJson): string {
  const value = input.session_id ?? input.thread_id ?? input.transcript_path;
  if (typeof value === "string" && value.trim()) return value.trim();
  return `unknown:${mappingId(JSON.stringify(input))}`;
}

function mappingId(externalId: string): string {
  return crypto.createHash("sha256").update(externalId).digest("hex").slice(0, 32);
}

function titleFromPrompt(prompt: string): string {
  const compact = prompt.replace(/\s+/g, " ").trim();
  if (!compact) return "Agent session";
  return compact.length > 80 ? `${compact.slice(0, 77)}...` : compact;
}

function renderContext(session: SessionState): string {
  const paths = sessionPaths(session.repo_path, session.session_id);
  return [
    "[task-os]",
    `session_id: ${session.session_id}`,
    `task_status: ${session.task_status}`,
    `session_status: ${session.session_status}`,
    `linear_issue: ${session.linear_issue_key ?? "pending"}`,
    `TASK.md: ${paths.task}`,
    `PLAN.md: ${paths.plan}`,
    "Use these files as the local source of truth for this AI work session.",
  ].join("\n");
}

function hookContextOutput(event: "SessionStart" | "UserPromptSubmit", context: string, title?: string): string {
  return `${JSON.stringify({
    hookSpecificOutput: {
      hookEventName: event,
      additionalContext: context,
      ...(event === "UserPromptSubmit" && title ? { sessionTitle: title } : {}),
    },
  })}\n`;
}

function parseHookInput(text: string): LooseJson {
  if (!text.trim()) return {};
  const parsed = JSON.parse(text) as unknown;
  if (!isRecord(parsed)) throw new Error("Hook input must be a JSON object");
  return parsed;
}

async function readLooseJson(filePath: string): Promise<LooseJson> {
  const text = await readText(filePath);
  if (!text || !text.trim()) return {};
  const parsed = JSON.parse(text) as unknown;
  if (!isRecord(parsed)) throw new Error(`${filePath} must contain a JSON object`);
  return parsed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function compactText(input: string, maxLength = 1200): string {
  const compact = input.replace(/\s+/g, " ").trim();
  return compact.length > maxLength ? `${compact.slice(0, maxLength - 3)}...` : compact;
}

function shellQuote(input: string): string {
  return `'${input.replaceAll("'", "'\\''")}'`;
}

async function ensureGitInfoExclude(repoPath: string, relativePath: string): Promise<void> {
  const excludePath = await gitInfoExcludePath(repoPath);
  if (!excludePath) return;
  const existing = (await readText(excludePath)) ?? "";
  const lines = existing.split(/\r?\n/);
  if (lines.includes(relativePath)) return;
  const next = existing.trimEnd().length > 0 ? `${existing.trimEnd()}\n${relativePath}\n` : `${relativePath}\n`;
  await writeTextAtomic(excludePath, next);
}

async function gitInfoExcludePath(repoPath: string): Promise<string | undefined> {
  const gitPath = path.join(repoPath, ".git");
  if (!(await pathExists(gitPath))) return undefined;
  const stat = await fs.stat(gitPath);
  if (stat.isDirectory()) return path.join(gitPath, "info", "exclude");
  const text = await readText(gitPath);
  const match = text?.match(/^gitdir:\s*(.+)\s*$/m);
  if (!match) return undefined;
  const gitDir = path.isAbsolute(match[1]) ? match[1] : path.resolve(repoPath, match[1]);
  return path.join(gitDir, "info", "exclude");
}
