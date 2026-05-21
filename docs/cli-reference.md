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

Registers the current repository, creates `.agent/`, and installs local Claude Code / Codex hooks by default.

```bash
task-os register
task-os register --repo /path/to/repo
task-os register --no-hooks
task-os register --hooks claude,codex
```

Creates:

```txt
repo/.agent/
  sessions/
```

Also records the repo path in `~/.task-os/repos.json`.

Hook behavior:

- Claude Code hooks are merged into `repo/.claude/settings.local.json`.
- Codex hooks are merged into `~/.codex/hooks.json`.
- Existing hooks are preserved. Re-running `register` updates the task-os hook entries without duplicating them.
- Codex may require reviewing/trusting the new hooks from `/hooks`.

Options:

- `--no-hooks`: only register the repo and create `.agent/`.
- `--hooks claude,codex`: install only the listed hook targets. Valid targets are `claude` and `codex`.

## `task-os setup`

Configures local secret files and integration settings.

```bash
printf '%s' 'lin_api_...' | task-os setup linear --api-key-stdin --team-id TEAM_ID
task-os setup linear --import-env --from .env
task-os setup linear --team-key https://linear.app/hbik/team/EIN/all
task-os setup linear --print-teams
task-os setup linear --print-users
task-os setup linear --assignee-email hbtatsu@gmail.com
task-os setup linear --labels development
task-os setup linear --project-name "Agent Visibility"
task-os setup env-example
```

Subcommands:

- `setup linear --api-key-stdin`: reads `TASK_OS_LINEAR_API_KEY` from stdin and saves it to `~/.task-os/.env` with mode `0600`.
- `setup linear --import-env`: imports `TASK_OS_LINEAR_API_KEY` from `process.env`, `TASK_OS_ENV_FILE`, `~/.task-os/.env`, or discovered `.env*` files under the current directory.
- `setup linear --from <path>`: imports from one env file or all `.env*` files in a directory. This implies `--import-env`.
- `setup linear --team-id <id>`: writes `linear.teamId` to `~/.task-os/config.yaml`.
- `setup linear --team-key <key-or-url>`: writes `linear.teamKey` to `~/.task-os/config.yaml`, clearing `linear.teamId`. A Linear team URL is accepted.
- `setup linear --assignee-id <id>` / `--assignee-name <name>` / `--assignee-email <email>`: configures the default Linear assignee for newly created issues. The default name is `hibiki.tatsuno`.
- `setup linear --labels <names>` / `--label-ids <ids>`: configures comma-separated Linear issue labels for new issues. Labels are not inferred from repository names.
- `setup linear --project-id <id>` / `--project-name <name>` / `--project-slug-id <slugId>`: configures the Linear Project attached to new issues.
- `setup linear --clear-labels`: clears configured label ids and names.
- `setup linear --print-teams`: prints visible Linear teams using the configured API key.
- `setup linear --print-users`: prints visible Linear users.
- `setup linear --print-labels`: prints visible Linear issue labels.
- `setup linear --print-projects`: prints visible Linear projects.
- `setup env-example`: regenerates `~/.task-os/.env.example`.

Security:

- API keys are never written to `config.yaml`.
- Existing process environment values take priority over `.env` files.
- Repo-local `.env` is not read unless `TASK_OS_ENV_FILE=/path/to/.env` is set.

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
- Linear descriptions and sync comments are written in Japanese. New issue assignment, labels, and project are controlled by `~/.task-os/config.yaml`.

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

## `task-os log`

Appends a non-terminal session log entry. Use this from Stop hooks or wrappers when an agent turn stops but the task should remain active.

```bash
task-os log --kind stop_snapshot --agent claude-code --message "Stopped after planning"
task-os log <session_id> --kind session_end_snapshot --agent codex --message "Wrapper exited"
```

Options:

- `--kind note|stop_snapshot|session_end_snapshot|plan_missing`
- `--agent <agent>`
- `--message <text>`: required log message.
- `--repo <path>`: target repo. Defaults to current working directory.

Behavior:

- Appends a `note` event with `kind`, `agent`, and `note` payload.
- Adds a Session Log line to `TASK.md`.
- Updates `session.json.updated_at` and `~/.task-os/session_index.json`.
- Does not change `task_status` or `session_status`.

## `task-os plan`

Manages the canonical session plan at `.agent/sessions/<session_id>/PLAN.md`.

```bash
task-os plan path --ensure
task-os plan save --stdin
task-os plan save <session_id> --file docs/plans/implementation.md
task-os plan check --required --log-missing
```

Subcommands:

- `plan path [session_id] --repo <path> [--ensure]`: prints the canonical `PLAN.md` path and creates the skeleton when `--ensure` is set.
- `plan save [session_id] --repo <path> --file <path>|--stdin`: writes content to `PLAN.md` and appends an `artifact_added` event with `kind=plan`.
- `plan check [session_id] --repo <path> [--required] [--log-missing]`: checks that `PLAN.md` has content beyond the skeleton. `--required` exits non-zero when missing or empty. `--log-missing` appends a `plan_missing` log entry.

## `task-os hook run`

Runs an installed Claude Code or Codex lifecycle hook. This command is intended to be called by hook configuration, not by humans.

```bash
task-os hook run --agent claude-code --event UserPromptSubmit
task-os hook run --agent codex --event Stop
```

Supported agents/events:

- Claude Code: `SessionStart`, `UserPromptSubmit`, `Stop`, `SessionEnd`
- Codex: `SessionStart`, `UserPromptSubmit`, `Stop`

Behavior:

- Reads hook JSON from stdin.
- Resolves the repo from the hook `cwd` by longest prefix match against `~/.task-os/repos.json`.
- `SessionStart` injects current task-os context when a session already exists.
- First `UserPromptSubmit` creates or attaches a task-os session and injects `TASK.md` / `PLAN.md` context.
- `Stop` records a `stop_snapshot` log without changing status.
- Claude `SessionEnd` closes the session as `needs_review` except for `clear` and `resume`, which only log a snapshot.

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
- default assignee, configured labels, and configured project resolve when present.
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
