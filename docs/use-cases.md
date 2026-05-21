# Use Cases

## 1. Start a New Research Session

Use this when starting a fresh AI-assisted investigation.

```bash
task-os register
# then submit your first prompt in Claude Code or Codex
```

Result:

- Registers the repo and installs local hooks.
- The first `UserPromptSubmit` creates a local session using the prompt as the title.
- Creates a Linear issue if Linear is configured.
- Marks the task as `active`.

End the session for review:

```bash
task-os session-end --summary "Comparison table drafted"
task-os sync
```

Linear moves to `In Review`.

## 2. Finish a Task

Use this when the task is actually complete, not merely when an AI session stops.

```bash
task-os finish
task-os sync
```

Result:

- Local `task_status` becomes `done`.
- Linear moves to Done.
- A final task-os comment is posted.

## 3. Fork a Session

Use this when a session branches into a parallel investigation or implementation path.

```bash
task-os fork --note "Try a separate implementation approach"
```

Result:

- Creates a new local session.
- Reuses the same Linear issue.
- Adds a `fork_started` comment on sync.

This avoids creating many Linear issues for one human-facing task.

## 4. Attach to an Existing Linear Issue

Use this when a Linear issue already exists but you want local session tracking.

```bash
task-os start "Continue ENG-123" --linear-issue ENG-123
task-os sync
```

Result:

- No new Linear issue is created.
- Local session mirrors updates to `ENG-123`.

## 5. Blocked Session

Use this when the session cannot proceed.

```bash
task-os session-end --task-status blocked --summary "Waiting for API key"
task-os sync
```

Result:

- Local `session_status` becomes `ended`.
- Local `task_status` becomes `blocked`.
- Linear moves to Blocked.

## 6. Automatic Claude Code and Codex Hooks

`task-os register` installs local hooks for both tools by default.

```bash
task-os register
```

Hook behavior:

- `SessionStart`: injects existing task-os context when present.
- `UserPromptSubmit`: creates or attaches a session on the first user prompt.
- `Stop`: writes a `stop_snapshot` event without ending the task.
- Claude `SessionEnd`: ends the AI session as `needs_review` for terminal exits.

Codex hooks are written to `~/.codex/hooks.json`, so open `/hooks` in Codex and trust the new task-os hooks after registration.

## 7. Manual or Wrapper-Based Agents

Use an explicit command or wrapper when an agent does not support lifecycle hooks:

```bash
task-os start "Implement feature" --type coding
PLAN_PATH="$(task-os plan path --ensure)"
# run agent
task-os log --kind session_end_snapshot --agent other --message "Wrapper exited"
task-os session-end --task-status needs_review
```

The important invariant is that all agents write the same local state model.
When an agent needs to produce a plan, inject this instruction into the prompt or wrapper context:

```txt
If you produce an implementation plan, write it to the PLAN.md path printed by task-os plan path --ensure.
```

## 8. Handoff Between Agents

Use this when Claude Code, Codex, Cursor, or another agent should continue the same work.

```bash
task-os handoff --to codex --note "実装は完了。E2Eだけ見て"
task-os sync
```

Result:

- Local session records `handoff_to`, `handoff_note`, and `handoff_at`.
- `events.jsonl` gets a `handoff_created` event.
- Linear gets a handoff comment under the same issue.
- Linear status does not change unless `--task-status` is provided.

For review handoff:

```bash
task-os handoff --to claude-code --task-status needs_review --note "仕様とのズレだけ確認して"
```

## 9. Diagnose Linear Not Showing Issues

Use this when `task-os start` prints `pending-linear` or Linear does not show a new issue.

```bash
task-os doctor
```

Common fixes:

- Configure the API key with `printf '%s' 'lin_api_...' | task-os setup linear --api-key-stdin`.
- Add `linear.teamId` to `~/.task-os/config.yaml`.
- Correct workflow status names or set `statusIds`.
- Run `task-os register` and `task-os start` before expecting Linear issues.
