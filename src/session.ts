import fs from "node:fs/promises";
import path from "node:path";
import { registerRepo, updateSessionIndexPartial, upsertSessionIndex } from "./config.js";
import { appendJsonl, ensureDir, pathExists, readJson, readJsonl, readText, writeJsonAtomic, writeTextAtomic } from "./fs-json.js";
import { currentBranch } from "./git.js";
import { newEventId, newSessionId } from "./id.js";
import type { LinearApi } from "./linear.js";
import {
  currentSessionSchema,
  eventSchema,
  sessionStateSchema,
  syncStateSchema,
  taskStatusSchema,
  type CurrentSessionFile,
  type SessionEvent,
  type SessionState,
  type SessionType,
  type TaskStatus,
} from "./schemas.js";
import {
  currentSessionPath,
  sessionPaths,
} from "./paths.js";
import { renderPlanMarkdown, renderSessionLogLine, renderTaskMarkdown } from "./templates.js";
import { nowIso } from "./time.js";

export type StartSessionOptions = {
  title: string;
  repoPath?: string;
  type?: SessionType;
  linearIssue?: string;
  agent?: string;
  linear?: LinearApi;
  onLinearWarning?: (message: string) => void;
};

export type ForkSessionOptions = {
  sessionId?: string;
  repoPath?: string;
  note?: string;
};

export type SessionEndOptions = {
  sessionId?: string;
  repoPath?: string;
  taskStatus?: TaskStatus;
  summary?: string;
};

export type HandoffSessionOptions = {
  sessionId?: string;
  repoPath?: string;
  to: string;
  note?: string;
  taskStatus?: Exclude<TaskStatus, "done">;
};

export const sessionLogKinds = ["note", "stop_snapshot", "session_end_snapshot", "plan_missing"] as const;
export type SessionLogKind = (typeof sessionLogKinds)[number];

export type LogSessionOptions = {
  sessionId?: string;
  repoPath?: string;
  kind?: SessionLogKind;
  agent?: string;
  message: string;
};

export type PlanPathOptions = {
  sessionId?: string;
  repoPath?: string;
  ensure?: boolean;
};

export type SavePlanOptions = {
  sessionId?: string;
  repoPath?: string;
  content: string;
  sourcePath?: string;
};

export type CheckPlanOptions = {
  sessionId?: string;
  repoPath?: string;
  logMissing?: boolean;
};

export type PlanCheckResult = {
  session: SessionState;
  path: string;
  exists: boolean;
  substantive: boolean;
};

export async function startSession(options: StartSessionOptions): Promise<SessionState> {
  const repoPath = path.resolve(options.repoPath ?? process.cwd());
  await registerRepo(repoPath);

  const createdAt = nowIso();
  const sessionId = newSessionId();
  const branch = await currentBranch(repoPath);
  const state: SessionState = {
    session_id: sessionId,
    repo_path: repoPath,
    title: options.title,
    type: options.type ?? "coding",
    task_status: "active",
    session_status: "active",
    created_at: createdAt,
    updated_at: createdAt,
    agent: options.agent,
    branch,
    finish_requested: false,
  };

  if (options.linearIssue) {
    await linkExistingLinearIssue(state, options.linearIssue, options.linear);
  } else if (options.linear) {
    try {
      const issue = await options.linear.createIssue(state);
      state.linear_issue_id = issue.id;
      state.linear_issue_key = issue.key;
      state.linear_issue_url = issue.url;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      options.onLinearWarning?.(`Linear issue was not created: ${message}. Run task-os doctor to diagnose Linear configuration.`);
      // Local state remains the source of truth. sync will retry issue creation once config is fixed.
    }
  }

  await writeSessionFiles(state);
  await appendEvent(state, "session_started", {
    title: state.title,
    task_status: state.task_status,
    linear_issue_key: state.linear_issue_key,
  });
  if (state.linear_issue_key) {
    await appendEvent(state, "linear_issue_linked", {
      linear_issue_id: state.linear_issue_id,
      linear_issue_key: state.linear_issue_key,
      linear_issue_url: state.linear_issue_url,
    });
  }
  await setCurrentSession(repoPath, sessionId);
  await indexSession(state);
  return state;
}

export async function forkSession(options: ForkSessionOptions): Promise<SessionState> {
  const repoPath = path.resolve(options.repoPath ?? process.cwd());
  const parent = await loadSessionOrCurrent(repoPath, options.sessionId);
  const createdAt = nowIso();
  const childId = newSessionId("fork");
  const branch = await currentBranch(repoPath);
  const child: SessionState = {
    session_id: childId,
    repo_path: repoPath,
    title: parent.title,
    type: parent.type,
    task_status: "active",
    session_status: "active",
    created_at: createdAt,
    updated_at: createdAt,
    parent_session_id: parent.session_id,
    linear_issue_id: parent.linear_issue_id,
    linear_issue_key: parent.linear_issue_key,
    linear_issue_url: parent.linear_issue_url,
    agent: parent.agent,
    branch,
    finish_requested: false,
  };

  await writeSessionFiles(child);
  await appendEvent(child, "fork_started", {
    parent_session_id: parent.session_id,
    note: options.note,
    linear_issue_key: child.linear_issue_key,
  });
  await setCurrentSession(repoPath, childId);
  await indexSession(child);
  return child;
}

export async function endSession(options: SessionEndOptions): Promise<SessionState> {
  const repoPath = path.resolve(options.repoPath ?? process.cwd());
  const state = await loadSessionOrCurrent(repoPath, options.sessionId);
  const taskStatus = options.taskStatus ?? "needs_review";
  const endedAt = nowIso();
  const previousStatus = state.task_status;
  state.session_status = "ended";
  state.task_status = taskStatus;
  state.ended_at = endedAt;
  state.updated_at = endedAt;
  if (options.summary) state.last_summary = options.summary;
  await saveSessionState(state);
  if (previousStatus !== taskStatus) {
    await appendEvent(state, "task_status_changed", { task_status: taskStatus, previous_task_status: previousStatus });
  }
  await appendEvent(state, "session_ended", {
    ended_at: endedAt,
    task_status: taskStatus,
    summary: options.summary,
  });
  await indexSession(state);
  return state;
}

export async function finishSession(sessionId?: string, repoPath = process.cwd()): Promise<SessionState> {
  const absoluteRepo = path.resolve(repoPath);
  const state = await loadSessionOrCurrent(absoluteRepo, sessionId);
  const now = nowIso();
  const previousStatus = state.task_status;
  state.task_status = "done";
  state.finish_requested = true;
  state.updated_at = now;
  if (!state.ended_at) {
    state.session_status = "ended";
    state.ended_at = now;
  }
  await saveSessionState(state);
  if (previousStatus !== "done") {
    await appendEvent(state, "task_status_changed", { task_status: "done", previous_task_status: previousStatus });
  }
  await appendEvent(state, "task_finished", { task_status: "done", finish_requested: true });
  await indexSession(state);
  return state;
}

export async function handoffSession(options: HandoffSessionOptions): Promise<SessionState> {
  const repoPath = path.resolve(options.repoPath ?? process.cwd());
  const state = await loadSessionOrCurrent(repoPath, options.sessionId);
  const now = nowIso();
  const previousStatus = state.task_status;
  state.handoff_to = options.to;
  state.handoff_note = options.note;
  state.handoff_at = now;
  if (options.taskStatus) state.task_status = options.taskStatus;
  state.updated_at = now;
  await saveSessionState(state);
  if (options.taskStatus && previousStatus !== options.taskStatus) {
    await appendEvent(state, "task_status_changed", {
      task_status: options.taskStatus,
      previous_task_status: previousStatus,
    });
  }
  await appendEvent(state, "handoff_created", {
    to: options.to,
    note: options.note,
    task_status: options.taskStatus,
  });
  await indexSession(state);
  return state;
}

export async function logSession(options: LogSessionOptions): Promise<SessionState> {
  const repoPath = path.resolve(options.repoPath ?? process.cwd());
  const state = await loadSessionOrCurrent(repoPath, options.sessionId);
  const now = nowIso();
  state.updated_at = now;
  await saveSessionState(state);
  await appendEvent(state, "note", {
    kind: options.kind ?? "note",
    agent: options.agent,
    note: options.message,
  });
  await indexSession(state);
  return state;
}

export async function planPath(options: PlanPathOptions): Promise<string> {
  const repoPath = path.resolve(options.repoPath ?? process.cwd());
  const state = await loadSessionOrCurrent(repoPath, options.sessionId);
  if (options.ensure) await ensurePlanFile(state);
  return sessionPaths(state.repo_path, state.session_id).plan;
}

export async function saveSessionPlan(options: SavePlanOptions): Promise<{ session: SessionState; path: string }> {
  const repoPath = path.resolve(options.repoPath ?? process.cwd());
  const state = await loadSessionOrCurrent(repoPath, options.sessionId);
  const paths = sessionPaths(state.repo_path, state.session_id);
  await ensureDir(paths.dir);
  await writeTextAtomic(paths.plan, normalizePlanContent(options.content));
  state.updated_at = nowIso();
  await saveSessionState(state);
  await appendEvent(state, "artifact_added", {
    kind: "plan",
    path: paths.plan,
    source_path: options.sourcePath,
  });
  await indexSession(state);
  return { session: state, path: paths.plan };
}

export async function checkSessionPlan(options: CheckPlanOptions): Promise<PlanCheckResult> {
  const repoPath = path.resolve(options.repoPath ?? process.cwd());
  const state = await loadSessionOrCurrent(repoPath, options.sessionId);
  const paths = sessionPaths(state.repo_path, state.session_id);
  const exists = await pathExists(paths.plan);
  const text = exists ? await readText(paths.plan) : undefined;
  const substantive = Boolean(text && hasSubstantivePlan(text, state));
  if (!substantive && options.logMissing) {
    await logSession({
      sessionId: state.session_id,
      repoPath: state.repo_path,
      kind: "plan_missing",
      message: `Plan is missing or still empty at ${paths.plan}`,
    });
  }
  return { session: state, path: paths.plan, exists, substantive };
}

export async function loadSession(repoPath: string, sessionId: string): Promise<SessionState> {
  const paths = sessionPaths(path.resolve(repoPath), sessionId);
  return readJson(paths.session, sessionStateSchema, undefined as never);
}

export async function loadSessionOrCurrent(repoPath: string, sessionId?: string): Promise<SessionState> {
  const absoluteRepo = path.resolve(repoPath);
  if (sessionId) return loadSession(absoluteRepo, sessionId);
  const current = await currentSession(absoluteRepo);
  if (!current) throw new Error(`No current session found in ${absoluteRepo}`);
  return loadSession(absoluteRepo, current.session_id);
}

export async function currentSession(repoPath: string): Promise<CurrentSessionFile | undefined> {
  const currentPath = currentSessionPath(path.resolve(repoPath));
  if (!(await pathExists(currentPath))) return undefined;
  return readJson(currentPath, currentSessionSchema, undefined as never);
}

export async function listRepoSessions(repoPath: string): Promise<SessionState[]> {
  const base = path.join(path.resolve(repoPath), ".agent", "sessions");
  if (!(await pathExists(base))) return [];
  const names = await fs.readdir(base);
  const sessions: SessionState[] = [];
  for (const name of names) {
    const full = path.join(base, name);
    const stat = await fs.stat(full);
    if (!stat.isDirectory()) continue;
    const sessionFile = path.join(full, "session.json");
    if (!(await pathExists(sessionFile))) continue;
    sessions.push(await readJson(sessionFile, sessionStateSchema, undefined as never));
  }
  return sessions.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
}

export async function readSessionEvents(state: SessionState): Promise<SessionEvent[]> {
  return readJsonl(sessionPaths(state.repo_path, state.session_id).events, eventSchema);
}

export async function saveSessionState(state: SessionState): Promise<void> {
  const parsed = sessionStateSchema.parse(state);
  await writeJsonAtomic(sessionPaths(parsed.repo_path, parsed.session_id).session, parsed);
  await refreshTaskMetadata(parsed);
  await updateSessionIndexPartial(parsed.session_id, {
    task_status: parsed.task_status,
    session_status: parsed.session_status,
    linear_issue_id: parsed.linear_issue_id,
    linear_issue_key: parsed.linear_issue_key,
    updated_at: parsed.updated_at,
  });
}

export async function appendEvent(
  state: SessionState,
  type: SessionEvent["type"],
  payload: Record<string, unknown> = {},
): Promise<SessionEvent> {
  const event: SessionEvent = {
    event_id: newEventId(),
    session_id: state.session_id,
    type,
    created_at: nowIso(),
    payload,
  };
  const paths = sessionPaths(state.repo_path, state.session_id);
  await appendJsonl(paths.events, event);
  await appendTaskLogLine(paths.task, renderSessionLogLine(event));
  return event;
}

async function writeSessionFiles(state: SessionState): Promise<void> {
  const paths = sessionPaths(state.repo_path, state.session_id);
  await ensureDir(paths.dir);
  await writeTextAtomic(paths.task, renderTaskMarkdown(state));
  await writeTextAtomic(paths.plan, renderPlanMarkdown(state));
  await writeJsonAtomic(paths.session, sessionStateSchema.parse(state));
  await writeTextAtomic(paths.events, "");
  await writeJsonAtomic(paths.syncState, syncStateSchema.parse({ synced_event_ids: [], queued_event_ids: [] }));
}

async function ensurePlanFile(state: SessionState): Promise<void> {
  const paths = sessionPaths(state.repo_path, state.session_id);
  await ensureDir(paths.dir);
  if (!(await pathExists(paths.plan))) {
    await writeTextAtomic(paths.plan, renderPlanMarkdown(state));
  }
}

async function setCurrentSession(repoPath: string, sessionId: string): Promise<void> {
  await writeJsonAtomic(currentSessionPath(repoPath), {
    session_id: sessionId,
    session_dir: sessionPaths(repoPath, sessionId).dir,
    updated_at: nowIso(),
  });
}

async function indexSession(state: SessionState): Promise<void> {
  await upsertSessionIndex({
    session_id: state.session_id,
    repo_path: state.repo_path,
    session_dir: sessionPaths(state.repo_path, state.session_id).dir,
    title: state.title,
    type: state.type,
    task_status: state.task_status,
    session_status: state.session_status,
    linear_issue_id: state.linear_issue_id,
    linear_issue_key: state.linear_issue_key,
    parent_session_id: state.parent_session_id,
    created_at: state.created_at,
    updated_at: state.updated_at,
  });
}

async function linkExistingLinearIssue(
  state: SessionState,
  linearIssue: string,
  linear?: LinearApi,
): Promise<void> {
  if (linear) {
    try {
      const issue = await linear.getIssue(linearIssue);
      if (issue) {
        state.linear_issue_id = issue.id;
        state.linear_issue_key = issue.key;
        state.linear_issue_url = issue.url;
        return;
      }
    } catch {
      // Store the provided key below so sync can resolve it later.
    }
  }
  state.linear_issue_key = linearIssue;
}

async function appendTaskLogLine(taskPath: string, line: string): Promise<void> {
  const current = (await readText(taskPath)) ?? "";
  const next = current.includes("## Session Log")
    ? `${current.trimEnd()}\n${line}\n`
    : `${current.trimEnd()}\n\n## Session Log\n${line}\n`;
  await writeTextAtomic(taskPath, next);
}

export function parseTaskStatus(input: string): TaskStatus {
  return taskStatusSchema.parse(input);
}

export function parseSessionLogKind(input: string): SessionLogKind {
  if ((sessionLogKinds as readonly string[]).includes(input)) return input as SessionLogKind;
  throw new Error(`Invalid log kind "${input}". Expected one of: ${sessionLogKinds.join("|")}`);
}

function normalizePlanContent(content: string): string {
  return content.endsWith("\n") ? content : `${content}\n`;
}

function hasSubstantivePlan(content: string, state: SessionState): boolean {
  const trimmed = content.trim();
  if (!trimmed) return false;
  return trimmed !== renderPlanMarkdown(state).trim();
}

async function refreshTaskMetadata(state: SessionState): Promise<void> {
  const taskPath = sessionPaths(state.repo_path, state.session_id).task;
  const current = await readText(taskPath);
  if (!current) return;
  const replacements = new Map<string, string>([
    ["task_status", state.task_status],
    ["session_status", state.session_status],
    ["linear_issue", state.linear_issue_key ?? "pending"],
    ["branch", state.branch ?? "unknown"],
  ]);
  const next = current
    .split("\n")
    .map((line) => {
      for (const [key, value] of replacements) {
        if (line.startsWith(`- ${key}:`)) return `- ${key}: ${value}`;
      }
      return line;
    })
    .join("\n");
  await writeTextAtomic(taskPath, next.endsWith("\n") ? next : `${next}\n`);
}
