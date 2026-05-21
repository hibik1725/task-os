import path from "node:path";
import YAML from "yaml";
import { readJson, pathExists, readText } from "./fs-json.js";
import { checkDefaultEnvFile, currentEnvSource } from "./env.js";
import {
  LinearClient,
  type LinearIssueLabel,
  type LinearProject,
  type LinearTeam,
  type LinearUser,
  type LinearViewer,
  type LinearWorkflowState,
} from "./linear.js";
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
  listUsers?(): Promise<LinearUser[]>;
  listIssueLabels?(): Promise<LinearIssueLabel[]>;
  listProjects?(): Promise<LinearProject[]>;
};

const taskStatuses: TaskStatus[] = ["active", "blocked", "needs_review", "done"];

export async function runDoctor(options: { linear?: DoctorLinearApi } = {}): Promise<DoctorResult> {
  const checks: DoctorCheck[] = [];
  const paths = globalPaths();
  let config: TaskOsConfig | undefined;
  const envSource = currentEnvSource();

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
  checks.push({
    name: "env.source",
    status: envSource.source === "none" ? "WARN" : "OK",
    message: envSource.path ? `${envSource.source}: ${envSource.path}` : envSource.source,
  });
  const defaultEnvFile = await checkDefaultEnvFile();
  if (defaultEnvFile.exists && !defaultEnvFile.secure) {
    checks.push({
      name: "env.permissions",
      status: "WARN",
      message: `${defaultEnvFile.path} has mode ${defaultEnvFile.mode}`,
      action: `chmod 600 ${defaultEnvFile.path}`,
    });
  }

  if (apiKey) {
    checks.push({ name: "linear.apiKey", status: "OK", message: "TASK_OS_LINEAR_API_KEY is set" });
  } else {
    checks.push({
      name: "linear.apiKey",
      status: "FAIL",
      message: "TASK_OS_LINEAR_API_KEY is missing",
      action: "printf '%s' 'lin_api_...' | task setup linear --api-key-stdin",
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

  let teamId = config.linear.teamId;
  if (!teamId && config.linear.teamKey) {
    const matched = teams.find((team) => team.key?.toLowerCase() === config.linear.teamKey?.toLowerCase());
    if (!matched) {
      checks.push({
        name: "linear.teamKey",
        status: "FAIL",
        message: `team key not found: ${config.linear.teamKey}`,
        details: teams.map((team) => ({ id: team.id, key: team.key, name: team.name })),
        action: "Run task setup linear --print-teams and confirm the target team key.",
      });
      return;
    }
    teamId = matched.id;
    checks.push({
      name: "linear.teamKey",
      status: "OK",
      message: `${config.linear.teamKey} -> ${matched.name} (${matched.id})`,
    });
  }

  if (!teamId) {
    checks.push({
      name: "linear.teamId",
      status: "FAIL",
      message: "linear.teamId or linear.teamKey is missing",
      details: teams.map((team) => ({ id: team.id, key: team.key, name: team.name })),
      action: "Run task setup linear --team-key EIN or copy a target team id into linear.teamId.",
    });
    return;
  }

  if (config.linear.teamId) {
    try {
      const team = await linear.getTeam(teamId);
      if (!team) {
        checks.push({
          name: "linear.teamId",
          status: "FAIL",
          message: `team not found: ${teamId}`,
          details: teams.map((item) => ({ id: item.id, key: item.key, name: item.name })),
        });
        return;
      }
      checks.push({ name: "linear.teamId", status: "OK", message: `${team.name} (${team.id})` });
    } catch (error) {
      checks.push({ name: "linear.teamId", status: "FAIL", message: errorMessage(error) });
      return;
    }
  }

  let states: LinearWorkflowState[] = [];
  try {
    states = await linear.listTeamStates(teamId);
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

  await addLinearOwnershipChecks(checks, config, linear, teamId);
}

async function addLinearOwnershipChecks(
  checks: DoctorCheck[],
  config: TaskOsConfig,
  linear: DoctorLinearApi,
  teamId: string,
): Promise<void> {
  if (!linear.listUsers) {
    checks.push({
      name: "linear.assignee",
      status: "WARN",
      message: "assignee check skipped by injected Linear client",
    });
  } else {
    let users: LinearUser[];
    try {
      users = await linear.listUsers();
    } catch (error) {
      checks.push({ name: "linear.assignee", status: "FAIL", message: errorMessage(error) });
      return;
    }
    const configuredAssignee = config.linear.assigneeId ?? config.linear.assigneeEmail ?? config.linear.assigneeName;
    if (!configuredAssignee) {
      checks.push({
        name: "linear.assignee",
        status: "WARN",
        message: "no default assignee configured",
        action: "Run task-os setup linear --assignee-name hibiki.tatsuno or --assignee-id <uuid>.",
      });
    } else {
      const user = config.linear.assigneeId
        ? users.find((item) => item.id === config.linear.assigneeId)
        : users.find((item) =>
            userMatches(item, {
              email: config.linear.assigneeEmail,
              name: config.linear.assigneeName,
            }),
          );
      checks.push({
        name: "linear.assignee",
        status: user ? "OK" : "FAIL",
        message: user
          ? `${configuredAssignee} -> ${user.name ?? user.displayName ?? user.email ?? user.id} (${user.id})`
          : `assignee not found: ${configuredAssignee}`,
        details: user
          ? undefined
          : users.map((item) => ({
              id: item.id,
              name: item.name,
              displayName: item.displayName,
              email: item.email,
            })),
        action: user ? undefined : "Run task-os setup linear --print-users and set linear.assigneeId or linear.assigneeEmail.",
      });
    }
  }

  if (!linear.listIssueLabels) {
    checks.push({
      name: "linear.labels",
      status: "WARN",
      message: "label check skipped by injected Linear client",
    });
  } else {
    let labels: LinearIssueLabel[];
    try {
      labels = await linear.listIssueLabels();
    } catch (error) {
      checks.push({ name: "linear.labels", status: "FAIL", message: errorMessage(error) });
      return;
    }
    const configured = [...config.linear.labelIds, ...config.linear.labelNames];
    if (configured.length === 0) {
      checks.push({
        name: "linear.labels",
        status: "WARN",
        message: "no Linear labels configured for new issues",
        details: labels.map((label) => ({ id: label.id, name: label.name, team: label.team?.key })),
        action: "Run task-os setup linear --labels development or set linear.labelIds.",
      });
    } else {
      const missingIds = config.linear.labelIds.filter((id) => !labels.some((label) => label.id === id));
      const missingNames = config.linear.labelNames.filter((name) => !labels.some((label) => labelMatches(label, name, teamId)));
      const missing = [...missingIds, ...missingNames];
      checks.push({
        name: "linear.labels",
        status: missing.length === 0 ? "OK" : "FAIL",
        message:
          missing.length === 0
            ? `${configured.length} configured label(s) resolved`
            : `label(s) not found: ${missing.join(", ")}`,
        details: labels.map((label) => ({ id: label.id, name: label.name, team: label.team?.key })),
        action: missing.length === 0 ? undefined : "Run task-os setup linear --print-labels and update label names or ids.",
      });
    }
  }

  if (!linear.listProjects) {
    checks.push({
      name: "linear.project",
      status: "WARN",
      message: "project check skipped by injected Linear client",
    });
    return;
  }

  const configuredProject = config.linear.projectId ?? config.linear.projectSlugId ?? config.linear.projectName;
  let projects: LinearProject[];
  try {
    projects = await linear.listProjects();
  } catch (error) {
    checks.push({ name: "linear.project", status: "FAIL", message: errorMessage(error) });
    return;
  }
  if (!configuredProject) {
    checks.push({
      name: "linear.project",
      status: "WARN",
      message: "no Linear project configured for new issues",
      details: projects.map((project) => ({
        id: project.id,
        name: project.name,
        slugId: project.slugId,
        teams: project.teams?.map((team) => team.key),
      })),
      action: "Run task-os setup linear --project-name <name> or set linear.projectId.",
    });
    return;
  }

  const project = config.linear.projectId
    ? projects.find((item) => item.id === config.linear.projectId)
    : projects.find((item) =>
        projectMatches(item, {
          name: config.linear.projectName,
          slugId: config.linear.projectSlugId,
          teamId,
        }),
      );
  checks.push({
    name: "linear.project",
    status: project ? "OK" : "FAIL",
    message: project
      ? `${configuredProject} -> ${project.name} (${project.id})`
      : `project not found: ${configuredProject}`,
    details: project
      ? undefined
      : projects.map((item) => ({
          id: item.id,
          name: item.name,
          slugId: item.slugId,
          teams: item.teams?.map((team) => team.key),
        })),
    action: project ? undefined : "Run task-os setup linear --print-projects and update project name or id.",
  });
}

function formatDetails(details: unknown): string {
  if (typeof details === "string") return details;
  return JSON.stringify(details);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function userMatches(user: LinearUser, expected: { email?: string; name?: string }): boolean {
  const expectedEmail = expected.email?.trim().toLowerCase();
  if (expectedEmail && user.email?.toLowerCase() === expectedEmail) return true;
  if (!expected.name) return false;
  const expectedName = normalizeComparable(expected.name);
  return [user.name, user.displayName, user.email?.split("@")[0]]
    .filter((value): value is string => Boolean(value))
    .some((value) => normalizeComparable(value) === expectedName);
}

function labelMatches(label: LinearIssueLabel, expectedName: string, teamId: string): boolean {
  const belongsToTeam = !label.team || label.team.id === teamId;
  return belongsToTeam && normalizeComparable(label.name) === normalizeComparable(expectedName);
}

function projectMatches(
  project: LinearProject,
  expected: { name?: string; slugId?: string; teamId: string },
): boolean {
  const belongsToTeam = !project.teams || project.teams.length === 0 || project.teams.some((team) => team.id === expected.teamId);
  if (!belongsToTeam) return false;
  if (expected.slugId && normalizeComparable(project.slugId) === normalizeComparable(expected.slugId)) return true;
  return Boolean(expected.name && normalizeComparable(project.name) === normalizeComparable(expected.name));
}

function normalizeComparable(value: string | undefined): string {
  return (value ?? "").trim().toLowerCase().replaceAll(/[\s._-]+/g, "");
}
