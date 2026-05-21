import YAML from "yaml";
import { initGlobal } from "./config.js";
import { readText, writeTextAtomic } from "./fs-json.js";
import { LinearClient } from "./linear.js";
import { globalPaths } from "./paths.js";
import { configSchema, defaultConfig, type TaskOsConfig } from "./schemas.js";

export async function updateLinearTeamId(teamId: string): Promise<TaskOsConfig> {
  const trimmed = teamId.trim();
  if (!trimmed) throw new Error("linear.teamId cannot be empty");
  await initGlobal();
  const paths = globalPaths();
  const config = await readConfig(paths.config);
  config.linear.teamId = trimmed;
  await writeTextAtomic(paths.config, YAML.stringify(config));
  return config;
}

export async function updateLinearTeamKey(teamKeyOrUrl: string): Promise<TaskOsConfig> {
  const teamKey = parseLinearTeamKey(teamKeyOrUrl);
  if (!teamKey) throw new Error("linear.teamKey cannot be empty");
  await initGlobal();
  const paths = globalPaths();
  const config = await readConfig(paths.config);
  config.linear.teamKey = teamKey;
  delete config.linear.teamId;
  await writeTextAtomic(paths.config, YAML.stringify(config));
  return config;
}

export async function updateLinearAssignee(options: {
  id?: string;
  name?: string;
  email?: string;
}): Promise<TaskOsConfig> {
  await initGlobal();
  const paths = globalPaths();
  const config = await readConfig(paths.config);
  if (options.id !== undefined) config.linear.assigneeId = requireNonEmpty(options.id, "linear.assigneeId");
  if (options.name !== undefined) config.linear.assigneeName = requireNonEmpty(options.name, "linear.assigneeName");
  if (options.email !== undefined) config.linear.assigneeEmail = requireNonEmpty(options.email, "linear.assigneeEmail");
  await writeTextAtomic(paths.config, YAML.stringify(config));
  return config;
}

export async function updateLinearProject(options: {
  id?: string;
  name?: string;
  slugId?: string;
}): Promise<TaskOsConfig> {
  await initGlobal();
  const paths = globalPaths();
  const config = await readConfig(paths.config);
  if (options.id !== undefined) config.linear.projectId = requireNonEmpty(options.id, "linear.projectId");
  if (options.name !== undefined) config.linear.projectName = requireNonEmpty(options.name, "linear.projectName");
  if (options.slugId !== undefined) config.linear.projectSlugId = requireNonEmpty(options.slugId, "linear.projectSlugId");
  await writeTextAtomic(paths.config, YAML.stringify(config));
  return config;
}

export async function updateLinearLabels(options: {
  ids?: string[];
  names?: string[];
  clear?: boolean;
}): Promise<TaskOsConfig> {
  await initGlobal();
  const paths = globalPaths();
  const config = await readConfig(paths.config);
  if (options.clear) {
    config.linear.labelIds = [];
    config.linear.labelNames = [];
    config.linear.labels = [];
  }
  if (options.ids) config.linear.labelIds = cleanList(options.ids);
  if (options.names) config.linear.labelNames = cleanList(options.names);
  await writeTextAtomic(paths.config, YAML.stringify(config));
  return config;
}

export async function printLinearTeams(): Promise<string> {
  await initGlobal();
  const config = await readConfig(globalPaths().config);
  const linear = new LinearClient(config);
  const teams = await linear.listTeams();
  if (teams.length === 0) return "No Linear teams visible.";
  return teams.map((team) => `${team.id}\t${team.key ?? "-"}\t${team.name}`).join("\n");
}

export async function printLinearUsers(): Promise<string> {
  await initGlobal();
  const config = await readConfig(globalPaths().config);
  const linear = new LinearClient(config);
  const users = await linear.listUsers();
  if (users.length === 0) return "No Linear users visible.";
  return users.map((user) => `${user.id}\t${user.name ?? "-"}\t${user.displayName ?? "-"}\t${user.email ?? "-"}`).join("\n");
}

export async function printLinearLabels(): Promise<string> {
  await initGlobal();
  const config = await readConfig(globalPaths().config);
  const linear = new LinearClient(config);
  const labels = await linear.listIssueLabels();
  if (labels.length === 0) return "No Linear labels visible.";
  return labels.map((label) => `${label.id}\t${label.name}\t${label.team?.key ?? "-"}`).join("\n");
}

export async function printLinearProjects(): Promise<string> {
  await initGlobal();
  const config = await readConfig(globalPaths().config);
  const linear = new LinearClient(config);
  const projects = await linear.listProjects();
  if (projects.length === 0) return "No Linear projects visible.";
  return projects
    .map((project) => `${project.id}\t${project.name}\t${project.slugId ?? "-"}\t${project.teams?.map((team) => team.key).join(",") ?? "-"}`)
    .join("\n");
}

async function readConfig(configPath: string): Promise<TaskOsConfig> {
  const text = await readText(configPath);
  if (!text) return defaultConfig();
  return configSchema.parse(YAML.parse(text));
}

function parseLinearTeamKey(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return "";
  try {
    const url = new URL(trimmed);
    const parts = url.pathname.split("/").filter(Boolean);
    const teamIndex = parts.indexOf("team");
    if (teamIndex >= 0 && parts[teamIndex + 1]) return decodeURIComponent(parts[teamIndex + 1]);
  } catch {
    // Not a URL; treat it as a direct Linear team key.
  }
  return trimmed;
}

function requireNonEmpty(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${fieldName} cannot be empty`);
  return trimmed;
}

function cleanList(values: string[]): string[] {
  return [...new Set(values.flatMap((value) => value.split(",")).map((value) => value.trim()).filter(Boolean))];
}
