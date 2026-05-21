import { sessionPaths } from "./paths.js";
import type { SessionEvent, SessionState, SessionStatus, SessionType, TaskStatus } from "./schemas.js";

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

export function renderPlanMarkdown(session: SessionState): string {
  return `# Plan: ${session.title}

## Metadata
- session_id: ${session.session_id}
- repo: ${session.repo_path}
- branch: ${session.branch ?? "unknown"}

## Plan
- No plan saved yet.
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
    case "artifact_added": {
      const kind = typeof event.payload.kind === "string" ? event.payload.kind : "artifact";
      return `- ${event.created_at}: ${kind} artifact added ${String(event.payload.path ?? "")}.`;
    }
    case "commit_detected":
      return `- ${event.created_at}: commit detected ${String(event.payload.commit ?? "")}.`;
    case "handoff_created":
      return `- ${event.created_at}: handoff to ${String(event.payload.to ?? "unknown")}${event.payload.note ? `: ${String(event.payload.note)}` : ""}.`;
    case "note": {
      const kind = typeof event.payload.kind === "string" ? event.payload.kind : "note";
      const agent = typeof event.payload.agent === "string" ? `/${event.payload.agent}` : "";
      return `- ${event.created_at}: [${kind}${agent}] ${String(event.payload.note ?? "note")}.`;
    }
  }
}

export function renderLinearDescription(session: SessionState): string {
  const paths = sessionPaths(session.repo_path, session.session_id);
  const lines = [
    "task-osがローカルAI作業sessionから自動作成したLinear issueです。",
    "",
    "## 概要",
    `- タイトル: ${session.title}`,
    `- 作業種別: ${formatSessionType(session.type)} (${session.type})`,
    `- 現在のtask_status: ${formatTaskStatus(session.task_status)} (${session.task_status})`,
    `- 現在のsession_status: ${formatSessionStatus(session.session_status)} (${session.session_status})`,
    `- 開始日時: ${session.created_at}`,
    `- 更新日時: ${session.updated_at}`,
    "",
    "## ローカル参照",
    `- session_id: ${session.session_id}`,
    `- リポジトリ: ${session.repo_path}`,
    `- ブランチ: ${session.branch ?? "unknown"}`,
    `- TASK.md: ${paths.task}`,
    `- PLAN.md: ${paths.plan}`,
    `- session.json: ${paths.session}`,
    `- events.jsonl: ${paths.events}`,
    "",
    "## 運用ルール",
    "- 正はローカルの `.agent/sessions/<session_id>/` 配下のファイルです。",
    "- Linearは人間向けの可視化、履歴、ステータス確認のミラーとして扱います。",
    "- `session_status: ended` だけでは完了扱いにしません。Doneへ移動する判定は必ず `task_status: done` です。",
    "- fork/resume/handoffは、原則として同じLinear issueへコメントとして集約されます。",
  ];
  if (session.parent_session_id) lines.push(`- 親session: ${session.parent_session_id}`);
  return lines.join("\n");
}

export function renderLinearComment(event: SessionEvent, session: SessionState): string {
  const paths = sessionPaths(session.repo_path, session.session_id);
  const header = `[task-os] ${linearEventTitle(event.type)}`;
  const details: string[] = [
    header,
    "",
    "## 要約",
    linearEventSummary(event, session),
    "",
    "## 現在の状態",
    `- task_status: ${formatTaskStatus(session.task_status)} (${session.task_status})`,
    `- session_status: ${formatSessionStatus(session.session_status)} (${session.session_status})`,
    `- 作業種別: ${formatSessionType(session.type)} (${session.type})`,
    `- 更新日時: ${session.updated_at}`,
    "",
    "## ローカル参照",
    `- session_id: ${session.session_id}`,
    `- リポジトリ: ${session.repo_path}`,
    `- ブランチ: ${session.branch ?? "unknown"}`,
    `- TASK.md: ${paths.task}`,
    `- PLAN.md: ${paths.plan}`,
  ];

  switch (event.type) {
    case "session_started":
      details.push("", "## 詳細", `- 開始した作業: ${session.title}`, `- 開始日時: ${event.created_at}`);
      break;
    case "fork_started":
      details.push(
        "",
        "## 詳細",
        `- 親session: ${String(event.payload.parent_session_id ?? "unknown")}`,
        `- fork理由: ${String(event.payload.note ?? "未記載")}`,
      );
      break;
    case "session_ended":
      details.push(
        "",
        "## 詳細",
        `- 終了日時: ${String(event.payload.ended_at ?? event.created_at)}`,
        `- 終了後のtask_status: ${formatTaskStatus(String(event.payload.task_status ?? session.task_status) as TaskStatus)} (${String(event.payload.task_status ?? session.task_status)})`,
      );
      if (typeof event.payload.summary === "string" && event.payload.summary.length > 0) {
        details.push("", "## 終了サマリー", event.payload.summary);
      }
      break;
    case "task_status_changed":
      details.push(
        "",
        "## 詳細",
        `- 変更後task_status: ${formatTaskStatus(String(event.payload.task_status ?? session.task_status) as TaskStatus)} (${String(event.payload.task_status ?? session.task_status)})`,
        "- この値をもとにdaemon/syncがLinear workflow statusを更新します。",
      );
      break;
    case "task_finished":
      details.push(
        "",
        "## 詳細",
        "- `task-os finish` によりローカルの `task_status` が `done` になりました。",
        "- 次回syncでLinear側のworkflow statusもDoneへ更新されます。",
      );
      break;
    case "linear_issue_linked":
      details.push(
        "",
        "## 詳細",
        `- 紐付け先Linear issue: ${String(event.payload.linear_issue_key ?? session.linear_issue_key ?? "unknown")}`,
        "- 以降のsession eventはこのissueへコメントとして追記されます。",
      );
      break;
    case "artifact_added":
      details.push("", "## 詳細", `- 追加された成果物: ${String(event.payload.path ?? "unknown")}`);
      if (typeof event.payload.kind === "string") {
        details.push(`- 種別: ${event.payload.kind}`);
      }
      break;
    case "commit_detected":
      details.push("", "## 詳細", `- 検出したcommit: ${String(event.payload.commit ?? "unknown")}`);
      break;
    case "handoff_created":
      details.push("", "## 詳細", `- 引き継ぎ先: ${String(event.payload.to ?? "unknown")}`);
      if (typeof event.payload.note === "string" && event.payload.note.length > 0) {
        details.push("", "## 引き継ぎメモ", event.payload.note);
      }
      if (typeof event.payload.task_status === "string") {
        details.push("", `- 引き継ぎ時のtask_status指定: ${formatTaskStatus(event.payload.task_status as TaskStatus)} (${event.payload.task_status})`);
      }
      break;
    case "note":
      details.push("", "## 詳細");
      if (typeof event.payload.kind === "string") details.push(`- 種別: ${event.payload.kind}`);
      if (typeof event.payload.agent === "string") details.push(`- agent: ${event.payload.agent}`);
      details.push("", String(event.payload.note ?? ""));
      break;
  }

  return details.filter((line, index, arr) => !(line === "" && arr[index - 1] === "")).join("\n");
}

function linearEventTitle(type: SessionEvent["type"]): string {
  switch (type) {
    case "session_started":
      return "セッション開始";
    case "fork_started":
      return "fork開始";
    case "session_ended":
      return "セッション終了";
    case "task_status_changed":
      return "タスク状態変更";
    case "task_finished":
      return "タスク完了";
    case "linear_issue_linked":
      return "Linear issue紐付け";
    case "artifact_added":
      return "成果物追加";
    case "commit_detected":
      return "commit検出";
    case "handoff_created":
      return "引き継ぎ作成";
    case "note":
      return "作業ログ";
  }
}

function linearEventSummary(event: SessionEvent, session: SessionState): string {
  switch (event.type) {
    case "session_started":
      return `ローカルsession「${session.title}」を開始しました。`;
    case "fork_started":
      return `既存taskの継続作業として新しいlocal sessionをforkしました。`;
    case "session_ended":
      return "AI作業sessionが終了しました。task自体が完了かどうかはtask_statusで判定します。";
    case "task_status_changed":
      return `task_statusが ${String(event.payload.task_status ?? session.task_status)} に更新されました。`;
    case "task_finished":
      return "ローカルでtaskの完了が明示されました。";
    case "linear_issue_linked":
      return "このlocal sessionを既存または新規のLinear issueへ紐付けました。";
    case "artifact_added":
      return "作業中の成果物または参照ファイルが追加されました。";
    case "commit_detected":
      return "関連するgit commitを検出しました。";
    case "handoff_created":
      return `次のagentへ作業引き継ぎを記録しました。`;
    case "note":
      return "agent hookまたは明示コマンドから作業ログを追記しました。";
  }
}

function formatTaskStatus(status: TaskStatus): string {
  const labels: Record<TaskStatus, string> = {
    active: "作業中",
    blocked: "ブロック中",
    needs_review: "レビュー待ち",
    done: "完了",
  };
  return labels[status] ?? status;
}

function formatSessionStatus(status: SessionStatus): string {
  const labels: Record<SessionStatus, string> = {
    active: "継続中",
    ended: "終了済み",
  };
  return labels[status] ?? status;
}

function formatSessionType(type: SessionType): string {
  const labels: Record<SessionType, string> = {
    research: "調査",
    coding: "実装",
    planning: "計画",
    ops: "運用",
  };
  return labels[type] ?? type;
}
