# State Model

## Source of Truth

Local files are the source of truth. Linear is a mirror.

```txt
repo/.agent/sessions/<session_id>/
  TASK.md          human/agent-readable working note
  session.json     machine-readable session state
  events.jsonl     append-only event stream
  sync_state.json  Linear sync cursor/idempotency state
```

The daemon uses `session.json` and `events.jsonl` for decisions. `TASK.md` is updated for readability, but it is not the primary machine source.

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

