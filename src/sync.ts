import path from "node:path";
import { loadConfig, readRepos } from "./config.js";
import { pathExists, readJson, writeJsonAtomic } from "./fs-json.js";
import type { LinearApi, LinearIssueRef } from "./linear.js";
import { LinearClient } from "./linear.js";
import { enqueueOutbox, readOutbox, writeOutbox } from "./outbox.js";
import { sessionPaths } from "./paths.js";
import {
  sessionStateSchema,
  syncStateSchema,
  type OutboxItem,
  type SessionEvent,
  type SessionState,
  type SyncState,
  type TaskStatus,
} from "./schemas.js";
import {
  listRepoSessions,
  readSessionEvents,
  saveSessionState,
} from "./session.js";
import { renderLinearComment } from "./templates.js";
import { nowIso } from "./time.js";

export type SyncResult = {
  sessionsScanned: number;
  issuesCreated: number;
  commentsPosted: number;
  statusesUpdated: number;
  outboxRemaining: number;
  warnings: string[];
};

export async function syncAll(options: { linear?: LinearApi } = {}): Promise<SyncResult> {
  const config = await loadConfig();
  const linear = options.linear ?? new LinearClient(config);
  const result: SyncResult = {
    sessionsScanned: 0,
    issuesCreated: 0,
    commentsPosted: 0,
    statusesUpdated: 0,
    outboxRemaining: 0,
    warnings: [],
  };

  await processOutbox(linear, result);

  const repos = await readRepos();
  for (const repoPath of repos.repos) {
    if (!(await pathExists(path.join(repoPath, ".agent")))) continue;
    const sessions = await listRepoSessions(repoPath);
    for (const session of sessions) {
      result.sessionsScanned += 1;
      await syncSession(session, linear, result);
    }
  }

  result.outboxRemaining = (await readOutbox()).length;
  return result;
}

export async function syncSession(
  session: SessionState,
  linear: LinearApi,
  result: SyncResult = emptyResult(),
): Promise<SyncResult> {
  const syncState = await readSyncState(session);
  const issue = await ensureLinearIssue(session, syncState, linear, result);
  if (!issue) return result;

  await syncStatus(session, syncState, issue, linear, result);
  await syncEvents(session, syncState, issue, linear, result);
  syncState.linear_issue_id = issue.id;
  syncState.linear_issue_key = issue.key;
  syncState.updated_at = nowIso();
  await writeSyncState(session, syncState);
  return result;
}

async function ensureLinearIssue(
  session: SessionState,
  syncState: SyncState,
  linear: LinearApi,
  result: SyncResult,
): Promise<LinearIssueRef | undefined> {
  if (session.linear_issue_id && session.linear_issue_key) {
    return { id: session.linear_issue_id, key: session.linear_issue_key, url: session.linear_issue_url };
  }
  if (session.linear_issue_key) {
    try {
      const issue = await linear.getIssue(session.linear_issue_key);
      if (issue) {
        session.linear_issue_id = issue.id;
        session.linear_issue_key = issue.key;
        session.linear_issue_url = issue.url;
        syncState.linear_issue_id = issue.id;
        syncState.linear_issue_key = issue.key;
        await saveSessionState(session);
        return issue;
      }
    } catch (error) {
      await queueCreateIssue(session, error);
      return undefined;
    }
  }

  try {
    const issue = await linear.createIssue(session);
    session.linear_issue_id = issue.id;
    session.linear_issue_key = issue.key;
    session.linear_issue_url = issue.url;
    syncState.linear_issue_id = issue.id;
    syncState.linear_issue_key = issue.key;
    await saveSessionState(session);
    result.issuesCreated += 1;
    return issue;
  } catch (error) {
    await queueCreateIssue(session, error);
    return undefined;
  }
}

async function syncStatus(
  session: SessionState,
  syncState: SyncState,
  issue: LinearIssueRef,
  linear: LinearApi,
  result: SyncResult,
): Promise<void> {
  if (syncState.last_linear_task_status === session.task_status) return;
  const outboxId = `status:${session.session_id}:${session.task_status}`;
  try {
    await linear.updateIssueStatus(issue.id, session.task_status);
    syncState.last_linear_task_status = session.task_status;
    syncState.last_status_synced_at = nowIso();
    result.statusesUpdated += 1;
  } catch (error) {
    await enqueueOutbox({
      id: outboxId,
      action: "update_status",
      payload: {
        issue_id: issue.id,
        task_status: session.task_status,
      },
      last_error: errorMessage(error),
    });
    syncState.last_linear_task_status = session.task_status;
    syncState.last_status_synced_at = nowIso();
    result.warnings.push(`queued Linear status update for ${session.session_id}: ${errorMessage(error)}`);
  }
}

async function syncEvents(
  session: SessionState,
  syncState: SyncState,
  issue: LinearIssueRef,
  linear: LinearApi,
  result: SyncResult,
): Promise<void> {
  const events = await readSessionEvents(session);
  const synced = new Set(syncState.synced_event_ids);
  const queued = new Set(syncState.queued_event_ids);

  for (const event of events) {
    if (synced.has(event.event_id) || queued.has(event.event_id)) continue;
    const body = renderLinearComment(event, session);
    try {
      await linear.createComment(issue.id, body);
      synced.add(event.event_id);
      result.commentsPosted += 1;
    } catch (error) {
      await enqueueOutbox({
        id: `comment:${event.event_id}`,
        action: "create_comment",
        payload: {
          issue_id: issue.id,
          event_id: event.event_id,
          body,
        },
        last_error: errorMessage(error),
      });
      queued.add(event.event_id);
      result.warnings.push(`queued Linear comment for ${session.session_id}: ${errorMessage(error)}`);
    }
  }

  syncState.synced_event_ids = [...synced].sort();
  syncState.queued_event_ids = [...queued].sort();
}

async function processOutbox(linear: LinearApi, result: SyncResult): Promise<void> {
  const items = await readOutbox();
  const remaining: OutboxItem[] = [];

  for (const item of items) {
    try {
      await runOutboxItem(item, linear, result);
    } catch (error) {
      remaining.push({
        ...item,
        attempts: item.attempts + 1,
        updated_at: nowIso(),
        last_error: errorMessage(error),
      });
    }
  }

  await writeOutbox(remaining);
}

async function runOutboxItem(item: OutboxItem, linear: LinearApi, result: SyncResult): Promise<void> {
  switch (item.action) {
    case "create_issue": {
      const sessionFile = String(item.payload.session_file);
      const session = await readJson(sessionFile, sessionStateSchema, undefined as never);
      const issue = await linear.createIssue(session);
      session.linear_issue_id = issue.id;
      session.linear_issue_key = issue.key;
      session.linear_issue_url = issue.url;
      session.updated_at = nowIso();
      await saveSessionState(session);
      result.issuesCreated += 1;
      break;
    }
    case "create_comment":
      await linear.createComment(String(item.payload.issue_id), String(item.payload.body));
      result.commentsPosted += 1;
      break;
    case "update_status":
      await linear.updateIssueStatus(
        String(item.payload.issue_id),
        item.payload.task_status as TaskStatus,
      );
      result.statusesUpdated += 1;
      break;
  }
}

async function queueCreateIssue(session: SessionState, error: unknown): Promise<void> {
  await enqueueOutbox({
    id: `create_issue:${session.session_id}`,
    action: "create_issue",
    payload: {
      session_id: session.session_id,
      session_file: sessionPaths(session.repo_path, session.session_id).session,
    },
    last_error: errorMessage(error),
  });
}

async function readSyncState(session: SessionState): Promise<SyncState> {
  return readJson(
    sessionPaths(session.repo_path, session.session_id).syncState,
    syncStateSchema,
    syncStateSchema.parse({ synced_event_ids: [], queued_event_ids: [] }),
  );
}

async function writeSyncState(session: SessionState, syncState: SyncState): Promise<void> {
  await writeJsonAtomic(sessionPaths(session.repo_path, session.session_id).syncState, syncStateSchema.parse(syncState));
}

function emptyResult(): SyncResult {
  return {
    sessionsScanned: 0,
    issuesCreated: 0,
    commentsPosted: 0,
    statusesUpdated: 0,
    outboxRemaining: 0,
    warnings: [],
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
