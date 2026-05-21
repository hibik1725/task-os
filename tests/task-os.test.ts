import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initGlobal, readRepos, readSessionIndex, registerRepo } from "../src/config.js";
import { runDoctor, type DoctorLinearApi } from "../src/doctor.js";
import {
  checkDefaultEnvFile,
  importLinearApiKeyFromEnvFiles,
  linearApiKeyEnvName,
  loadTaskOsEnv,
  taskOsEnvFileEnvName,
  writeLinearApiKeyEnv,
} from "../src/env.js";
import { installLocalHooks, runHook } from "../src/hooks.js";
import type { LinearApi, LinearIssueRef } from "../src/linear.js";
import { codexHooksPath, globalPaths, sessionPaths } from "../src/paths.js";
import { readJson, readJsonl } from "../src/fs-json.js";
import { eventSchema, outboxItemSchema, sessionStateSchema } from "../src/schemas.js";
import {
  checkSessionPlan,
  endSession,
  finishSession,
  forkSession,
  handoffSession,
  logSession,
  planPath,
  saveSessionPlan,
  startSession,
} from "../src/session.js";
import { updateLinearTeamId, updateLinearTeamKey } from "../src/setup.js";
import { syncAll } from "../src/sync.js";

class MockLinear implements LinearApi {
  createdIssues: LinearIssueRef[] = [];
  comments: Array<{ issueId: string; body: string }> = [];
  statuses: Array<{ issueId: string; status: string }> = [];
  failComments = 0;

  async createIssue(): Promise<LinearIssueRef> {
    const issue = {
      id: `issue-${this.createdIssues.length + 1}`,
      key: `TOS-${this.createdIssues.length + 1}`,
      url: `https://linear.app/tos/issue/TOS-${this.createdIssues.length + 1}`,
    };
    this.createdIssues.push(issue);
    return issue;
  }

  async getIssue(identifier: string): Promise<LinearIssueRef | undefined> {
    return { id: `id-${identifier}`, key: identifier, url: `https://linear.app/tos/issue/${identifier}` };
  }

  async createComment(issueId: string, body: string): Promise<{ id: string }> {
    if (this.failComments > 0) {
      this.failComments -= 1;
      throw new Error("comment failed");
    }
    this.comments.push({ issueId, body });
    return { id: `comment-${this.comments.length}` };
  }

  async updateIssueStatus(issueId: string, status: string): Promise<void> {
    this.statuses.push({ issueId, status });
  }
}

let tempRoot: string;
let repoPath: string;
let originalTaskOsHome: string | undefined;
let originalLinearApiKey: string | undefined;
let originalTaskOsEnvFile: string | undefined;
let originalTaskOsCodexHome: string | undefined;

beforeEach(async () => {
  originalTaskOsHome = process.env.TASK_OS_HOME;
  originalLinearApiKey = process.env.TASK_OS_LINEAR_API_KEY;
  originalTaskOsEnvFile = process.env.TASK_OS_ENV_FILE;
  originalTaskOsCodexHome = process.env.TASK_OS_CODEX_HOME;
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "task-os-test-"));
  process.env.TASK_OS_HOME = path.join(tempRoot, ".task-os");
  process.env.TASK_OS_CODEX_HOME = path.join(tempRoot, ".codex");
  delete process.env.TASK_OS_LINEAR_API_KEY;
  delete process.env.TASK_OS_ENV_FILE;
  repoPath = path.join(tempRoot, "repo");
  await fs.mkdir(repoPath, { recursive: true });
});

afterEach(async () => {
  process.env.TASK_OS_HOME = originalTaskOsHome;
  process.env.TASK_OS_LINEAR_API_KEY = originalLinearApiKey;
  process.env.TASK_OS_ENV_FILE = originalTaskOsEnvFile;
  process.env.TASK_OS_CODEX_HOME = originalTaskOsCodexHome;
  await fs.rm(tempRoot, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("task-os local state", () => {
  it("initializes global state and registers repos", async () => {
    const home = await initGlobal();
    await registerRepo(repoPath);

    expect(home).toBe(process.env.TASK_OS_HOME);
    await expect(fs.stat(globalPaths().config)).resolves.toBeTruthy();
    await expect(fs.stat(path.join(repoPath, ".agent", "sessions"))).resolves.toBeTruthy();
    expect(await readRepos()).toEqual({ repos: [repoPath] });
  });

  it("starts a new session and creates a Linear issue when a client is available", async () => {
    const linear = new MockLinear();
    const session = await startSession({
      repoPath,
      title: "AI Gateway OSS research",
      type: "research",
      linear,
    });

    const paths = sessionPaths(repoPath, session.session_id);
    const saved = await readJson(paths.session, sessionStateSchema, undefined as never);
    const index = await readSessionIndex();

    expect(saved.linear_issue_key).toBe("TOS-1");
    expect(saved.task_status).toBe("active");
    expect(index.sessions).toHaveLength(1);
    expect(linear.createdIssues).toHaveLength(1);
    await expect(fs.stat(paths.task)).resolves.toBeTruthy();
    await expect(fs.stat(paths.plan)).resolves.toBeTruthy();
  });

  it("forks into a new local session while inheriting the parent Linear issue", async () => {
    const parent = await startSession({
      repoPath,
      title: "Implement task-os",
      linear: new MockLinear(),
    });
    const child = await forkSession({ repoPath, sessionId: parent.session_id, note: "parallel branch" });

    expect(child.session_id).not.toBe(parent.session_id);
    expect(child.parent_session_id).toBe(parent.session_id);
    expect(child.linear_issue_key).toBe(parent.linear_issue_key);
    const childEvents = await readJsonl(sessionPaths(repoPath, child.session_id).events, eventSchema);
    expect(childEvents).toHaveLength(1);
  });

  it("separates session end from task done", async () => {
    const session = await startSession({
      repoPath,
      title: "Review plan",
      linear: new MockLinear(),
    });
    const ended = await endSession({ repoPath, sessionId: session.session_id });
    expect(ended.session_status).toBe("ended");
    expect(ended.task_status).toBe("needs_review");

    const finished = await finishSession(session.session_id, repoPath);
    expect(finished.session_status).toBe("ended");
    expect(finished.task_status).toBe("done");
    expect(finished.finish_requested).toBe(true);
  });

  it("records handoff events and optional status changes", async () => {
    const linear = new MockLinear();
    const session = await startSession({
      repoPath,
      title: "Handoff test",
      linear,
    });
    const handedOff = await handoffSession({
      repoPath,
      sessionId: session.session_id,
      to: "codex",
      note: "E2Eだけ見て",
      taskStatus: "needs_review",
    });
    const paths = sessionPaths(repoPath, session.session_id);
    const events = await readJsonl(paths.events, eventSchema);
    const taskText = await fs.readFile(paths.task, "utf8");

    expect(handedOff.handoff_to).toBe("codex");
    expect(handedOff.handoff_note).toBe("E2Eだけ見て");
    expect(handedOff.task_status).toBe("needs_review");
    expect(events.map((event) => event.type)).toContain("handoff_created");
    expect(events.map((event) => event.type)).toContain("task_status_changed");
    expect(taskText).toContain("handoff to codex");
  });

  it("records non-terminal log entries without ending the session", async () => {
    const session = await startSession({
      repoPath,
      title: "Hook logging",
    });
    const logged = await logSession({
      repoPath,
      sessionId: session.session_id,
      kind: "stop_snapshot",
      agent: "codex",
      message: "turn stopped with pending plan",
    });

    const paths = sessionPaths(repoPath, session.session_id);
    const events = await readJsonl(paths.events, eventSchema);
    const taskText = await fs.readFile(paths.task, "utf8");
    const index = await readSessionIndex();

    expect(logged.session_status).toBe("active");
    expect(logged.task_status).toBe("active");
    expect(events.at(-1)).toMatchObject({
      type: "note",
      payload: {
        kind: "stop_snapshot",
        agent: "codex",
        note: "turn stopped with pending plan",
      },
    });
    expect(taskText).toContain("[stop_snapshot/codex] turn stopped with pending plan");
    expect(index.sessions[0].updated_at).toBe(logged.updated_at);
  });

  it("ensures, saves, and checks session plans", async () => {
    const session = await startSession({
      repoPath,
      title: "Plan capture",
    });
    const paths = sessionPaths(repoPath, session.session_id);

    expect((await checkSessionPlan({ repoPath, sessionId: session.session_id })).substantive).toBe(false);
    await fs.rm(paths.plan);
    await expect(fs.stat(paths.plan)).rejects.toThrow();
    expect(await planPath({ repoPath, sessionId: session.session_id, ensure: true })).toBe(paths.plan);
    await expect(fs.stat(paths.plan)).resolves.toBeTruthy();

    await saveSessionPlan({
      repoPath,
      sessionId: session.session_id,
      content: "# Implementation Plan\n\nShip log and plan commands.\n",
    });
    const check = await checkSessionPlan({ repoPath, sessionId: session.session_id });
    const events = await readJsonl(paths.events, eventSchema);

    expect(check.substantive).toBe(true);
    expect(await fs.readFile(paths.plan, "utf8")).toContain("Ship log and plan commands");
    expect(events.at(-1)).toMatchObject({
      type: "artifact_added",
      payload: {
        kind: "plan",
        path: paths.plan,
      },
    });
  });
});

describe("task-os hooks", () => {
  it("merges Claude local hooks and Codex user hooks idempotently", async () => {
    const claudeSettingsPath = path.join(repoPath, ".claude", "settings.local.json");
    await fs.mkdir(path.dirname(claudeSettingsPath), { recursive: true });
    await fs.writeFile(
      claudeSettingsPath,
      JSON.stringify({
        hooks: {
          SessionStart: [{ hooks: [{ type: "command", command: "echo keep-claude" }] }],
        },
      }),
      "utf8",
    );
    await fs.mkdir(path.dirname(codexHooksPath()), { recursive: true });
    await fs.writeFile(
      codexHooksPath(),
      JSON.stringify({
        hooks: {
          Stop: [{ hooks: [{ type: "command", command: "echo keep-codex" }] }],
        },
      }),
      "utf8",
    );

    await installLocalHooks(repoPath, { cliPath: "/tmp/task-os/dist/cli.js" });
    await installLocalHooks(repoPath, { cliPath: "/tmp/task-os/dist/cli.js" });

    const claude = JSON.parse(await fs.readFile(claudeSettingsPath, "utf8"));
    const codex = JSON.parse(await fs.readFile(codexHooksPath(), "utf8"));

    expect(countHookCommands(claude, "SessionStart", "hook run --agent claude-code --event SessionStart")).toBe(1);
    expect(countHookCommands(claude, "UserPromptSubmit", "hook run --agent claude-code --event UserPromptSubmit")).toBe(1);
    expect(countHookCommands(claude, "Stop", "hook run --agent claude-code --event Stop")).toBe(1);
    expect(countHookCommands(claude, "SessionEnd", "hook run --agent claude-code --event SessionEnd")).toBe(1);
    expect(countHookCommands(claude, "SessionStart", "echo keep-claude")).toBe(1);
    expect(countHookCommands(codex, "SessionStart", "hook run --agent codex --event SessionStart")).toBe(1);
    expect(countHookCommands(codex, "UserPromptSubmit", "hook run --agent codex --event UserPromptSubmit")).toBe(1);
    expect(countHookCommands(codex, "Stop", "hook run --agent codex --event Stop")).toBe(1);
    expect(countHookCommands(codex, "SessionEnd", "hook run --agent codex --event SessionEnd")).toBe(0);
    expect(countHookCommands(codex, "Stop", "echo keep-codex")).toBe(1);
  });

  it("creates one session on first UserPromptSubmit and reuses it on later prompts", async () => {
    await registerRepo(repoPath);
    const first = await runHook({
      agent: "claude-code",
      event: "UserPromptSubmit",
      inputText: JSON.stringify({
        session_id: "claude-session-1",
        cwd: repoPath,
        hook_event_name: "UserPromptSubmit",
        prompt: "Implement hook auto install\nwith tests",
      }),
    });
    const second = await runHook({
      agent: "claude-code",
      event: "UserPromptSubmit",
      inputText: JSON.stringify({
        session_id: "claude-session-1",
        cwd: repoPath,
        hook_event_name: "UserPromptSubmit",
        prompt: "Continue same work",
      }),
    });
    const index = await readSessionIndex();

    expect(first.stdout).toContain("additionalContext");
    expect(first.stdout).toContain("PLAN.md");
    expect(second.stdout).toContain(index.sessions[0].session_id);
    expect(index.sessions).toHaveLength(1);
    expect(index.sessions[0].title).toBe("Implement hook auto install with tests");
  });

  it("logs Stop hooks without changing status and ends Claude sessions on terminal SessionEnd", async () => {
    await registerRepo(repoPath);
    await runHook({
      agent: "claude-code",
      event: "UserPromptSubmit",
      inputText: JSON.stringify({
        session_id: "claude-session-2",
        cwd: repoPath,
        hook_event_name: "UserPromptSubmit",
        prompt: "Finish hook handling",
      }),
    });
    const sessionId = (await readSessionIndex()).sessions[0].session_id;
    await runHook({
      agent: "claude-code",
      event: "Stop",
      inputText: JSON.stringify({
        session_id: "claude-session-2",
        cwd: repoPath,
        hook_event_name: "Stop",
        last_assistant_message: "implemented most changes",
      }),
    });
    let saved = await readJson(sessionPaths(repoPath, sessionId).session, sessionStateSchema, undefined as never);
    let events = await readJsonl(sessionPaths(repoPath, sessionId).events, eventSchema);

    expect(saved.session_status).toBe("active");
    expect(saved.task_status).toBe("active");
    expect(events.at(-1)).toMatchObject({
      type: "note",
      payload: { kind: "stop_snapshot", agent: "claude-code" },
    });

    await runHook({
      agent: "claude-code",
      event: "SessionEnd",
      inputText: JSON.stringify({
        session_id: "claude-session-2",
        cwd: repoPath,
        hook_event_name: "SessionEnd",
        reason: "clear",
      }),
    });
    saved = await readJson(sessionPaths(repoPath, sessionId).session, sessionStateSchema, undefined as never);
    expect(saved.session_status).toBe("active");

    await runHook({
      agent: "claude-code",
      event: "SessionEnd",
      inputText: JSON.stringify({
        session_id: "claude-session-2",
        cwd: repoPath,
        hook_event_name: "SessionEnd",
        reason: "prompt_input_exit",
      }),
    });
    saved = await readJson(sessionPaths(repoPath, sessionId).session, sessionStateSchema, undefined as never);
    events = await readJsonl(sessionPaths(repoPath, sessionId).events, eventSchema);

    expect(saved.session_status).toBe("ended");
    expect(saved.task_status).toBe("needs_review");
    expect(events.map((event) => event.type)).toContain("session_ended");
  });
});

describe("task-os environment setup", () => {
  it("loads the default task-os env file without overriding process env", async () => {
    await initGlobal();
    await fs.writeFile(globalPaths().env, `${linearApiKeyEnvName}=lin_api_from_file\n`, "utf8");
    process.env[linearApiKeyEnvName] = "lin_api_from_process";

    const loaded = loadTaskOsEnv();

    expect(loaded.source).toBe("process.env");
    expect(process.env[linearApiKeyEnvName]).toBe("lin_api_from_process");
  });

  it("loads an explicit TASK_OS_ENV_FILE when no process env value exists", async () => {
    const envFile = path.join(tempRoot, "custom.env");
    await fs.writeFile(envFile, `${linearApiKeyEnvName}=lin_api_from_explicit_file\n`, "utf8");
    process.env[taskOsEnvFileEnvName] = envFile;

    const loaded = loadTaskOsEnv();

    expect(loaded).toEqual({ source: "TASK_OS_ENV_FILE", path: envFile });
    expect(process.env[linearApiKeyEnvName]).toBe("lin_api_from_explicit_file");
  });

  it("writes Linear API key env and team config without exposing the secret in doctor output", async () => {
    await initGlobal();
    await fs.writeFile(globalPaths().env, "TASK_OS_OTHER_SECRET=keep-me\n", "utf8");
    const envPath = await writeLinearApiKeyEnv("lin_api_secret_test");
    await updateLinearTeamId("team-1");
    const envCheck = await checkDefaultEnvFile();
    const envText = await fs.readFile(envPath, "utf8");
    const result = await runDoctor({
      linear: {
        async getViewer() {
          return { id: "viewer-1", name: "Test User", email: "test@example.com" };
        },
        async listTeams() {
          return [{ id: "team-1", key: "TOS", name: "Task OS" }];
        },
        async getTeam() {
          return { id: "team-1", key: "TOS", name: "Task OS" };
        },
        async listTeamStates() {
          return [
            { id: "state-active", name: "In Progress" },
            { id: "state-blocked", name: "Blocked" },
            { id: "state-review", name: "In Review" },
            { id: "state-done", name: "Done" },
          ];
        },
      },
    });
    const rendered = JSON.stringify(result);

    expect(envPath).toBe(globalPaths().env);
    expect(envText).toContain("TASK_OS_OTHER_SECRET=keep-me");
    expect(envText).toContain("TASK_OS_LINEAR_API_KEY=lin_api_secret_test");
    expect(envCheck).toMatchObject({ exists: true, secure: true, mode: "0600" });
    expect((YAML.parse(await fs.readFile(globalPaths().config, "utf8")) as { linear: { teamId: string } }).linear.teamId).toBe(
      "team-1",
    );
    expect(rendered).toContain("TASK_OS_LINEAR_API_KEY is set");
    expect(rendered).not.toContain("lin_api_secret_test");
  });

  it("stores a Linear team key from a team URL and doctor resolves it to a team id", async () => {
    await initGlobal();
    process.env[linearApiKeyEnvName] = "test-key";
    await updateLinearTeamKey("https://linear.app/hbik/team/EIN/all");
    const config = YAML.parse(await fs.readFile(globalPaths().config, "utf8")) as { linear: { teamKey?: string; teamId?: string } };
    let requestedTeamStatesId = "";

    const result = await runDoctor({
      linear: {
        async getViewer() {
          return { id: "viewer-1", name: "Test User", email: "test@example.com" };
        },
        async listTeams() {
          return [{ id: "team-ein", key: "EIN", name: "Einja" }];
        },
        async getTeam() {
          throw new Error("team id lookup should not be needed when teamKey is configured");
        },
        async listTeamStates(teamId: string) {
          requestedTeamStatesId = teamId;
          return [
            { id: "state-active", name: "In Progress" },
            { id: "state-blocked", name: "Blocked" },
            { id: "state-review", name: "In Review" },
            { id: "state-done", name: "Done" },
          ];
        },
      },
    });

    expect(config.linear.teamKey).toBe("EIN");
    expect(config.linear.teamId).toBeUndefined();
    expect(result.ok).toBe(true);
    expect(requestedTeamStatesId).toBe("team-ein");
    expect(JSON.stringify(result)).toContain("linear.teamKey");
  });

  it("imports the Linear API key from discovered env files without leaking the value in doctor output", async () => {
    await initGlobal();
    const envDir = path.join(tempRoot, "env-files");
    await fs.mkdir(envDir);
    await fs.writeFile(path.join(envDir, ".env"), "TASK_OS_OTHER_SECRET=keep-me\n", "utf8");
    await fs.writeFile(path.join(envDir, ".env.local"), `${linearApiKeyEnvName}=lin_api_imported_secret\n`, "utf8");

    const imported = await importLinearApiKeyFromEnvFiles({ cwd: envDir });
    await updateLinearTeamKey("EIN");
    const result = await runDoctor({
      linear: {
        async getViewer() {
          return { id: "viewer-1", name: "Test User", email: "test@example.com" };
        },
        async listTeams() {
          return [{ id: "team-ein", key: "EIN", name: "Einja" }];
        },
        async getTeam() {
          return { id: "team-ein", key: "EIN", name: "Einja" };
        },
        async listTeamStates() {
          return [
            { id: "state-active", name: "In Progress" },
            { id: "state-blocked", name: "Blocked" },
            { id: "state-review", name: "In Review" },
            { id: "state-done", name: "Done" },
          ];
        },
      },
    });
    const rendered = JSON.stringify(result);

    expect(imported.sourcePath).toBe(path.join(envDir, ".env.local"));
    expect(imported.envPath).toBe(globalPaths().env);
    expect(rendered).toContain("TASK_OS_LINEAR_API_KEY is set");
    expect(rendered).not.toContain("lin_api_imported_secret");
  });
});

describe("task-os sync", () => {
  it("mirrors task_status changes to Linear statuses", async () => {
    const linear = new MockLinear();
    const session = await startSession({
      repoPath,
      title: "Build mirror",
      linear,
    });

    await syncAll({ linear });
    await endSession({ repoPath, sessionId: session.session_id });
    await syncAll({ linear });
    await finishSession(session.session_id, repoPath);
    await syncAll({ linear });

    expect(linear.statuses.map((item) => item.status)).toEqual(["active", "needs_review", "done"]);
    expect(linear.comments.some((item) => item.body.includes("セッション終了"))).toBe(true);
    expect(linear.comments.some((item) => item.body.includes("タスク完了"))).toBe(true);
  });

  it("queues failed Linear comments and retries them from outbox without duplicate event posts", async () => {
    const linear = new MockLinear();
    linear.failComments = 1;
    await startSession({
      repoPath,
      title: "Outbox test",
      linear,
    });

    await syncAll({ linear });
    const queued = await readJsonl(globalPaths().outbox, outboxItemSchema);
    expect(queued).toHaveLength(1);
    expect(linear.comments).toHaveLength(1);

    await syncAll({ linear });
    const remaining = await readJsonl(globalPaths().outbox, outboxItemSchema);
    expect(remaining).toHaveLength(0);
    expect(linear.comments).toHaveLength(2);

    await syncAll({ linear });
    expect(linear.comments).toHaveLength(2);
  });

  it("mirrors handoff events as Linear comments", async () => {
    const linear = new MockLinear();
    const session = await startSession({
      repoPath,
      title: "Handoff sync",
      linear,
    });
    await handoffSession({
      repoPath,
      sessionId: session.session_id,
      to: "claude-code",
      note: "レビューだけお願いします",
    });

    await syncAll({ linear });

    expect(linear.comments.some((item) => item.body.includes("引き継ぎ作成"))).toBe(true);
    expect(linear.comments.some((item) => item.body.includes("claude-code"))).toBe(true);
  });

  it("retries failed handoff comments from outbox without duplicate posts", async () => {
    const linear = new MockLinear();
    const session = await startSession({
      repoPath,
      title: "Handoff outbox",
      linear,
    });
    await syncAll({ linear });
    const commentCountBeforeHandoff = linear.comments.length;

    linear.failComments = 1;
    await handoffSession({
      repoPath,
      sessionId: session.session_id,
      to: "codex",
      note: "E2Eだけ見て",
    });

    await syncAll({ linear });
    const queued = await readJsonl(globalPaths().outbox, outboxItemSchema);
    expect(queued).toHaveLength(1);
    expect(String(queued[0].payload.body)).toContain("引き継ぎ作成");
    expect(linear.comments).toHaveLength(commentCountBeforeHandoff);

    await syncAll({ linear });
    expect(await readJsonl(globalPaths().outbox, outboxItemSchema)).toHaveLength(0);
    expect(linear.comments.filter((item) => item.body.includes("引き継ぎ作成"))).toHaveLength(1);

    await syncAll({ linear });
    expect(linear.comments.filter((item) => item.body.includes("引き継ぎ作成"))).toHaveLength(1);
  });
});

describe("task-os doctor", () => {
  it("reports missing Linear API key as a failure", async () => {
    await initGlobal();
    const result = await runDoctor();
    expect(result.ok).toBe(false);
    expect(result.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "linear.apiKey",
          status: "FAIL",
        }),
      ]),
    );
  });

  it("validates Linear viewer, team, and status mapping with read-only checks", async () => {
    await initGlobal();
    process.env.TASK_OS_LINEAR_API_KEY = "test-key";
    const configPath = globalPaths().config;
    const config = YAML.parse(await fs.readFile(configPath, "utf8")) as Record<string, unknown>;
    config.linear = {
      ...(config.linear as Record<string, unknown>),
      teamId: "team-1",
    };
    await fs.writeFile(configPath, YAML.stringify(config), "utf8");

    const linear: DoctorLinearApi = {
      async getViewer() {
        return { id: "viewer-1", name: "Test User", email: "test@example.com" };
      },
      async listTeams() {
        return [{ id: "team-1", key: "TOS", name: "Task OS" }];
      },
      async getTeam() {
        return { id: "team-1", key: "TOS", name: "Task OS" };
      },
      async listTeamStates() {
        return [
          { id: "state-active", name: "In Progress" },
          { id: "state-blocked", name: "Blocked" },
          { id: "state-review", name: "In Review" },
          { id: "state-done", name: "Done" },
        ];
      },
    };

    const result = await runDoctor({ linear });
    expect(result.ok).toBe(true);
    expect(result.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "linear.viewer", status: "OK" }),
        expect.objectContaining({ name: "linear.teamId", status: "OK" }),
        expect.objectContaining({ name: "linear.status.done", status: "OK" }),
      ]),
    );
  });
});

function countHookCommands(config: unknown, event: string, commandFragment: string): number {
  const root = config as {
    hooks?: Record<string, Array<{ hooks?: Array<{ command?: string }> }>>;
  };
  return (root.hooks?.[event] ?? []).flatMap((group) => group.hooks ?? []).filter((hook) => hook.command?.includes(commandFragment)).length;
}
