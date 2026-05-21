# CLI Reference

## `task-os init`

Creates global task-os state.

```bash
task init
task-os init
```

`task` and `task-os` are aliases for the same CLI after the package is installed or linked.

Creates:

```txt
~/.task-os/
  config.yaml
  repos.json
  session_index.json
  outbox.jsonl
  logs/
  templates/
```

Use `TASK_OS_HOME=/path/to/home` to override `~/.task-os` for tests or isolated runs.

## `task-os register`

Registers the current repository and creates `.agent/`.

```bash
task-os register
task-os register --repo /path/to/repo
```

Creates:

```txt
repo/.agent/
  sessions/
```

Also records the repo path in `~/.task-os/repos.json`.

## `task-os start`

Starts a new local session.

```bash
task-os start "Investigate Linear sync" --type research
task-os start "Fix auth bug" --type coding
task-os start "Continue work" --linear-issue ENG-123
```

Options:

- `--type research|coding|planning|ops`: session category. Defaults to `coding`.
- `--linear-issue <key>`: link to an existing Linear issue instead of creating a new one.
- `--repo <path>`: target repo. Defaults to current working directory.
- `--agent <name>`: optional agent name.

Behavior:

- Creates `.agent/sessions/<session_id>/`.
- Writes `TASK.md`, `session.json`, `events.jsonl`, and `sync_state.json`.
- Sets `.agent/current_session.json`.
- Creates a Linear issue when Linear is configured and `--linear-issue` is not provided.

## `task-os fork`

Creates a child local session that shares the parent Linear issue.

```bash
task-os fork
task-os fork sess_20260520T151058Z_729e22e7 --note "parallel validation"
```

Behavior:

- Creates a new local session directory.
- Copies the parent session's `linear_issue_id/key`.
- Writes a `fork_started` event.
- Does not create a new Linear issue.

## `task-os session-end`

Marks a session as ended without necessarily marking the task done.

```bash
task-os session-end
task-os session-end --task-status needs_review --summary "Ready for review"
task-os session-end <session_id> --task-status blocked
```

Options:

- `--task-status active|needs_review|blocked|done`
- `--summary <summary>`
- `--repo <path>`

Default behavior:

- Sets `session_status: ended`.
- Sets `task_status: needs_review` when `--task-status` is omitted.
- Appends a `session_ended` event.

Important: `session_status: ended` alone does not mean the Linear issue is Done.

## `task-os handoff`

Records a handoff to another agent while keeping the same local session and Linear issue.

```bash
task-os handoff --to codex --note "実装完了。E2Eだけ見て"
task-os handoff <session_id> --to claude-code --task-status needs_review --note "レビューだけお願いします"
```

Options:

- `--to <agent>`: required target agent or tool name.
- `--note <note>`: optional handoff note.
- `--task-status active|needs_review|blocked`: optional status update. Use `task-os finish` for `done`.
- `--repo <path>`: target repo. Defaults to current working directory.

Behavior:

- Updates handoff metadata in `session.json`.
- Appends a `handoff_created` event.
- Adds a Session Log line to `TASK.md`.
- Mirrors to Linear as a comment on next `sync` or `watch`.
- Does not create a new Linear issue.

## `task-os finish`

Marks the task as done in local state.

```bash
task-os finish
task-os finish <session_id>
```

Behavior:

- Sets `task_status: done`.
- Sets `finish_requested: true`.
- Sets `session_status: ended` if the session was not already ended.
- Appends a `task_finished` event.
- Does not directly call Linear. `task-os sync` or `task-os watch` mirrors the status to Linear.

## `task-os status`

Shows registered repos and indexed sessions.

```bash
task-os status
```

Example:

```txt
Registered repos: 1
Indexed sessions: 1

/Users/me/project
  sess_... [needs_review/ended] ENG-123 Investigate sync
```

## `task-os doctor`

Diagnoses local state and Linear connectivity.

```bash
task-os doctor
task-os doctor --json
```

Checks:

- `~/.task-os/config.yaml` exists and is schema-valid.
- `TASK_OS_LINEAR_API_KEY` is set.
- Linear `viewer` query works.
- visible Linear teams can be listed.
- `linear.teamId` resolves.
- `active`, `blocked`, `needs_review`, and `done` statuses resolve by `statusIds` or configured names.
- registered repos, indexed sessions, outbox, and CLI entrypoint are visible.

When `linear.teamId` is missing, `doctor` prints visible team IDs that can be copied into `config.yaml`.

## `task-os sync`

Synchronizes local session state to Linear once.

```bash
task-os sync
```

Behavior:

- Retries `~/.task-os/outbox.jsonl`.
- Creates missing Linear issues for sessions that need one.
- Posts unsynced session events as Linear comments.
- Updates Linear workflow state from `task_status`.

## `task-os watch`

Runs the foreground daemon.

```bash
task-os watch
```

Behavior:

- Watches registered repos under `.agent/sessions/**`.
- Debounces file changes.
- Periodically runs sync.

## `task-os install-launchd`

Installs a macOS LaunchAgent for `task-os watch`.

```bash
task-os install-launchd
task-os install-launchd --load
```

Creates:

```txt
~/Library/LaunchAgents/com.task-os.daemon.plist
```
