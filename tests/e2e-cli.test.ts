import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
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
let server: http.Server;
let apiUrl: string;
let requests: LinearRequest[];
let originalTaskOsHome: string | undefined;
let originalLinearApiKey: string | undefined;

beforeEach(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "task-os-e2e-"));
  repoPath = path.join(tempRoot, "repo");
  homePath = path.join(tempRoot, "home");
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
  process.env.TASK_OS_HOME = homePath;
  process.env.TASK_OS_LINEAR_API_KEY = "test-linear-key";
});

afterEach(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  process.env.TASK_OS_HOME = originalTaskOsHome;
  process.env.TASK_OS_LINEAR_API_KEY = originalLinearApiKey;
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
        JSON.stringify(request.variables ?? {}).includes("handoff created"),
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
});

async function rewriteConfig() {
  const configPath = path.join(homePath, "config.yaml");
  const config = YAML.parse(await fs.readFile(configPath, "utf8")) as Record<string, unknown>;
  config.linear = {
    ...(config.linear as Record<string, unknown>),
    apiUrl,
    teamId: "team-1",
    statusIds: {
      active: "state-active",
      blocked: "state-blocked",
      needs_review: "state-review",
      done: "state-done",
    },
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
    TASK_OS_LINEAR_API_KEY: "test-linear-key",
  };
  if (options.apiKey === false) delete env.TASK_OS_LINEAR_API_KEY;
  return execFileAsync("node", [path.join(process.cwd(), "dist", "cli.js"), ...(argsAndOptions as string[])], {
    cwd: process.cwd(),
    env,
  });
}

async function readBody(request: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}
