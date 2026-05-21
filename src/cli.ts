#!/usr/bin/env node
import { Command } from "commander";
import { initGlobal, registerRepo } from "./config.js";
import { LinearClient } from "./linear.js";
import { loadConfig } from "./config.js";
import { installLaunchd } from "./launchd.js";
import { formatDoctorText, runDoctor } from "./doctor.js";
import { parseTaskStatus, endSession, finishSession, forkSession, handoffSession, startSession } from "./session.js";
import { printStatus } from "./status.js";
import { syncAll } from "./sync.js";
import { watchRepos } from "./watch.js";

const program = new Command();

program
  .name("task-os")
  .description("Local AI session state mirrored to Linear for human visibility")
  .version("0.1.0");

program
  .command("init")
  .description("Create ~/.task-os global state")
  .action(async () => {
    const home = await initGlobal();
    console.log(`Initialized task-os at ${home}`);
  });

program
  .command("register")
  .description("Register the current repository and create .agent/")
  .option("--repo <path>", "repo path", process.cwd())
  .action(async (options: { repo: string }) => {
    await registerRepo(options.repo);
    console.log(`Registered ${options.repo}`);
  });

program
  .command("start")
  .description("Start a local session and mirror it to Linear when configured")
  .argument("<title...>", "session title")
  .option("--type <type>", "research|coding|planning|ops", "coding")
  .option("--linear-issue <key>", "link to an existing Linear issue")
  .option("--repo <path>", "repo path", process.cwd())
  .option("--agent <name>", "agent name")
  .action(async (titleParts: string[], options: StartCommandOptions) => {
    const linearClient = await optionalLinearClient();
    const warnings: string[] = [];
    if (linearClient.warning && !options.linearIssue) warnings.push(linearClient.warning);
    const session = await startSession({
      title: titleParts.join(" "),
      type: options.type,
      linearIssue: options.linearIssue,
      repoPath: options.repo,
      agent: options.agent,
      linear: linearClient.client,
      onLinearWarning: (message) => warnings.push(message),
    });
    console.log(`${session.session_id} ${session.linear_issue_key ?? "pending-linear"} ${session.title}`);
    for (const warning of warnings) console.warn(`warning: ${warning}`);
  });

program
  .command("fork")
  .description("Create a child session that shares the parent Linear issue")
  .argument("[session_id]", "parent session id")
  .option("--repo <path>", "repo path", process.cwd())
  .option("--note <note>", "fork note")
  .action(async (sessionId: string | undefined, options: { repo: string; note?: string }) => {
    const session = await forkSession({
      sessionId,
      repoPath: options.repo,
      note: options.note,
    });
    console.log(`${session.session_id} forked ${session.parent_session_id} -> ${session.linear_issue_key ?? "pending-linear"}`);
  });

program
  .command("session-end")
  .description("Mark a session as ended without necessarily marking the task done")
  .argument("[session_id]", "session id")
  .option("--repo <path>", "repo path", process.cwd())
  .option("--task-status <status>", "active|needs_review|blocked|done")
  .option("--summary <summary>", "session summary")
  .action(async (sessionId: string | undefined, options: SessionEndCommandOptions) => {
    const session = await endSession({
      sessionId,
      repoPath: options.repo,
      taskStatus: options.taskStatus ? parseTaskStatus(options.taskStatus) : undefined,
      summary: options.summary,
    });
    console.log(`${session.session_id} ended task_status=${session.task_status}`);
  });

program
  .command("handoff")
  .description("Record a handoff to another agent and mirror it as a Linear comment")
  .requiredOption("--to <agent>", "target agent, e.g. codex or claude-code")
  .option("--note <note>", "handoff note")
  .option("--task-status <status>", "active|needs_review|blocked")
  .option("--repo <path>", "repo path", process.cwd())
  .argument("[session_id]", "session id")
  .action(async (sessionId: string | undefined, options: HandoffCommandOptions) => {
    const parsedStatus = options.taskStatus ? parseTaskStatus(options.taskStatus) : undefined;
    if (parsedStatus === "done") {
      throw new Error("handoff --task-status does not accept done; use task-os finish for done");
    }
    const session = await handoffSession({
      sessionId,
      repoPath: options.repo,
      to: options.to,
      note: options.note,
      taskStatus: parsedStatus,
    });
    console.log(`${session.session_id} handoff -> ${options.to}`);
  });

program
  .command("finish")
  .description("Mark task_status=done locally; daemon/sync moves Linear to Done")
  .argument("[session_id]", "session id")
  .option("--repo <path>", "repo path", process.cwd())
  .action(async (sessionId: string | undefined, options: { repo: string }) => {
    const session = await finishSession(sessionId, options.repo);
    console.log(`${session.session_id} task_status=${session.task_status}`);
  });

program
  .command("status")
  .description("Show registered repos and sessions")
  .action(async () => {
    await printStatus();
  });

program
  .command("sync")
  .description("Synchronize local session state to Linear")
  .action(async () => {
    const result = await syncAll();
    console.log(
      `sessions=${result.sessionsScanned} issues=${result.issuesCreated} comments=${result.commentsPosted} statuses=${result.statusesUpdated} outbox=${result.outboxRemaining}`,
    );
    for (const warning of result.warnings) console.warn(warning);
  });

program
  .command("doctor")
  .description("Diagnose task-os local state and Linear connectivity")
  .option("--json", "print machine-readable JSON", false)
  .action(async (options: { json: boolean }) => {
    const result = await runDoctor();
    if (options.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(formatDoctorText(result));
    }
    if (!result.ok) process.exitCode = 1;
  });

program
  .command("watch")
  .description("Run foreground daemon that watches registered repos")
  .action(async () => {
    await watchRepos();
  });

program
  .command("install-launchd")
  .description("Install a macOS launchd job for task-os watch")
  .option("--load", "load the launchd job immediately", false)
  .action(async (options: { load: boolean }) => {
    const plist = await installLaunchd({ load: options.load });
    console.log(`Installed ${plist}${options.load ? " and loaded it" : ""}`);
  });

program.parseAsync(process.argv).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

async function optionalLinearClient(): Promise<{ client?: LinearClient; warning?: string }> {
  try {
    return { client: new LinearClient(await loadConfig()) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      warning: `Linear issue will not be created now: ${message}. Run task-os doctor to diagnose Linear configuration.`,
    };
  }
}

type StartCommandOptions = {
  type: "research" | "coding" | "planning" | "ops";
  linearIssue?: string;
  repo: string;
  agent?: string;
};

type SessionEndCommandOptions = {
  repo: string;
  taskStatus?: string;
  summary?: string;
};

type HandoffCommandOptions = {
  to: string;
  note?: string;
  taskStatus?: string;
  repo: string;
};
