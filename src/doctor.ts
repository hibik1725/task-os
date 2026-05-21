import path from "node:path";
import YAML from "yaml";
import { readJson, pathExists, readText } from "./fs-json.js";
import { LinearClient, type LinearTeam, type LinearViewer, type LinearWorkflowState } from "./linear.js";
import { readOutbox } from "./outbox.js";
import { globalPaths } from "./paths.js";
import { configSchema, reposSchema, sessionIndexSchema, type TaskOsConfig, type TaskStatus } from "./schemas.js";

export type DoctorStatus = "OK" | "WARN" | "FAIL";

export type DoctorCheck = {
  name: string;
  status: DoctorStatus;
  message: string;
  details?: unknown;
  action?: string;
};

export type DoctorResult = {
  ok: boolean;
  checks: DoctorCheck[];
};

export type DoctorLinearApi = {
  getViewer(): Promise<LinearViewer>;
  listTeams(): Promise<LinearTeam[]>;
  getTeam(teamId: string): Promise<LinearTeam | undefined>;
  listTeamStates(teamId: string): Promise<LinearWorkflowState[]>;
};

const taskStatuses: TaskStatus[] = ["active", "blocked", "needs_review", "done"];

export async function runDoctor(options: { linear?: DoctorLinearApi } = {}): Promise<DoctorResult> {
  const checks: DoctorCheck[] = [];
  const paths = globalPaths();
  let config: TaskOsConfig | undefined;

  if (await pathExists(paths.config)) {
    checks.push({ name: "config.exists", status: "OK", message: paths.config });
    try {
      const text = (await readText(paths.config)) ?? "";
      config = configSchema.parse(YAML.parse(text));
      checks.push({ name: "config.schema", status: "OK", message: "config.yaml is valid" });
    } catch (error) {
      checks.push({
        name: "config.schema",
        status: "FAIL",
        message: errorMessage(error),
        action: "Fix ~/.task-os/config.yaml or run task-os init in a clean TASK_OS_HOME.",
      });
    }
  } else {
    checks.push({
      name: "config.exists",
      status: "FAIL",
      message: `${paths.config} not found`,
      action: "Run task init.",
    });
  }

  const apiKey = process.env.TASK_OS_LINEAR_API_KEY;
  if (apiKey) {
    checks.push({ name: "linear.apiKey", status: "OK", message: "TASK_OS_LINEAR_API_KEY is set" });
  } else {
    checks.push({
      name: "linear.apiKey",
      status: "FAIL",
      message: "TASK_OS_LINEAR_API_KEY is missing",
      action: 'export TASK_OS_LINEAR_API_KEY="lin_api_..."',
    });
  }

  await addLocalStateChecks(checks);

  if (config && apiKey) {
    await addLinearChecks(checks, config, options.linear);
  }

  return {
    ok: !checks.some((check) => check.status === "FAIL"),
    checks,
  };
}

export function formatDoctorText(result: DoctorResult): string {
  const lines: string[] = [];
  for (const check of result.checks) {
    lines.push(`${check.status.padEnd(4)} ${check.name}: ${check.message}`);
    if (check.action) lines.push(`     action: ${check.action}`);
    if (check.details !== undefined) {
      lines.push(`     details: ${formatDetails(check.details)}`);
    }
  }
  lines.push("");
  lines.push(result.ok ? "task-os doctor: OK" : "task-os doctor: issues found");
  return lines.join("\n");
}

async function addLocalStateChecks(checks: DoctorCheck[]): Promise<void> {
  try {
    const repos = await readJson(globalPaths().repos, reposSchema, { repos: [] });
    if (repos.repos.length === 0) {
      checks.push({
        name: "repos",
        status: "WARN",
        message: "no repos registered",
        action: "Run task-os register inside a repo.",
      });
    } else {
      const missing = [];
      for (const repo of repos.repos) {
        if (!(await pathExists(repo))) missing.push(repo);
      }
      checks.push({
        name: "repos",
        status: missing.length > 0 ? "WARN" : "OK",
        message: `${repos.repos.length} registered repo(s)`,
        details: missing.length > 0 ? { missing } : undefined,
      });
    }
  } catch (error) {
    checks.push({ name: "repos", status: "FAIL", message: errorMessage(error) });
  }

  try {
    const index = await readJson(globalPaths().sessionIndex, sessionIndexSchema, { sessions: [] });
    checks.push({
      name: "sessions",
      status: index.sessions.length === 0 ? "WARN" : "OK",
      message: `${index.sessions.length} indexed session(s)`,
      action: index.sessions.length === 0 ? 'Run task-os start "..." after registering a repo.' : undefined,
    });
  } catch (error) {
    checks.push({ name: "sessions", status: "FAIL", message: errorMessage(error) });
  }

  try {
    const outbox = await readOutbox();
    checks.push({
      name: "outbox",
      status: outbox.length === 0 ? "OK" : "WARN",
      message: `${outbox.length} pending item(s)`,
      action: outbox.length > 0 ? "Run task sync after fixing Linear configuration." : undefined,
    });
  } catch (error) {
    checks.push({ name: "outbox", status: "FAIL", message: errorMessage(error) });
  }

  const cliPath = path.resolve(process.argv[1] ?? "");
  checks.push({
    name: "cli",
    status: (await pathExists(cliPath)) ? "OK" : "WARN",
    message: cliPath || "unknown CLI entrypoint",
  });
}

async function addLinearChecks(
  checks: DoctorCheck[],
  config: TaskOsConfig,
  injectedLinear?: DoctorLinearApi,
): Promise<void> {
  const linear = injectedLinear ?? new LinearClient(config);
  try {
    const viewer = await linear.getViewer();
    checks.push({
      name: "linear.viewer",
      status: "OK",
      message: viewer.email ? `${viewer.name ?? viewer.id} <${viewer.email}>` : viewer.name ?? viewer.id,
    });
  } catch (error) {
    checks.push({
      name: "linear.viewer",
      status: "FAIL",
      message: errorMessage(error),
      action: "Check TASK_OS_LINEAR_API_KEY and network access.",
    });
    return;
  }

  let teams: LinearTeam[] = [];
  try {
    teams = await linear.listTeams();
    checks.push({
      name: "linear.teams",
      status: teams.length === 0 ? "WARN" : "OK",
      message: `${teams.length} team(s) visible`,
      details: teams.map((team) => ({ id: team.id, key: team.key, name: team.name })),
    });
  } catch (error) {
    checks.push({ name: "linear.teams", status: "FAIL", message: errorMessage(error) });
  }

  if (!config.linear.teamId) {
    checks.push({
      name: "linear.teamId",
      status: "FAIL",
      message: "linear.teamId is missing",
      details: teams.map((team) => ({ id: team.id, key: team.key, name: team.name })),
      action: "Copy the target team id into ~/.task-os/config.yaml as linear.teamId.",
    });
    return;
  }

  try {
    const team = await linear.getTeam(config.linear.teamId);
    if (!team) {
      checks.push({
        name: "linear.teamId",
        status: "FAIL",
        message: `team not found: ${config.linear.teamId}`,
        details: teams.map((item) => ({ id: item.id, key: item.key, name: item.name })),
      });
      return;
    }
    checks.push({ name: "linear.teamId", status: "OK", message: `${team.name} (${team.id})` });
  } catch (error) {
    checks.push({ name: "linear.teamId", status: "FAIL", message: errorMessage(error) });
    return;
  }

  let states: LinearWorkflowState[] = [];
  try {
    states = await linear.listTeamStates(config.linear.teamId);
    checks.push({
      name: "linear.states",
      status: states.length === 0 ? "FAIL" : "OK",
      message: `${states.length} workflow state(s) visible`,
      details: states.map((state) => ({ id: state.id, name: state.name })),
    });
  } catch (error) {
    checks.push({ name: "linear.states", status: "FAIL", message: errorMessage(error) });
    return;
  }

  for (const status of taskStatuses) {
    const configuredId = config.linear.statusIds[status];
    if (configuredId) {
      const state = states.find((item) => item.id === configuredId);
      checks.push({
        name: `linear.status.${status}`,
        status: state ? "OK" : "FAIL",
        message: state
          ? `${status} -> ${state.name} (${state.id})`
          : `${status} statusId not found: ${configuredId}`,
      });
      continue;
    }

    const expectedName = config.linear.status[status].toLowerCase();
    const state = states.find((item) => item.name.toLowerCase() === expectedName);
    checks.push({
      name: `linear.status.${status}`,
      status: state ? "OK" : "FAIL",
      message: state
        ? `${status} -> ${state.name} (${state.id})`
        : `${status} status name not found: ${config.linear.status[status]}`,
      action: state ? undefined : "Set linear.statusIds for this status or update the status name mapping.",
    });
  }
}

function formatDetails(details: unknown): string {
  if (typeof details === "string") return details;
  return JSON.stringify(details);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
