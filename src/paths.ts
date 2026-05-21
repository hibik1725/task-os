import os from "node:os";
import path from "node:path";

export function taskOsHome(): string {
  return process.env.TASK_OS_HOME ?? path.join(os.homedir(), ".task-os");
}

export function globalPaths(home = taskOsHome()) {
  return {
    home,
    config: path.join(home, "config.yaml"),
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
    session: path.join(dir, "session.json"),
    events: path.join(dir, "events.jsonl"),
    syncState: path.join(dir, "sync_state.json"),
  };
}
