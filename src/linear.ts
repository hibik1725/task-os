import type { TaskOsConfig, TaskStatus } from "./schemas.js";
import type { SessionState } from "./schemas.js";
import { renderLinearDescription } from "./templates.js";

export type LinearIssueRef = {
  id: string;
  key: string;
  url?: string;
};

export type LinearViewer = {
  id: string;
  name?: string;
  email?: string;
};

export type LinearTeam = {
  id: string;
  name: string;
  key?: string;
};

export type LinearWorkflowState = {
  id: string;
  name: string;
};

export type LinearUser = {
  id: string;
  name?: string;
  displayName?: string;
  email?: string;
};

export type LinearIssueLabel = {
  id: string;
  name: string;
  team?: LinearTeam;
};

export type LinearProject = {
  id: string;
  name: string;
  slugId?: string;
  teams?: LinearTeam[];
};

export type LinearApi = {
  createIssue(session: SessionState): Promise<LinearIssueRef>;
  getIssue(identifier: string): Promise<LinearIssueRef | undefined>;
  createComment(issueId: string, body: string): Promise<{ id: string; url?: string }>;
  updateIssueStatus(issueId: string, status: TaskStatus): Promise<void>;
};

export class LinearConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LinearConfigError";
  }
}

type GraphQLResponse<T> = {
  data?: T;
  errors?: Array<{ message: string }>;
};

export class LinearClient implements LinearApi {
  private readonly apiKey: string;
  private resolvedTeamId?: string;
  private resolvedAssigneeId?: string;
  private resolvedProjectId?: string;
  private resolvedLabelIds?: string[];
  private readonly statusIdCache = new Map<TaskStatus, string>();

  constructor(private readonly config: TaskOsConfig) {
    const apiKey = process.env.TASK_OS_LINEAR_API_KEY;
    if (!apiKey) {
      throw new LinearConfigError("TASK_OS_LINEAR_API_KEY is not set");
    }
    this.apiKey = apiKey;
  }

  async createIssue(session: SessionState): Promise<LinearIssueRef> {
    const teamId = await this.resolveTeamId();
    const assigneeId = await this.resolveAssigneeId();
    const projectId = await this.resolveProjectId(teamId);
    const labelIds = await this.resolveLabelIds(teamId);
    const input: Record<string, unknown> = {
      teamId,
      title: session.title,
      description: renderLinearDescription(session),
      labelIds: labelIds.length > 0 ? labelIds : undefined,
      projectId,
      assigneeId,
    };

    const data = await this.graphql<{
      issueCreate: {
        success: boolean;
        issue?: { id: string; identifier: string; url?: string };
      };
    }>(
      `mutation IssueCreate($input: IssueCreateInput!) {
        issueCreate(input: $input) {
          success
          issue { id identifier url }
        }
      }`,
      { input: stripUndefined(input) },
    );

    const issue = data.issueCreate.issue;
    if (!data.issueCreate.success || !issue) {
      throw new Error("Linear issueCreate did not return an issue");
    }
    return { id: issue.id, key: issue.identifier, url: issue.url };
  }

  async getIssue(identifier: string): Promise<LinearIssueRef | undefined> {
    const data = await this.graphql<{
      issue: null | { id: string; identifier: string; url?: string };
    }>(
      `query Issue($id: String!) {
        issue(id: $id) { id identifier url }
      }`,
      { id: identifier },
    );
    const issue = data.issue;
    if (!issue) return undefined;
    return { id: issue.id, key: issue.identifier, url: issue.url };
  }

  async createComment(issueId: string, body: string): Promise<{ id: string; url?: string }> {
    const data = await this.graphql<{
      commentCreate: {
        success: boolean;
        comment?: { id: string; url?: string };
      };
    }>(
      `mutation CommentCreate($input: CommentCreateInput!) {
        commentCreate(input: $input) {
          success
          comment { id url }
        }
      }`,
      { input: { issueId, body } },
    );

    const comment = data.commentCreate.comment;
    if (!data.commentCreate.success || !comment) {
      throw new Error("Linear commentCreate did not return a comment");
    }
    return comment;
  }

  async updateIssueStatus(issueId: string, status: TaskStatus): Promise<void> {
    const stateId = await this.resolveStateId(status);
    const data = await this.graphql<{
      issueUpdate: { success: boolean };
    }>(
      `mutation IssueUpdate($id: String!, $input: IssueUpdateInput!) {
        issueUpdate(id: $id, input: $input) { success }
      }`,
      { id: issueId, input: { stateId } },
    );
    if (!data.issueUpdate.success) {
      throw new Error(`Linear issueUpdate failed for ${issueId}`);
    }
  }

  async getViewer(): Promise<LinearViewer> {
    const data = await this.graphql<{
      viewer: { id: string; name?: string; email?: string };
    }>(
      `query Viewer {
        viewer { id name email }
      }`,
      {},
    );
    return data.viewer;
  }

  async listTeams(): Promise<LinearTeam[]> {
    const data = await this.graphql<{
      teams: { nodes: Array<{ id: string; name: string; key?: string }> };
    }>(
      `query Teams {
        teams(first: 100) {
          nodes { id name key }
        }
      }`,
      {},
    );
    return data.teams.nodes;
  }

  async getTeam(teamId: string): Promise<LinearTeam | undefined> {
    const data = await this.graphql<{
      team: null | { id: string; name: string; key?: string };
    }>(
      `query Team($id: String!) {
        team(id: $id) { id name key }
      }`,
      { id: teamId },
    );
    return data.team ?? undefined;
  }

  async listTeamStates(teamId: string): Promise<LinearWorkflowState[]> {
    const data = await this.graphql<{
      team: null | {
        states: { nodes: Array<{ id: string; name: string }> };
      };
    }>(
      `query TeamStates($id: String!) {
        team(id: $id) {
          states(first: 100) { nodes { id name } }
        }
      }`,
      { id: teamId },
    );
    return data.team?.states.nodes ?? [];
  }

  async listUsers(): Promise<LinearUser[]> {
    const data = await this.graphql<{
      users: { nodes: Array<{ id: string; name?: string; displayName?: string; email?: string }> };
    }>(
      `query LinearUsers {
        users(first: 250) {
          nodes { id name displayName email }
        }
      }`,
      {},
    );
    return data.users.nodes;
  }

  async listIssueLabels(): Promise<LinearIssueLabel[]> {
    const data = await this.graphql<{
      issueLabels: {
        nodes: Array<{
          id: string;
          name: string;
          team?: null | { id: string; name: string; key?: string };
        }>;
      };
    }>(
      `query LinearIssueLabels {
        issueLabels(first: 250) {
          nodes { id name team { id name key } }
        }
      }`,
      {},
    );
    return data.issueLabels.nodes.map((label) => ({
      id: label.id,
      name: label.name,
      team: label.team ?? undefined,
    }));
  }

  async listProjects(): Promise<LinearProject[]> {
    const data = await this.graphql<{
      projects: {
        nodes: Array<{
          id: string;
          name: string;
          slugId?: string;
        }>;
      };
    }>(
      `query LinearProjects {
        projects(first: 250) {
          nodes { id name slugId }
        }
      }`,
      {},
    );
    return data.projects.nodes.map((project) => ({
      id: project.id,
      name: project.name,
      slugId: project.slugId,
    }));
  }

  private async resolveStateId(status: TaskStatus): Promise<string> {
    const configured = this.config.linear.statusIds[status];
    if (configured) return configured;
    const cached = this.statusIdCache.get(status);
    if (cached) return cached;

    const teamId = await this.resolveTeamId();
    const expectedName = this.config.linear.status[status].toLowerCase();
    const states = await this.listTeamStates(teamId);
    const state = states.find((item) => item.name.toLowerCase() === expectedName);
    if (!state) {
      throw new LinearConfigError(
        `Could not find Linear workflow state "${this.config.linear.status[status]}" for task_status ${status}`,
      );
    }
    this.statusIdCache.set(status, state.id);
    return state.id;
  }

  private async resolveTeamId(): Promise<string> {
    if (this.config.linear.teamId) return this.config.linear.teamId;
    if (this.resolvedTeamId) return this.resolvedTeamId;
    const teamKey = this.config.linear.teamKey;
    if (!teamKey) {
      throw new LinearConfigError("linear.teamId or linear.teamKey is required to create Linear issues");
    }

    const teams = await this.listTeams();
    const team = teams.find((item) => item.key?.toLowerCase() === teamKey.toLowerCase());
    if (!team) {
      throw new LinearConfigError(`Linear team key not found: ${teamKey}`);
    }
    this.resolvedTeamId = team.id;
    return team.id;
  }

  private async resolveAssigneeId(): Promise<string | undefined> {
    if (this.config.linear.assigneeId) return this.config.linear.assigneeId;
    if (this.resolvedAssigneeId) return this.resolvedAssigneeId;

    const expectedEmail = this.config.linear.assigneeEmail?.trim().toLowerCase();
    const expectedName = this.config.linear.assigneeName?.trim();
    if (!expectedEmail && !expectedName) return undefined;

    const users = await this.listUsers();
    const user = users.find((item) => userMatches(item, { email: expectedEmail, name: expectedName }));
    if (!user) {
      const expected = expectedEmail ?? expectedName;
      throw new LinearConfigError(
        `Could not find Linear assignee "${expected}". Set linear.assigneeId or run task-os setup linear --print-users.`,
      );
    }
    this.resolvedAssigneeId = user.id;
    return user.id;
  }

  private async resolveProjectId(teamId: string): Promise<string | undefined> {
    if (this.config.linear.projectId) return this.config.linear.projectId;
    if (this.resolvedProjectId) return this.resolvedProjectId;

    const expectedName = this.config.linear.projectName?.trim();
    const expectedSlugId = this.config.linear.projectSlugId?.trim();
    if (!expectedName && !expectedSlugId) return undefined;

    const projects = await this.listProjects();
    const project = projects.find((item) =>
      projectMatches(item, {
        name: expectedName,
        slugId: expectedSlugId,
        teamId,
      }),
    );
    if (!project) {
      const expected = expectedSlugId ?? expectedName;
      throw new LinearConfigError(
        `Could not find Linear project "${expected}" for the configured team. Set linear.projectId or run task-os setup linear --print-projects.`,
      );
    }
    this.resolvedProjectId = project.id;
    return project.id;
  }

  private async resolveLabelIds(teamId: string): Promise<string[]> {
    if (this.resolvedLabelIds) return this.resolvedLabelIds;

    const configuredIds = this.config.linear.labelIds;
    const configuredNames = this.config.linear.labelNames;
    if (configuredNames.length === 0) {
      this.resolvedLabelIds = uniqueStrings(configuredIds);
      return this.resolvedLabelIds;
    }

    const labels = await this.listIssueLabels();
    const resolvedNames = configuredNames.map((name) => {
      const label = labels.find((item) => labelMatches(item, name, teamId));
      if (!label) {
        throw new LinearConfigError(
          `Could not find Linear label "${name}" for the configured team. Set linear.labelIds or run task-os setup linear --print-labels.`,
        );
      }
      return label.id;
    });
    this.resolvedLabelIds = uniqueStrings([...configuredIds, ...resolvedNames]);
    return this.resolvedLabelIds;
  }

  private async graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const response = await fetch(this.config.linear.apiUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: this.apiKey,
      },
      body: JSON.stringify({ query, variables }),
    });

    const text = await response.text();
    if (!response.ok) {
      const retryAfter = response.headers.get("retry-after");
      throw new Error(
        `Linear API ${response.status}${retryAfter ? ` retry-after=${retryAfter}` : ""}: ${text}`,
      );
    }

    const parsed = JSON.parse(text) as GraphQLResponse<T>;
    if (parsed.errors && parsed.errors.length > 0) {
      throw new Error(parsed.errors.map((error) => error.message).join("; "));
    }
    if (!parsed.data) {
      throw new Error("Linear API returned no data");
    }
    return parsed.data;
  }
}

function stripUndefined(input: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values.filter((value) => value.trim().length > 0))];
}

function userMatches(user: LinearUser, expected: { email?: string; name?: string }): boolean {
  if (expected.email && user.email?.toLowerCase() === expected.email) return true;
  if (!expected.name) return false;
  const expectedName = normalizeComparable(expected.name);
  return [user.name, user.displayName, user.email?.split("@")[0]]
    .filter((value): value is string => Boolean(value))
    .some((value) => normalizeComparable(value) === expectedName);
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

function labelMatches(label: LinearIssueLabel, expectedName: string, teamId: string): boolean {
  const belongsToTeam = !label.team || label.team.id === teamId;
  return belongsToTeam && normalizeComparable(label.name) === normalizeComparable(expectedName);
}

function normalizeComparable(value: string | undefined): string {
  return (value ?? "").trim().toLowerCase().replaceAll(/[\s._-]+/g, "");
}
