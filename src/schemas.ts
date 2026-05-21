import { z } from "zod";

export const taskStatusSchema = z.enum(["active", "blocked", "needs_review", "done"]);
export type TaskStatus = z.infer<typeof taskStatusSchema>;

export const sessionStatusSchema = z.enum(["active", "ended"]);
export type SessionStatus = z.infer<typeof sessionStatusSchema>;

export const sessionTypeSchema = z.enum(["research", "coding", "planning", "ops"]);
export type SessionType = z.infer<typeof sessionTypeSchema>;

export const configSchema = z.object({
  version: z.literal(1),
  linear: z.object({
    apiUrl: z.string().url(),
    teamId: z.string().optional(),
    teamKey: z.string().optional(),
    assigneeId: z.string().optional(),
    assigneeName: z.string().default("hibiki.tatsuno"),
    assigneeEmail: z.string().email().optional(),
    projectId: z.string().optional(),
    projectName: z.string().optional(),
    projectSlugId: z.string().optional(),
    labels: z.array(z.string()).default([]),
    labelNames: z.array(z.string()).default([]),
    labelIds: z.array(z.string()).default([]),
    status: z.object({
      active: z.string().default("In Progress"),
      blocked: z.string().default("Blocked"),
      needs_review: z.string().default("In Review"),
      done: z.string().default("Done"),
    }),
    statusIds: z
      .object({
        active: z.string().optional(),
        blocked: z.string().optional(),
        needs_review: z.string().optional(),
        done: z.string().optional(),
      })
      .default({}),
  }),
  sync: z.object({
    intervalMs: z.number().int().positive().default(30_000),
    debounceMs: z.number().int().positive().default(1_500),
  }),
  daemon: z.object({
    logLevel: z.enum(["debug", "info", "warn", "error"]).default("info"),
  }),
});
export type TaskOsConfig = z.infer<typeof configSchema>;

export const reposSchema = z.object({
  repos: z.array(z.string()),
});
export type ReposFile = z.infer<typeof reposSchema>;

export const sessionIndexEntrySchema = z.object({
  session_id: z.string(),
  repo_path: z.string(),
  session_dir: z.string(),
  title: z.string(),
  type: sessionTypeSchema,
  task_status: taskStatusSchema,
  session_status: sessionStatusSchema,
  linear_issue_id: z.string().optional(),
  linear_issue_key: z.string().optional(),
  parent_session_id: z.string().optional(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const sessionIndexSchema = z.object({
  sessions: z.array(sessionIndexEntrySchema),
});
export type SessionIndexEntry = z.infer<typeof sessionIndexEntrySchema>;
export type SessionIndexFile = z.infer<typeof sessionIndexSchema>;

export const sessionStateSchema = z.object({
  session_id: z.string(),
  repo_path: z.string(),
  title: z.string(),
  type: sessionTypeSchema,
  task_status: taskStatusSchema,
  session_status: sessionStatusSchema,
  created_at: z.string(),
  updated_at: z.string(),
  ended_at: z.string().optional(),
  linear_issue_id: z.string().optional(),
  linear_issue_key: z.string().optional(),
  linear_issue_url: z.string().optional(),
  parent_session_id: z.string().optional(),
  agent: z.string().optional(),
  branch: z.string().optional(),
  last_summary: z.string().optional(),
  handoff_to: z.string().optional(),
  handoff_note: z.string().optional(),
  handoff_at: z.string().optional(),
  finish_requested: z.boolean(),
});
export type SessionState = z.infer<typeof sessionStateSchema>;

export const currentSessionSchema = z.object({
  session_id: z.string(),
  session_dir: z.string(),
  updated_at: z.string(),
});
export type CurrentSessionFile = z.infer<typeof currentSessionSchema>;

export const eventSchema = z.object({
  event_id: z.string(),
  session_id: z.string(),
  type: z.enum([
    "session_started",
    "fork_started",
    "session_ended",
    "task_status_changed",
    "task_finished",
    "linear_issue_linked",
    "artifact_added",
    "commit_detected",
    "handoff_created",
    "note",
  ]),
  created_at: z.string(),
  payload: z.record(z.unknown()),
  linear_synced_at: z.string().optional(),
});
export type SessionEvent = z.infer<typeof eventSchema>;

export const syncStateSchema = z.object({
  linear_issue_id: z.string().optional(),
  linear_issue_key: z.string().optional(),
  synced_event_ids: z.array(z.string()),
  queued_event_ids: z.array(z.string()),
  last_linear_task_status: taskStatusSchema.optional(),
  last_status_synced_at: z.string().optional(),
  updated_at: z.string().optional(),
});
export type SyncState = z.infer<typeof syncStateSchema>;

export const outboxItemSchema = z.object({
  id: z.string(),
  action: z.enum(["create_issue", "create_comment", "update_status"]),
  created_at: z.string(),
  updated_at: z.string(),
  attempts: z.number().int().nonnegative(),
  payload: z.record(z.unknown()),
  last_error: z.string().optional(),
});
export type OutboxItem = z.infer<typeof outboxItemSchema>;

export function defaultConfig(): TaskOsConfig {
  return {
    version: 1,
    linear: {
      apiUrl: "https://api.linear.app/graphql",
      assigneeName: "hibiki.tatsuno",
      labels: [],
      labelNames: [],
      labelIds: [],
      status: {
        active: "In Progress",
        blocked: "Blocked",
        needs_review: "In Review",
        done: "Done",
      },
      statusIds: {},
    },
    sync: {
      intervalMs: 30_000,
      debounceMs: 1_500,
    },
    daemon: {
      logLevel: "info",
    },
  };
}
