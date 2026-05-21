import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import YAML from "yaml";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);

type LinearRequest = {
  query: string;
  variables?: Record<string, unknown>;
};

let tempRoot: string;
let repoPath: string;
let homePath: string;
let codexHomePath: string;
let server: http.Server;
let apiUrl: string;
let requests: LinearRequest[];
let originalTaskOsHome: string | undefined;
let originalLinearApiKey: string | undefined;
let originalTaskOsCodexHome: string | undefined;

beforeEach(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "task-os-e2e-"));
  repoPath = path.join(tempRoot, "repo");
  homePath = path.join(tempRoot, "home");
  codexHomePath = path.join(tempRoot, "codex-home");
  await fs.mkdir(repoPath, { recursive: true });
  requests = [];

  server = http.createServer(async (request, response) => {
    if (request.method !== "POST") {
      response.writeHead(405);
      response.end();
      return;
    }

    const body = await readBody(request);
    const parsed = JSON.parse(body) as LinearRequest;
    requests.push(parsed);
    const query = parsed.query;

    response.setHeader("content-type", "application/json");
    if (query.includes("Viewer")) {
      response.end(
        JSON.stringify({
          data: {
            viewer: { id: "viewer-1", name: "Test User", email: "test@example.com" },
          },
        }),
      );
      return;
    }
    if (query.includes("Teams")) {
      response.end(
        JSON.stringify({
          data: {
            teams: { nodes: [{ id: "team-1", key: "TOS", name: "Task OS" }] },
          },
        }),
      );
      return;
    }
    if (query.includes("TeamStates")) {
      response.end(
        JSON.stringify({
          data: {
            team: {
              states: {
                nodes: [
                  { id: "state-active", name: "In Progress" },
                  { id: "state-blocked", name: "Blocked" },
                  { id: "state-review", name: "In Review" },
                  { id: "state-done", name: "Done" },
                ],
              },
            },
          },
        }),
      );
      return;
    }
    if (query.includes("LinearUsers")) {
      response.end(
        JSON.stringify({
          data: {
            users: {
              nodes: [
                {
                  id: "user-hibiki",
                  name: "hibiki.tatsuno",
                  displayName: "hibiki.tatsuno",
                  email: "hibiki@example.com",
                },
              ],
            },
          },
        }),
      );
      return;
    }
    if (query.includes("LinearIssueLabels")) {
      response.end(
        JSON.stringify({
          data: {
            issueLabels: {
              nodes: [
                { id: "label-development", name: "development", team: { id: "team-1", key: "TOS", name: "Task OS" } },
              ],
            },
          },
        }),
      );
      return;
    }
    if (query.includes("LinearProjects")) {
      response.end(
        JSON.stringify({
          data: {
            projects: {
              nodes: [
                {
                  id: "project-visibility",
                  name: "Agent Visibility",
                  slugId: "agent-visibility",
                  teams: { nodes: [{ id: "team-1", key: "TOS", name: "Task OS" }] },
                },
              ],
            },
          },
        }),
      );
      return;
    }
    if (query.includes("query Team(")) {
      response.end(
        JSON.stringify({
          data: {
            team: { id: "team-1", key: "TOS", name: "Task OS" },
          },
        }),
      );
      return;
    }
    if (query.includes("IssueCreate")) {
      response.end(
        JSON.stringify({
          data: {
            issueCreate: {
              success: true,
              issue: { id: "issue-1", identifier: "TOS-1", url: "https://linear.local/TOS-1" },
            },
          },
        }),
      );
      return;
    }
    if (query.includes("CommentCreate")) {
      response.end(
        JSON.stringify({
          data: {
            commentCreate: {
              success: true,
              comment: { id: `comment-${requests.length}`, url: "https://linear.local/comment" },
            },
          },
        }),
      );
      return;
    }
    if (query.includes("IssueUpdate")) {
      response.end(JSON.stringify({ data: { issueUpdate: { success: true } } }));
      return;
    }
    if (query.includes("query Issue")) {
      response.end(
        JSON.stringify({
          data: {
            issue: { id: "issue-existing", identifier: "TOS-999", url: "https://linear.local/TOS-999" },
          },
        }),
      );
      return;
    }

    response.writeHead(400);
    response.end(JSON.stringify({ errors: [{ message: "unexpected query" }] }));
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("server did not bind to a TCP port");
  apiUrl = `http://127.0.0.1:${address.port}/graphql`;

  originalTaskOsHome = process.env.TASK_OS_HOME;
  originalLinearApiKey = process.env.TASK_OS_LINEAR_API_KEY;
  originalTaskOsCodexHome = process.env.TASK_OS_CODEX_HOME;
  process.env.TASK_OS_HOME = homePath;
  process.env.TASK_OS_CODEX_HOME = codexHomePath;
  process.env.TASK_OS_LINEAR_API_KEY = "test-linear-key";
});

afterEach(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  process.env.TASK_OS_HOME = originalTaskOsHome;
  process.env.TASK_OS_LINEAR_API_KEY = originalLinearApiKey;
  process.env.TASK_OS_CODEX_HOME = originalTaskOsCodexHome;
  await fs.rm(tempRoot, { recursive: true, force: true });
});

describe("CLI E2E", () => {
  it("runs local session lifecycle and mirrors it through Linear GraphQL", async () => {
    await cli("init");
    await rewriteConfig();
    const doctor = await cli("doctor");
    expect(doctor.stdout).toContain("task-os doctor: OK");
    await cli("register", "--repo", repoPath);
    const start = await cli("start", "E2E session", "--type", "research", "--repo", repoPath);
    const sessionId = start.stdout.trim().split(/\s+/)[0];

    await cli("fork", sessionId, "--repo", repoPath, "--note", "parallel check");
    const current = JSON.parse(
      await fs.readFile(path.join(repoPath, ".agent", "current_session.json"), "utf8"),
    ) as { session_id: string };
    const forkId = current.session_id;

    await cli("handoff", forkId, "--repo", repoPath, "--to", "codex", "--note", "E2Eだけ見て");
    await cli("session-end", forkId, "--repo", repoPath, "--summary", "ready for review");
    await cli("sync");
    await cli("finish", forkId, "--repo", repoPath);
    await cli("sync");
    const status = await cli("status");

    const forkSessionPath = path.join(repoPath, ".agent", "sessions", forkId, "session.json");
    const forkTaskPath = path.join(repoPath, ".agent", "sessions", forkId, "TASK.md");
    const forkSession = JSON.parse(await fs.readFile(forkSessionPath, "utf8")) as {
      task_status: string;
      session_status: string;
      linear_issue_key: string;
      parent_session_id: string;
    };
    const taskText = await fs.readFile(forkTaskPath, "utf8");

    expect(forkSession.task_status).toBe("done");
    expect(forkSession.session_status).toBe("ended");
    expect(forkSession.linear_issue_key).toBe("TOS-1");
    expect(forkSession.parent_session_id).toBe(sessionId);
    expect(taskText).toContain("- task_status: done");
    expect(taskText).toContain("- session_status: ended");
    expect(status.stdout).toContain(`[done/ended] TOS-1`);

    const operations = requests.map((request) => request.query);
    expect(operations.filter((query) => query.includes("IssueCreate"))).toHaveLength(1);
    expect(operations.some((query) => query.includes("CommentCreate"))).toBe(true);
    expect(operations.filter((query) => query.includes("IssueUpdate")).length).toBeGreaterThanOrEqual(2);
    expect(
      requests.some((request) =>
        JSON.stringify(request.variables ?? {}).includes("引き継ぎ作成"),
      ),
    ).toBe(true);
    expect(await fs.readFile(path.join(homePath, "outbox.jsonl"), "utf8")).toBe("");
  });

  it("creates local sessions and warns clearly when Linear is not configured", async () => {
    await cli("init", { apiKey: false });
    await cli("register", "--repo", repoPath, { apiKey: false });
    const start = await cli("start", "Local only session", "--repo", repoPath, { apiKey: false });

    expect(start.stdout).toContain("pending-linear");
    expect(start.stderr).toContain("warning:");
    expect(start.stderr).toContain("task-os doctor");
    const sessionId = start.stdout.trim().split(/\s+/)[0];
    await expect(
      fs.stat(path.join(repoPath, ".agent", "sessions", sessionId, "session.json")),
    ).resolves.toBeTruthy();
  });

  it("saves plans and logs stop snapshots without ending the session", async () => {
    await cli("init");
    await rewriteConfig();
    await cli("register", "--repo", repoPath);
    const start = await cli("start", "Plan logging session", "--repo", repoPath);
    const sessionId = start.stdout.trim().split(/\s+/)[0];

    await expect(cli("plan", "check", sessionId, "--repo", repoPath, "--required")).rejects.toMatchObject({
      code: 1,
      stdout: expect.stringContaining("plan missing"),
    });
    await cliStdin(
      ["plan", "save", sessionId, "--repo", repoPath, "--stdin"],
      "# Implementation Plan\n\nCapture PLAN.md and stop logs.\n",
    );
    await cli(
      "log",
      sessionId,
      "--repo",
      repoPath,
      "--kind",
      "stop_snapshot",
      "--agent",
      "codex",
      "--message",
      "Stop hook snapshot",
    );
    await cli("plan", "check", sessionId, "--repo", repoPath, "--required");
    await cli("sync");
    await cli("sync");

    const sessionPath = path.join(repoPath, ".agent", "sessions", sessionId, "session.json");
    const planPath = path.join(repoPath, ".agent", "sessions", sessionId, "PLAN.md");
    const taskPath = path.join(repoPath, ".agent", "sessions", sessionId, "TASK.md");
    const savedSession = JSON.parse(await fs.readFile(sessionPath, "utf8")) as {
      task_status: string;
      session_status: string;
    };

    expect(savedSession.task_status).toBe("active");
    expect(savedSession.session_status).toBe("active");
    expect(await fs.readFile(planPath, "utf8")).toContain("Capture PLAN.md");
    expect(await fs.readFile(taskPath, "utf8")).toContain("[stop_snapshot/codex] Stop hook snapshot");
    expect(
      requests.filter((request) => JSON.stringify(request.variables ?? {}).includes("Stop hook snapshot")),
    ).toHaveLength(1);
    expect(
      requests.filter((request) => JSON.stringify(request.variables ?? {}).includes("種別: plan")),
    ).toHaveLength(1);
  });

  it("sets up Linear from stdin-backed ~/.task-os/.env", async () => {
    await cli("init", { apiKey: false });
    await rewriteConfig({ teamId: null });
    const setup = await cliStdin(
      ["setup", "linear", "--api-key-stdin", "--team-id", "team-1"],
      "lin_api_from_stdin",
      { apiKey: false },
    );
    const doctor = await cli("doctor", { apiKey: false });
    const envStat = await fs.stat(path.join(homePath, ".env"));

    expect(setup.stdout).toContain("Saved TASK_OS_LINEAR_API_KEY");
    expect(setup.stdout).not.toContain("lin_api_from_stdin");
    expect(doctor.stdout).toContain("task-os doctor: OK");
    expect(doctor.stdout).toContain("env.source");
    expect(doctor.stdout).not.toContain("lin_api_from_stdin");
    expect(envStat.mode & 0o777).toBe(0o600);
  });

  it("imports Linear API key from a repo env file for later commands", async () => {
    await cli("init", { apiKey: false });
    await rewriteConfig({
      teamId: null,
      teamKey: "TOS",
      labelNames: ["development"],
      projectName: "Agent Visibility",
    });
    const sourceEnv = path.join(repoPath, ".env");
    await fs.writeFile(sourceEnv, "TASK_OS_LINEAR_API_KEY=lin_api_imported_from_repo\n", "utf8");

    const setup = await cli("setup", "linear", "--import-env", "--from", sourceEnv, { apiKey: false });
    const doctor = await cli("doctor", { apiKey: false });

    expect(setup.stdout).toContain("Imported TASK_OS_LINEAR_API_KEY");
    expect(setup.stdout).not.toContain("lin_api_imported_from_repo");
    expect(doctor.stdout).toContain("task-os doctor: OK");
    expect(doctor.stdout).not.toContain("lin_api_imported_from_repo");
  });

  it("creates Linear issues from a configured team key", async () => {
    await cli("init");
    await rewriteConfig({
      teamId: null,
      teamKey: "TOS",
      labelNames: ["development"],
      projectName: "Agent Visibility",
    });
    const doctor = await cli("doctor");
    await cli("register", "--repo", repoPath);
    await cli("start", "Team key session", "--repo", repoPath);

    const issueCreate = requests.find((request) => request.query.includes("IssueCreate"));
    expect(doctor.stdout).toContain("task-os doctor: OK");
    expect(doctor.stdout).toContain("linear.teamKey");
    expect(issueCreate?.variables).toMatchObject({
      input: {
        teamId: "team-1",
        assigneeId: "user-hibiki",
        labelIds: ["label-development"],
        projectId: "project-visibility",
      },
    });
  });

  it("installs hooks on register and creates one Linear issue from first UserPromptSubmit", async () => {
    await cli("init");
    await rewriteConfig();
    await cli("register", "--repo", repoPath);
    await cli("register", "--repo", repoPath);

    const claudeSettings = JSON.parse(
      await fs.readFile(path.join(repoPath, ".claude", "settings.local.json"), "utf8"),
    );
    const codexHooks = JSON.parse(await fs.readFile(path.join(codexHomePath, "hooks.json"), "utf8"));

    expect(countHookCommands(claudeSettings, "UserPromptSubmit", "hook run --agent claude-code --event UserPromptSubmit")).toBe(1);
    expect(countHookCommands(claudeSettings, "SessionEnd", "hook run --agent claude-code --event SessionEnd")).toBe(1);
    expect(countHookCommands(codexHooks, "UserPromptSubmit", "hook run --agent codex --event UserPromptSubmit")).toBe(1);
    expect(countHookCommands(codexHooks, "SessionEnd", "hook run --agent codex --event SessionEnd")).toBe(0);

    const firstPrompt = await cliStdin(
      ["hook", "run", "--agent", "claude-code", "--event", "UserPromptSubmit"],
      JSON.stringify({
        session_id: "claude-e2e-session",
        cwd: repoPath,
        hook_event_name: "UserPromptSubmit",
        prompt: "Hook-created Linear issue",
      }),
    );
    await cliStdin(
      ["hook", "run", "--agent", "claude-code", "--event", "UserPromptSubmit"],
      JSON.stringify({
        session_id: "claude-e2e-session",
        cwd: repoPath,
        hook_event_name: "UserPromptSubmit",
        prompt: "Continue the same task",
      }),
    );
    await cli("sync");

    const sessionsDir = path.join(repoPath, ".agent", "sessions");
    const sessionIds = await fs.readdir(sessionsDir);
    expect(sessionIds).toHaveLength(1);
    expect(firstPrompt.stdout).toContain("additionalContext");
    expect(firstPrompt.stdout).toContain(sessionIds[0]);
    expect(requests.filter((request) => request.query.includes("IssueCreate"))).toHaveLength(1);

    await cliStdin(
      ["hook", "run", "--agent", "claude-code", "--event", "SessionEnd"],
      JSON.stringify({
        session_id: "claude-e2e-session",
        cwd: repoPath,
        hook_event_name: "SessionEnd",
        reason: "prompt_input_exit",
      }),
    );
    await cli("sync");

    const session = JSON.parse(
      await fs.readFile(path.join(sessionsDir, sessionIds[0], "session.json"), "utf8"),
    ) as { task_status: string; session_status: string };
    expect(session.task_status).toBe("needs_review");
    expect(session.session_status).toBe("ended");
    expect(
      requests.some((request) => JSON.stringify(request.variables ?? {}).includes("state-review")),
    ).toBe(true);
  });
});

async function rewriteConfig(overrides: {
  teamId?: string | null;
  teamKey?: string;
  labelNames?: string[];
  projectName?: string;
} = {}) {
  const configPath = path.join(homePath, "config.yaml");
  const config = YAML.parse(await fs.readFile(configPath, "utf8")) as Record<string, unknown>;
  const teamId = overrides.teamId === undefined ? "team-1" : overrides.teamId;
  const linearConfig = { ...(config.linear as Record<string, unknown>) };
  if (teamId === null) delete linearConfig.teamId;
  if (overrides.teamKey === undefined) delete linearConfig.teamKey;
  config.linear = {
    ...linearConfig,
    apiUrl,
    statusIds: {
      active: "state-active",
      blocked: "state-blocked",
      needs_review: "state-review",
      done: "state-done",
    },
    assigneeName: "hibiki.tatsuno",
    labelNames: overrides.labelNames ?? [],
    ...(overrides.projectName === undefined ? {} : { projectName: overrides.projectName }),
    ...(teamId === null ? {} : { teamId }),
    ...(overrides.teamKey === undefined ? {} : { teamKey: overrides.teamKey }),
  };
  await fs.writeFile(configPath, YAML.stringify(config), "utf8");
}

async function cli(...argsAndOptions: Array<string | { apiKey?: boolean }>) {
  const maybeOptions = argsAndOptions.at(-1);
  const options =
    typeof maybeOptions === "object" && maybeOptions !== null
      ? (argsAndOptions.pop() as { apiKey?: boolean })
      : {};
  const env = {
    ...process.env,
    TASK_OS_HOME: homePath,
    TASK_OS_CODEX_HOME: codexHomePath,
    TASK_OS_LINEAR_API_KEY: "test-linear-key",
  };
  if (options.apiKey === false) delete env.TASK_OS_LINEAR_API_KEY;
  return execFileAsync("node", [path.join(process.cwd(), "dist", "cli.js"), ...(argsAndOptions as string[])], {
    cwd: process.cwd(),
    env,
  });
}

async function cliStdin(args: string[], input: string, options: { apiKey?: boolean } = {}) {
  const env = {
    ...process.env,
    TASK_OS_HOME: homePath,
    TASK_OS_CODEX_HOME: codexHomePath,
    TASK_OS_LINEAR_API_KEY: "test-linear-key",
  };
  if (options.apiKey === false) delete env.TASK_OS_LINEAR_API_KEY;
  const child = spawn("node", [path.join(process.cwd(), "dist", "cli.js"), ...args], {
    cwd: process.cwd(),
    env,
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout += chunk.toString();
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });
  child.stdin.end(input);
  return new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(Object.assign(new Error(`CLI exited with code ${code}`), { code, stdout, stderr }));
      }
    });
  });
}

function countHookCommands(config: unknown, event: string, commandFragment: string): number {
  const root = config as {
    hooks?: Record<string, Array<{ hooks?: Array<{ command?: string }> }>>;
  };
  return (root.hooks?.[event] ?? []).flatMap((group) => group.hooks ?? []).filter((hook) => hook.command?.includes(commandFragment)).length;
}

async function readBody(request: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}
