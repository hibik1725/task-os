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
  private readonly statusIdCache = new Map<TaskStatus, string>();

  constructor(private readonly config: TaskOsConfig) {
    const apiKey = process.env.TASK_OS_LINEAR_API_KEY;
    if (!apiKey) {
      throw new LinearConfigError("TASK_OS_LINEAR_API_KEY is not set");
    }
    this.apiKey = apiKey;
  }

  async createIssue(session: SessionState): Promise<LinearIssueRef> {
    if (!this.config.linear.teamId) {
      throw new LinearConfigError("linear.teamId is required to create Linear issues");
    }

    const labelIds = this.config.linear.labelIds;
    const input: Record<string, unknown> = {
      teamId: this.config.linear.teamId,
      title: session.title,
      description: renderLinearDescription(session),
      labelIds: labelIds.length > 0 ? labelIds : undefined,
      projectId: this.config.linear.projectId,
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

  private async resolveStateId(status: TaskStatus): Promise<string> {
    const configured = this.config.linear.statusIds[status];
    if (configured) return configured;
    const cached = this.statusIdCache.get(status);
    if (cached) return cached;

    if (!this.config.linear.teamId) {
      throw new LinearConfigError(
        `linear.teamId or linear.statusIds.${status} is required to resolve Linear workflow state`,
      );
    }

    const expectedName = this.config.linear.status[status].toLowerCase();
    const states = await this.listTeamStates(this.config.linear.teamId);
    const state = states.find((item) => item.name.toLowerCase() === expectedName);
    if (!state) {
      throw new LinearConfigError(
        `Could not find Linear workflow state "${this.config.linear.status[status]}" for task_status ${status}`,
      );
    }
    this.statusIdCache.set(status, state.id);
    return state.id;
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
