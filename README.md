# task-os

`task-os` manages local AI work sessions as files and mirrors their status to Linear for human visibility.

The local session directory is the source of truth. Linear is a mirror for timeline, comments, and status.

## Model

```txt
~/.task-os/
  config.yaml
  repos.json
  session_index.json
  outbox.jsonl

repo/.agent/
  current_session.json
  agent_sessions/<agent>/<mapping_id>.json
  sessions/<session_id>/
    TASK.md
    PLAN.md
    session.json
    events.jsonl
    sync_state.json
```

Rules:

- One local session gets one `.agent/sessions/<session_id>/TASK.md` and one canonical `PLAN.md`.
- New sessions create a Linear issue when Linear is configured.
- Linear issue descriptions and sync comments are written in Japanese.
- New Linear issues use the configured default assignee, labels, and project; labels are not inferred from repository names.
- Forked sessions inherit the parent Linear issue and post into the same issue.
- `session_status: ended` does not mean done.
- `task_status: done` moves Linear to Done.
- `task-os finish` only writes local state. `task-os sync` or `task-os watch` mirrors it to Linear.
- `task-os register` installs local Claude Code / Codex hooks. The first user prompt creates or attaches a session.

## Setup

```bash
pnpm install
pnpm build
pnpm task init
```

After installing or linking the package, both command names are available:

```bash
task init
task-os init
```

Edit `~/.task-os/config.yaml` and set at least:

```yaml
linear:
  teamKey: "EIN"
  assigneeName: "hibiki.tatsuno"
  labelNames: []
  status:
    active: "In Progress"
    blocked: "Blocked"
    needs_review: "In Review"
    done: "Done"
```

Set the Linear API key in the environment:

```bash
printf '%s' 'lin_api_...' | task setup linear --api-key-stdin --team-key "EIN"
task setup linear --assignee-email "hbtatsu@gmail.com"
task setup linear --labels "development"
```

If the key is already in an env file, migrate it into the global task-os secret store without printing the value:

```bash
task setup linear --import-env --from .env
```

`--team-key` also accepts a Linear team URL such as `https://linear.app/hbik/team/EIN/all`. `task-os` resolves the key to the internal Linear team id when it syncs. `TASK_OS_HOME` can override `~/.task-os` for tests or isolated runs. `TASK_OS_ENV_FILE` can point to a one-off env file.

## Commands

```bash
task-os register
task-os start "Investigate Linear mirror design" --type research
task-os fork
task-os plan path --ensure
task-os plan save --stdin
task-os log --kind stop_snapshot --agent codex --message "Stopped after implementation pass"
task-os session-end --task-status needs_review --summary "Ready for review"
task-os handoff --to codex --note "E2Eだけ見て"
task-os finish
task-os sync
task-os watch
task-os install-launchd --load
```

After `task-os register`, Claude Code and Codex can create sessions automatically from the first prompt through their lifecycle hooks. Codex may require opening `/hooks` and trusting the new task-os hooks.

Use an existing Linear issue:

```bash
task-os start "Continue existing work" --linear-issue ENG-123
```

## Status Mapping

The daemon reads `session.json` and `events.jsonl`, then mirrors `task_status` to Linear.

```txt
active       -> In Progress
blocked      -> Blocked
needs_review -> In Review
done         -> Done
```

The mapping is configurable in `~/.task-os/config.yaml`.

## Diagnose Linear

If new sessions show `pending-linear` or do not appear in Linear:

```bash
task-os doctor
```

`doctor` checks the API key, `teamId` or `teamKey`, workflow statuses, registered repos, session index, and pending outbox.
It also validates the default assignee, labels, and project configuration when those are set.

## Development

```bash
pnpm typecheck
pnpm test
pnpm build
```
