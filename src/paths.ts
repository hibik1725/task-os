import os from "node:os";
import path from "node:path";

export function taskOsHome(): string {
  return process.env.TASK_OS_HOME ?? path.join(os.homedir(), ".task-os");
}

export function globalPaths(home = taskOsHome()) {
  return {
    home,
    config: path.join(home, "config.yaml"),
    env: path.join(home, ".env"),
    envExample: path.join(home, ".env.example"),
    repos: path.join(home, "repos.json"),
    sessionIndex: path.join(home, "session_index.json"),
    outbox: path.join(home, "outbox.jsonl"),
    logsDir: path.join(home, "logs"),
    templatesDir: path.join(home, "templates"),
  };
}

export function agentDir(repoPath: string): string {
  return path.join(repoPath, ".agent");
}

export function agentSessionsDir(repoPath: string): string {
  return path.join(agentDir(repoPath), "agent_sessions");
}

export function agentSessionDir(repoPath: string, agent: string): string {
  return path.join(agentSessionsDir(repoPath), agent);
}

export function agentSessionMappingPath(repoPath: string, agent: string, mappingId: string): string {
  return path.join(agentSessionDir(repoPath, agent), `${mappingId}.json`);
}

export function codexHome(): string {
  return process.env.TASK_OS_CODEX_HOME ?? path.join(os.homedir(), ".codex");
}

export function codexHooksPath(): string {
  return path.join(codexHome(), "hooks.json");
}

export function currentSessionPath(repoPath: string): string {
  return path.join(agentDir(repoPath), "current_session.json");
}

export function sessionsDir(repoPath: string): string {
  return path.join(agentDir(repoPath), "sessions");
}

export function sessionDir(repoPath: string, sessionId: string): string {
  return path.join(sessionsDir(repoPath), sessionId);
}

export function sessionPaths(repoPath: string, sessionId: string) {
  const dir = sessionDir(repoPath, sessionId);
  return {
    dir,
    task: path.join(dir, "TASK.md"),
    plan: path.join(dir, "PLAN.md"),
    session: path.join(dir, "session.json"),
    events: path.join(dir, "events.jsonl"),
    syncState: path.join(dir, "sync_state.json"),
  };
}
