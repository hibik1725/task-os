import type { SessionEvent, SessionState } from "./schemas.js";

export function renderTaskMarkdown(session: SessionState): string {
  return `# ${session.title}

## Metadata
- session_id: ${session.session_id}
- type: ${session.type}
- task_status: ${session.task_status}
- session_status: ${session.session_status}
- linear_issue: ${session.linear_issue_key ?? "pending"}
- repo: ${session.repo_path}
- branch: ${session.branch ?? "unknown"}

## Goal
${session.title}

## Current
- Started.

## Done
- Session created.

## Next
- Update this section as work progresses.

## Blockers
- None.

## Artifacts
- None yet.

## Notes
- Keep this file useful for humans and agents. Machine state lives in session.json and events.jsonl.

## Session Log
`;
}

export function renderSessionLogLine(event: SessionEvent): string {
  switch (event.type) {
    case "session_started":
      return `- ${event.created_at}: session started.`;
    case "fork_started":
      return `- ${event.created_at}: fork started from ${String(event.payload.parent_session_id ?? "unknown")}.`;
    case "session_ended":
      return `- ${event.created_at}: session ended. task_status=${String(event.payload.task_status ?? "unknown")}.`;
    case "task_status_changed":
      return `- ${event.created_at}: task_status changed to ${String(event.payload.task_status ?? "unknown")}.`;
    case "task_finished":
      return `- ${event.created_at}: task marked done by task-os finish.`;
    case "linear_issue_linked":
      return `- ${event.created_at}: linked to Linear ${String(event.payload.linear_issue_key ?? "issue")}.`;
    case "artifact_added":
      return `- ${event.created_at}: artifact added ${String(event.payload.path ?? "")}.`;
    case "commit_detected":
      return `- ${event.created_at}: commit detected ${String(event.payload.commit ?? "")}.`;
    case "handoff_created":
      return `- ${event.created_at}: handoff to ${String(event.payload.to ?? "unknown")}${event.payload.note ? `: ${String(event.payload.note)}` : ""}.`;
    case "note":
      return `- ${event.created_at}: ${String(event.payload.note ?? "note")}.`;
  }
}

export function renderLinearDescription(session: SessionState): string {
  const lines = [
    "Created by task-os.",
    "",
    `Session ID: ${session.session_id}`,
    `Repo: ${session.repo_path}`,
    `Branch: ${session.branch ?? "unknown"}`,
    `Type: ${session.type}`,
    `Task status: ${session.task_status}`,
  ];
  if (session.parent_session_id) lines.push(`Parent session: ${session.parent_session_id}`);
  lines.push("", "Local state is the source of truth. Linear is a mirror for visibility.");
  return lines.join("\n");
}

export function renderLinearComment(event: SessionEvent, session: SessionState): string {
  const header = `[task-os] ${event.type.replaceAll("_", " ")}`;
  const details: string[] = [
    header,
    "",
    `Session: ${session.session_id}`,
    `Task status: ${session.task_status}`,
    `Session status: ${session.session_status}`,
  ];
  if (session.branch) details.push(`Branch: ${session.branch}`);

  switch (event.type) {
    case "session_started":
      details.push("", `Started: ${session.title}`);
      break;
    case "fork_started":
      details.push("", `Forked from: ${String(event.payload.parent_session_id ?? "unknown")}`);
      break;
    case "session_ended":
      details.push("", `Ended at: ${String(event.payload.ended_at ?? event.created_at)}`);
      if (typeof event.payload.summary === "string" && event.payload.summary.length > 0) {
        details.push("", "Summary:", event.payload.summary);
      }
      break;
    case "task_status_changed":
      details.push("", `Task status changed to: ${String(event.payload.task_status ?? session.task_status)}`);
      break;
    case "task_finished":
      details.push("", "Marked done via task-os finish.");
      break;
    case "linear_issue_linked":
      details.push("", `Linked issue: ${String(event.payload.linear_issue_key ?? session.linear_issue_key ?? "unknown")}`);
      break;
    case "artifact_added":
      details.push("", `Artifact: ${String(event.payload.path ?? "unknown")}`);
      break;
    case "commit_detected":
      details.push("", `Commit: ${String(event.payload.commit ?? "unknown")}`);
      break;
    case "handoff_created":
      details.push("", `Handoff to: ${String(event.payload.to ?? "unknown")}`);
      if (typeof event.payload.note === "string" && event.payload.note.length > 0) {
        details.push("", "Note:", event.payload.note);
      }
      if (typeof event.payload.task_status === "string") {
        details.push("", `Task status: ${event.payload.task_status}`);
      }
      break;
    case "note":
      details.push("", String(event.payload.note ?? ""));
      break;
  }

  return details.filter((line, index, arr) => !(line === "" && arr[index - 1] === "")).join("\n");
}
