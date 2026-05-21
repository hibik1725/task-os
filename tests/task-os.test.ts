import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initGlobal, readRepos, readSessionIndex, registerRepo } from "../src/config.js";
import { runDoctor, type DoctorLinearApi } from "../src/doctor.js";
import type { LinearApi, LinearIssueRef } from "../src/linear.js";
import { globalPaths, sessionPaths } from "../src/paths.js";
import { readJson, readJsonl } from "../src/fs-json.js";
import { eventSchema, outboxItemSchema, sessionStateSchema } from "../src/schemas.js";
import { endSession, finishSession, forkSession, handoffSession, startSession } from "../src/session.js";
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

beforeEach(async () => {
  originalTaskOsHome = process.env.TASK_OS_HOME;
  originalLinearApiKey = process.env.TASK_OS_LINEAR_API_KEY;
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "task-os-test-"));
  process.env.TASK_OS_HOME = path.join(tempRoot, ".task-os");
  delete process.env.TASK_OS_LINEAR_API_KEY;
  repoPath = path.join(tempRoot, "repo");
  await fs.mkdir(repoPath, { recursive: true });
});

afterEach(async () => {
  process.env.TASK_OS_HOME = originalTaskOsHome;
  process.env.TASK_OS_LINEAR_API_KEY = originalLinearApiKey;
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
    expect(linear.comments.some((item) => item.body.includes("session ended"))).toBe(true);
    expect(linear.comments.some((item) => item.body.includes("task finished"))).toBe(true);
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

    expect(linear.comments.some((item) => item.body.includes("handoff created"))).toBe(true);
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
    expect(String(queued[0].payload.body)).toContain("handoff created");
    expect(linear.comments).toHaveLength(commentCountBeforeHandoff);

    await syncAll({ linear });
    expect(await readJsonl(globalPaths().outbox, outboxItemSchema)).toHaveLength(0);
    expect(linear.comments.filter((item) => item.body.includes("handoff created"))).toHaveLength(1);

    await syncAll({ linear });
    expect(linear.comments.filter((item) => item.body.includes("handoff created"))).toHaveLength(1);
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
