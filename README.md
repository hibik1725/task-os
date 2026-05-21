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
  sessions/<session_id>/
    TASK.md
    session.json
    events.jsonl
    sync_state.json
```

Rules:

- One local session gets one `.agent/sessions/<session_id>/TASK.md`.
- New sessions create a Linear issue when Linear is configured.
- Forked sessions inherit the parent Linear issue and post into the same issue.
- `session_status: ended` does not mean done.
- `task_status: done` moves Linear to Done.
- `task-os finish` only writes local state. `task-os sync` or `task-os watch` mirrors it to Linear.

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
  teamId: "..."
  status:
    active: "In Progress"
    blocked: "Blocked"
    needs_review: "In Review"
    done: "Done"
```

Set the Linear API key in the environment:

```bash
export TASK_OS_LINEAR_API_KEY="lin_api_..."
```

`TASK_OS_HOME` can override `~/.task-os` for tests or isolated runs.

## Commands

```bash
task-os register
task-os start "Investigate Linear mirror design" --type research
task-os fork
task-os session-end --task-status needs_review --summary "Ready for review"
task-os handoff --to codex --note "E2Eだけ見て"
task-os finish
task-os sync
task-os watch
task-os install-launchd --load
```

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

`doctor` checks the API key, `teamId`, workflow statuses, registered repos, session index, and pending outbox.

## Development

```bash
pnpm typecheck
pnpm test
pnpm build
```
