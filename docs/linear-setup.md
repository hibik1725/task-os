# Linear Setup

## 1. Initialize task-os

```bash
pnpm build
pnpm task init
```

This creates:

```txt
~/.task-os/config.yaml
```

## 2. Set API Key Safely

Store the Linear API key in `~/.task-os/.env`. Pass it through stdin so it does not appear in shell history.

```bash
printf '%s' 'lin_api_...' | task setup linear --api-key-stdin
```

If the key already exists in a local env file, import it without printing the value:

```bash
task setup linear --import-env --from .env
```

Do not store the API key in `config.yaml`. `task-os` reads `~/.task-os/.env` automatically. Existing process environment values still take priority.

For a one-off env file:

```bash
TASK_OS_ENV_FILE=/path/to/.env task doctor
```

## 3. Configure Linear

Use the setup command to set `linear.teamKey` from the Linear team URL:

```bash
task setup linear --team-key "https://linear.app/hbik/team/EIN/all"
```

If you prefer the internal Linear team id, this also works:

```bash
task setup linear --team-id "YOUR_LINEAR_TEAM_ID"
```

Or edit `~/.task-os/config.yaml` manually.

Minimum:

```yaml
linear:
  apiUrl: "https://api.linear.app/graphql"
  teamKey: "EIN"
  assigneeName: "hibiki.tatsuno"
  # assigneeEmail: "hbtatsu@gmail.com"
  # projectId: "linear-project-uuid"
  # projectName: "Agent Visibility"
  # projectSlugId: "agent-visibility"
  labelNames: []
  labelIds: []
  status:
    active: "In Progress"
    blocked: "Blocked"
    needs_review: "In Review"
    done: "Done"
  statusIds: {}
```

`teamKey` is resolved to the internal Linear team id when task-os creates issues or checks workflow states. Use `teamId` instead if you want to avoid that lookup.

## Issue Ownership, Labels, and Project

New issues are created with a Japanese task description and Japanese sync comments. By default, task-os tries to assign new issues to `hibiki.tatsuno`. If the visible Linear user has a different profile name, configure the email or user id instead:

```bash
task-os setup linear --print-users
task-os setup linear --assignee-email "hbtatsu@gmail.com"
```

Labels are not derived from repository names. Configure the intended project/category labels explicitly:

```bash
task-os setup linear --print-labels
task-os setup linear --labels "development"
```

If you use Linear Projects, configure one by id, name, or slugId:

```bash
task-os setup linear --print-projects
task-os setup linear --project-name "Agent Visibility"
```

If no Linear project is configured, issue creation still works; `task-os doctor` reports that as a warning so you can attach a project later.

## Status IDs

If `statusIds` are empty, task-os looks up workflow states by name under the configured `teamId` or resolved `teamKey`.

For the most stable setup, set IDs directly:

```yaml
statusIds:
  active: "state-id-for-in-progress"
  blocked: "state-id-for-blocked"
  needs_review: "state-id-for-in-review"
  done: "state-id-for-done"
```

## Existing Issue Mode

You can link to an existing issue without creating a new one:

```bash
task-os start "Continue existing work" --linear-issue ENG-123
```

## Verify

```bash
task doctor
task register
task start "Linear connection test" --type ops
task sync
task status
```

`task-os` is also available as an alias:

```bash
task-os doctor
task-os register
task-os start "Linear connection test" --type ops
task-os sync
task-os status
```

After `task-os register`, Claude Code / Codex hooks can create the session automatically on first `UserPromptSubmit`, so manual `task-os start` is optional for hooked agents.

Expected:

- A Linear issue exists or an existing issue is linked.
- `session.json` contains `linear_issue_id` and `linear_issue_key`.
- `task-os status` displays the issue key.

If `task-os doctor` reports `linear.teamId or linear.teamKey is missing`, set the team key from the Linear team URL or copy one of the printed team IDs into `~/.task-os/config.yaml`.

You can list visible teams after the API key is configured:

```bash
task setup linear --print-teams
task setup linear --print-users
task setup linear --print-labels
task setup linear --print-projects
```

## launchd Environment

Launchd jobs also read `~/.task-os/.env`, so an interactive shell export is not required. If you prefer launchd environment variables, this still works:

```bash
launchctl setenv TASK_OS_LINEAR_API_KEY "lin_api_..."
task-os install-launchd --load
```
