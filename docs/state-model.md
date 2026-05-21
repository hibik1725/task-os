# State Model

## Source of Truth

Local files are the source of truth. Linear is a mirror.

```txt
repo/.agent/sessions/<session_id>/
  TASK.md          human/agent-readable working note
  PLAN.md          canonical implementation plan for hooks/wrappers
  session.json     machine-readable session state
  events.jsonl     append-only event stream
  sync_state.json  Linear sync cursor/idempotency state

repo/.agent/agent_sessions/<agent>/<mapping_id>.json
  external agent session id -> task-os session id mapping
```

The daemon uses `session.json` and `events.jsonl` for decisions. `TASK.md` and `PLAN.md` are updated for readability and agent coordination, but they are not the primary machine source.

## Session vs Task

`session_status` and `task_status` intentionally mean different things.

```txt
session_status: active | ended
task_status: active | blocked | needs_review | done
```

Examples:

- `session_status: ended`, `task_status: needs_review`: the agent stopped and the work needs review.
- `session_status: ended`, `task_status: blocked`: the agent stopped because it is blocked.
- `session_status: ended`, `task_status: done`: the task should be moved to Done in Linear.

`session_status: ended` alone must not move Linear to Done.

## Linear Mapping

Default mapping:

```txt
task_status: active       -> Linear: In Progress
task_status: blocked      -> Linear: Blocked
task_status: needs_review -> Linear: In Review
task_status: done         -> Linear: Done
```

The mapping lives in `~/.task-os/config.yaml`.

## Forks

A fork creates a new local session but keeps the same Linear issue.

```txt
parent session
  linear_issue_key: ENG-123

forked session
  parent_session_id: parent
  linear_issue_key: ENG-123
```

This keeps parallel agent work visible under one human-facing Linear issue.

## Agent Session Mapping

Hooks map Claude Code / Codex session IDs to task-os session IDs.

```json
{
  "agent": "claude-code",
  "external_session_id": "...",
  "task_os_session_id": "sess_...",
  "repo_path": "/Users/me/project",
  "last_event": "UserPromptSubmit"
}
```

This prevents `resume`, repeated prompts, or hook re-entry from creating duplicate task-os sessions or Linear issues. When a mapping is missing, the hook attaches to the current active task-os session or creates a new one on first `UserPromptSubmit`.

## Hook Configuration

`task-os register` installs local hook configuration:

```txt
repo/.claude/settings.local.json  Claude Code local project hooks
~/.codex/hooks.json               Codex local user hooks
```

Hook commands call `node <absolute dist/cli.js> hook run ...` so they do not depend on shell aliases or zsh functions.

## Outbox

Linear failures are stored in:

```txt
~/.task-os/outbox.jsonl
```

Each item has an idempotency-like id, action, payload, attempt count, and last error. `task-os sync` retries the outbox before scanning sessions.

## Key Files

### `session.json`

Core fields:

```json
{
  "session_id": "sess_...",
  "repo_path": "/Users/me/project",
  "title": "Investigate sync",
  "type": "research",
  "task_status": "needs_review",
  "session_status": "ended",
  "linear_issue_id": "...",
  "linear_issue_key": "ENG-123",
  "parent_session_id": "sess_...",
  "finish_requested": false
}
```

### `events.jsonl`

Append-only event stream:

```jsonl
{"event_id":"evt_...","session_id":"sess_...","type":"session_started","created_at":"...","payload":{}}
{"event_id":"evt_...","session_id":"sess_...","type":"note","created_at":"...","payload":{"kind":"stop_snapshot","agent":"codex","note":"Stop hook reached"}}
{"event_id":"evt_...","session_id":"sess_...","type":"artifact_added","created_at":"...","payload":{"kind":"plan","path":"/repo/.agent/sessions/sess_.../PLAN.md"}}
{"event_id":"evt_...","session_id":"sess_...","type":"session_ended","created_at":"...","payload":{"task_status":"needs_review"}}
```

### `sync_state.json`

Tracks what Linear has already received:

```json
{
  "synced_event_ids": ["evt_..."],
  "queued_event_ids": [],
  "last_linear_task_status": "needs_review"
}
```
