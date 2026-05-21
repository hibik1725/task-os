#!/usr/bin/env node
import fs from "node:fs/promises";
import { Command } from "commander";
import { importLinearApiKeyFromEnvFiles, loadTaskOsEnv, writeEnvExample, writeLinearApiKeyEnv } from "./env.js";
import { initGlobal, registerRepo } from "./config.js";
import {
  installLocalHooks,
  parseHookAgent,
  parseHookEvent,
  parseHookTargets,
  runHook,
} from "./hooks.js";
import { LinearClient } from "./linear.js";
import { loadConfig } from "./config.js";
import { installLaunchd } from "./launchd.js";
import { formatDoctorText, runDoctor } from "./doctor.js";
import {
  printLinearLabels,
  printLinearProjects,
  printLinearTeams,
  printLinearUsers,
  updateLinearAssignee,
  updateLinearLabels,
  updateLinearProject,
  updateLinearTeamId,
  updateLinearTeamKey,
} from "./setup.js";
import {
  checkSessionPlan,
  logSession,
  parseSessionLogKind,
  parseTaskStatus,
  planPath,
  saveSessionPlan,
  endSession,
  finishSession,
  forkSession,
  handoffSession,
  startSession,
} from "./session.js";
import { printStatus } from "./status.js";
import { syncAll } from "./sync.js";
import { watchRepos } from "./watch.js";

loadTaskOsEnv();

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
  .description("Register the current repository, create .agent/, and install local AI hooks")
  .option("--repo <path>", "repo path", process.cwd())
  .option("--no-hooks", "skip Claude/Codex hook installation")
  .option("--hooks <targets>", "comma-separated hook targets: claude,codex")
  .action(async (options: RegisterCommandOptions) => {
    await registerRepo(options.repo);
    console.log(`Registered ${options.repo}`);
    const targets = parseHookTargets(options.hooks);
    if (targets.length > 0) {
      const result = await installLocalHooks(options.repo, { targets });
      for (const installed of result.installed) {
        console.log(`Installed ${installed.target} hooks at ${installed.path}`);
      }
      for (const message of result.messages) console.warn(message);
    }
  });

const setup = program
  .command("setup")
  .description("Configure task-os integrations and local secret files");

setup
  .command("env-example")
  .description("Regenerate ~/.task-os/.env.example")
  .action(async () => {
    console.log(`Wrote ${await writeEnvExample()}`);
  });

setup
  .command("linear")
  .description("Configure Linear API key and team settings")
  .option("--api-key-stdin", "read TASK_OS_LINEAR_API_KEY from stdin and save it to ~/.task-os/.env", false)
  .option("--import-env", "import TASK_OS_LINEAR_API_KEY from process.env or env files into ~/.task-os/.env", false)
  .option("--from <path>", "env file or directory to import from; implies --import-env")
  .option("--team-id <id>", "Linear team id to store in ~/.task-os/config.yaml")
  .option("--team-key <key-or-url>", "Linear team key or team URL to store in ~/.task-os/config.yaml")
  .option("--assignee-id <id>", "default Linear assignee user id for new issues")
  .option("--assignee-name <name>", "default Linear assignee name/display name for new issues")
  .option("--assignee-email <email>", "default Linear assignee email for new issues")
  .option("--project-id <id>", "Linear project id for new issues")
  .option("--project-name <name>", "Linear project name for new issues")
  .option("--project-slug-id <slugId>", "Linear project slugId for new issues")
  .option("--labels <names>", "comma-separated Linear label names for new issues")
  .option("--label-ids <ids>", "comma-separated Linear label ids for new issues")
  .option("--clear-labels", "clear configured Linear label ids and label names", false)
  .option("--print-teams", "print visible Linear teams using the configured API key", false)
  .option("--print-users", "print visible Linear users using the configured API key", false)
  .option("--print-labels", "print visible Linear labels using the configured API key", false)
  .option("--print-projects", "print visible Linear projects using the configured API key", false)
  .action(async (options: SetupLinearCommandOptions) => {
    if (options.teamId && options.teamKey) throw new Error("Use either --team-id or --team-key, not both");
    if (options.apiKeyStdin && (options.importEnv || options.from)) {
      throw new Error("Use either --api-key-stdin or --import-env/--from, not both");
    }
    const wrote: string[] = [];
    if (options.apiKeyStdin) {
      const envPath = await writeLinearApiKeyEnv(await readStdin());
      wrote.push(`Saved TASK_OS_LINEAR_API_KEY to ${envPath}`);
    }
    if (options.importEnv || options.from) {
      const result = await importLinearApiKeyFromEnvFiles({ from: options.from });
      const source = result.sourcePath ?? result.source;
      wrote.push(`Imported TASK_OS_LINEAR_API_KEY from ${source} to ${result.envPath}`);
    }
    if (options.teamId) {
      await updateLinearTeamId(options.teamId);
      wrote.push("Updated linear.teamId in ~/.task-os/config.yaml");
    }
    if (options.teamKey) {
      const config = await updateLinearTeamKey(options.teamKey);
      wrote.push(`Updated linear.teamKey=${config.linear.teamKey} in ~/.task-os/config.yaml`);
    }
    if (options.assigneeId || options.assigneeName || options.assigneeEmail) {
      await updateLinearAssignee({
        id: options.assigneeId,
        name: options.assigneeName,
        email: options.assigneeEmail,
      });
      wrote.push("Updated Linear default assignee in ~/.task-os/config.yaml");
    }
    if (options.projectId || options.projectName || options.projectSlugId) {
      await updateLinearProject({
        id: options.projectId,
        name: options.projectName,
        slugId: options.projectSlugId,
      });
      wrote.push("Updated Linear default project in ~/.task-os/config.yaml");
    }
    if (options.labels || options.labelIds || options.clearLabels) {
      await updateLinearLabels({
        names: options.labels ? splitCsv(options.labels) : undefined,
        ids: options.labelIds ? splitCsv(options.labelIds) : undefined,
        clear: options.clearLabels,
      });
      wrote.push("Updated Linear default labels in ~/.task-os/config.yaml");
    }
    if (options.printTeams || options.printUsers || options.printLabels || options.printProjects) {
      if (wrote.length > 0) {
        for (const line of wrote) console.log(line);
      }
      if (options.printTeams) console.log(await printLinearTeams());
      if (options.printUsers) console.log(await printLinearUsers());
      if (options.printLabels) console.log(await printLinearLabels());
      if (options.printProjects) console.log(await printLinearProjects());
      return;
    }
    if (wrote.length === 0) {
      throw new Error(
        "setup linear requires a setting flag, --print-teams, --print-users, --print-labels, or --print-projects",
      );
    }
    for (const line of wrote) console.log(line);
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
  .command("log")
  .description("Append a non-terminal session log entry")
  .argument("[session_id]", "session id")
  .option("--repo <path>", "repo path", process.cwd())
  .option("--kind <kind>", "note|stop_snapshot|session_end_snapshot|plan_missing", "note")
  .option("--agent <agent>", "agent name, e.g. codex or claude-code")
  .requiredOption("--message <text>", "log message")
  .action(async (sessionId: string | undefined, options: LogCommandOptions) => {
    const session = await logSession({
      sessionId,
      repoPath: options.repo,
      kind: parseSessionLogKind(options.kind),
      agent: options.agent,
      message: options.message,
    });
    console.log(`${session.session_id} logged ${options.kind}`);
  });

const plan = program
  .command("plan")
  .description("Manage the canonical PLAN.md for a session");

plan
  .command("path")
  .description("Print the canonical PLAN.md path")
  .argument("[session_id]", "session id")
  .option("--repo <path>", "repo path", process.cwd())
  .option("--ensure", "create PLAN.md skeleton if it is missing", false)
  .action(async (sessionId: string | undefined, options: PlanPathCommandOptions) => {
    console.log(await planPath({ sessionId, repoPath: options.repo, ensure: options.ensure }));
  });

plan
  .command("save")
  .description("Save plan content into the canonical PLAN.md")
  .argument("[session_id]", "session id")
  .option("--repo <path>", "repo path", process.cwd())
  .option("--file <path>", "read plan content from a file")
  .option("--stdin", "read plan content from stdin", false)
  .action(async (sessionId: string | undefined, options: PlanSaveCommandOptions) => {
    if (options.file && options.stdin) throw new Error("Use either --file or --stdin, not both");
    if (!options.file && !options.stdin) throw new Error("plan save requires --file or --stdin");
    const content = options.stdin ? await readStdin() : await fs.readFile(options.file as string, "utf8");
    const result = await saveSessionPlan({
      sessionId,
      repoPath: options.repo,
      content,
      sourcePath: options.file,
    });
    console.log(`${result.session.session_id} plan saved ${result.path}`);
  });

plan
  .command("check")
  .description("Check whether PLAN.md has substantive content")
  .argument("[session_id]", "session id")
  .option("--repo <path>", "repo path", process.cwd())
  .option("--required", "exit non-zero when PLAN.md is missing or empty", false)
  .option("--log-missing", "append a plan_missing log entry when PLAN.md is missing or empty", false)
  .action(async (sessionId: string | undefined, options: PlanCheckCommandOptions) => {
    const result = await checkSessionPlan({
      sessionId,
      repoPath: options.repo,
      logMissing: options.logMissing,
    });
    console.log(`${result.substantive ? "plan ok" : "plan missing"} ${result.path}`);
    if (options.required && !result.substantive) process.exitCode = 1;
  });

const hook = program
  .command("hook")
  .description("Run task-os lifecycle hook handlers");

hook
  .command("run")
  .description("Run a Claude Code or Codex lifecycle hook from stdin JSON")
  .requiredOption("--agent <agent>", "claude-code|codex")
  .requiredOption("--event <event>", "SessionStart|UserPromptSubmit|Stop|SessionEnd")
  .action(async (options: HookRunCommandOptions) => {
    const result = await runHook({
      agent: parseHookAgent(options.agent),
      event: parseHookEvent(options.event),
      inputText: await readStdin(),
    });
    if (result.stdout) process.stdout.write(result.stdout);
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

type RegisterCommandOptions = {
  repo: string;
  hooks?: string | boolean;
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

type SetupLinearCommandOptions = {
  apiKeyStdin: boolean;
  importEnv: boolean;
  from?: string;
  teamId?: string;
  teamKey?: string;
  assigneeId?: string;
  assigneeName?: string;
  assigneeEmail?: string;
  projectId?: string;
  projectName?: string;
  projectSlugId?: string;
  labels?: string;
  labelIds?: string;
  clearLabels: boolean;
  printTeams: boolean;
  printUsers: boolean;
  printLabels: boolean;
  printProjects: boolean;
};

type LogCommandOptions = {
  repo: string;
  kind: string;
  agent?: string;
  message: string;
};

type PlanPathCommandOptions = {
  repo: string;
  ensure: boolean;
};

type PlanSaveCommandOptions = {
  repo: string;
  file?: string;
  stdin: boolean;
};

type PlanCheckCommandOptions = {
  repo: string;
  required: boolean;
  logMissing: boolean;
};

type HookRunCommandOptions = {
  agent: string;
  event: string;
};

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function splitCsv(value: string): string[] {
  return value.split(",").map((item) => item.trim()).filter(Boolean);
}
