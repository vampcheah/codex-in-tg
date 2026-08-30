import type { ServerRequest } from "../generated/app-server/ServerRequest";
import type { ServerNotification } from "../generated/app-server/ServerNotification";
import type { AppServerClient } from "../app-server/client.js";
import type { ApprovalRepository, TaskRepository } from "../db/repositories.js";
import type { ApprovalRow, TaskRow } from "../db/schema.js";
import type { TelegramNotifier, ApprovalCardDetails } from "../telegram/notifier.js";
import type { ApprovalAction, ApprovalStatus } from "../types.js";
import type { TaskRunner } from "./task-runner.js";

export class ApprovalManager {
  constructor(
    private readonly approvals: ApprovalRepository,
    private readonly tasks: TaskRepository,
    private readonly appServer: AppServerClient,
    private readonly notifier: TelegramNotifier,
    private readonly runner: TaskRunner
  ) {}

  async handleServerRequest(request: ServerRequest): Promise<void> {
    const params = request.params as Record<string, unknown>;
    const threadId = getString(params.threadId);
    const turnId = getString(params.turnId);
    const itemId = getString(params.itemId);
    const approvalId = getString(params.approvalId);
    const task = await this.tasks.findByThreadTurn(threadId, turnId);

    await this.tasks.appendEvent({
      taskId: task?.id ?? null,
      threadId,
      turnId,
      method: request.method,
      payload: request
    });

    if (!isReviewableRequest(request.method)) {
      this.respondToUnsupportedRequest(request);
      return;
    }

    const approval = await this.approvals.create({
      taskId: task?.id ?? null,
      serverRequestId: String(request.id),
      method: request.method,
      threadId,
      turnId,
      itemId,
      approvalId,
      request
    });

    if (!task) {
      const response = buildApprovalResponse(request.method, "cancel", request);
      this.appServer.respond(request.id, response);
      await this.approvals.resolve(approval.id, "cancelled", response);
      return;
    }

    const waitingTask = await this.transitionToWaitingApproval(task);
    if (!waitingTask) {
      const response = buildApprovalResponse(request.method, "cancel", request);
      this.appServer.respond(request.id, response);
      await this.approvals.resolve(approval.id, "cancelled", response);
      return;
    }

    const messageId = await this.notifier.approvalCard(task, approval, buildApprovalDetails(request));
    if (messageId > 0) {
      await this.approvals.setTelegramMessage(approval.id, String(messageId));
    }
  }

  async resolveApproval(approvalId: string, action: ApprovalAction, telegramUserId?: string): Promise<string> {
    const approval = await this.approvals.get(approvalId);
    if (!approval) {
      return "approval 不存在";
    }
    if (approval.status !== "pending") {
      return `approval 已处理：${approval.status}`;
    }

    const task = approval.taskId ? await this.tasks.get(approval.taskId) : null;
    if (telegramUserId && approval.taskId && !task) {
      return "任务不存在";
    }
    if (telegramUserId && task?.telegramUserId !== telegramUserId) {
      return "无权限处理这个 approval";
    }

    const response = buildApprovalResponse(approval.method, action, approval.request);
    this.appServer.respond(approvalServerRequestId(approval), response);
    const status = approvalStatusForAction(action);
    await this.approvals.resolve(approval.id, status, response);

    if (action === "cancel" && approval.taskId) {
      await this.runner.stopTask(approval.taskId);
    } else if (approval.taskId) {
      if (task?.status === "waiting_approval") {
        await this.tasks.transition(task.id, "running");
      }
    }

    return action === "accept" ? "已批准" : action === "decline" ? "已拒绝" : "已请求停止任务";
  }

  async resendPendingApprovals(input: { telegramUserId: string; projectName?: string | null }): Promise<string> {
    const pending = await this.approvals.listPendingForUser({
      telegramUserId: input.telegramUserId,
      projectName: input.projectName,
      limit: 5
    });

    if (pending.length === 0) {
      return "目前没有等待批准的任务";
    }

    for (const item of pending) {
      const request = item.approval.request as ServerRequest;
      const messageId = await this.notifier.approvalCard(item.task, item.approval, buildApprovalDetails(request));
      if (messageId > 0) {
        await this.approvals.setTelegramMessage(item.approval.id, String(messageId));
      }
    }

    return `已重新发送 ${pending.length} 个待批准请求`;
  }

  async cancelPendingApprovals(input: { telegramUserId: string; projectName: string }): Promise<number> {
    // ponytail: 1000 is a practical safety cap; paginate if one user can accumulate more pending approvals.
    const pending = await this.approvals.listPendingForUser({ ...input, limit: 1000 });
    for (const { approval } of pending) {
      const response = buildApprovalResponse(approval.method, "cancel", approval.request);
      try {
        this.appServer.respond(approvalServerRequestId(approval), response);
      } catch {
        // Clearing must still release local state when app-server is unavailable.
      }
      await this.approvals.resolve(approval.id, "cancelled", response);
    }
    return pending.length;
  }

  async handleNotification(notification: ServerNotification): Promise<void> {
    if (notification.method !== "serverRequest/resolved") {
      return;
    }
    const requestId = String(notification.params.requestId);
    const approval = await this.approvals.getByServerRequestId(requestId);
    if (approval?.status === "pending") {
      await this.approvals.resolve(approval.id, "expired", { resolvedByServer: true });
    }
  }

  private respondToUnsupportedRequest(request: ServerRequest): void {
    const fallback = buildUnsupportedRequestResponse(request.method);
    if (fallback.type === "result") {
      this.appServer.respond(request.id, fallback.result);
    } else {
      this.appServer.reject(request.id, fallback.message);
    }
  }

  private async transitionToWaitingApproval(task: TaskRow): Promise<TaskRow | null> {
    if (task.status === "waiting_approval") {
      return task;
    }
    if (task.status === "running") {
      return this.tasks.transition(task.id, "waiting_approval");
    }
    if (task.status === "starting") {
      const running = await this.tasks.transition(task.id, "running");
      return this.tasks.transition(running.id, "waiting_approval");
    }
    return null;
  }
}

export function buildApprovalResponse(method: string, action: ApprovalAction, request?: unknown): unknown {
  if (method === "item/commandExecution/requestApproval") {
    return { decision: action === "accept" ? "accept" : action === "decline" ? "decline" : "cancel" };
  }
  if (method === "item/fileChange/requestApproval") {
    return { decision: action === "accept" ? "accept" : action === "decline" ? "decline" : "cancel" };
  }
  if (method === "item/permissions/requestApproval") {
    return {
      permissions: action === "accept" ? requestedPermissions(request) : {},
      scope: "turn",
      strictAutoReview: action !== "accept"
    };
  }
  if (method === "execCommandApproval" || method === "applyPatchApproval") {
    return { decision: action === "accept" ? "approved" : action === "decline" ? "denied" : "abort" };
  }
  return action === "accept" ? { decision: "accept" } : { decision: "decline" };
}

export function buildUnsupportedRequestResponse(
  method: ServerRequest["method"]
): { type: "result"; result: unknown } | { type: "error"; message: string } {
  if (method === "item/tool/requestUserInput") {
    return { type: "result", result: { answers: {} } };
  }
  if (method === "mcpServer/elicitation/request") {
    return { type: "result", result: { action: "cancel", content: null, _meta: null } };
  }
  if (method === "item/tool/call") {
    return { type: "result", result: { contentItems: [], success: false } };
  }
  return { type: "error", message: `Unsupported app-server request: ${method}` };
}

function isReviewableRequest(method: ServerRequest["method"]): boolean {
  return (
    method === "item/commandExecution/requestApproval" ||
    method === "item/fileChange/requestApproval" ||
    method === "item/permissions/requestApproval" ||
    method === "execCommandApproval" ||
    method === "applyPatchApproval"
  );
}

function requestedPermissions(request: unknown): Record<string, unknown> {
  const params = (request as { params?: { permissions?: { network?: unknown; fileSystem?: unknown } } } | undefined)?.params;
  const requested = params?.permissions;
  const permissions: Record<string, unknown> = {};
  if (requested?.network) permissions.network = requested.network;
  if (requested?.fileSystem) permissions.fileSystem = requested.fileSystem;
  return permissions;
}

function approvalStatusForAction(action: ApprovalAction): ApprovalStatus {
  if (action === "accept") return "accepted";
  if (action === "decline") return "declined";
  return "cancelled";
}

export function approvalServerRequestId(
  approval: Pick<ApprovalRow, "request" | "serverRequestId">
): string | number {
  const id = (approval.request as { id?: unknown })?.id;
  return typeof id === "string" || typeof id === "number" ? id : approval.serverRequestId;
}

function buildApprovalDetails(request: ServerRequest): ApprovalCardDetails {
  const params = request.params as Record<string, unknown>;
  const command = getString(params.command);
  const cwd = getString(params.cwd);
  const reason = getString(params.reason);
  const grantRoot = getString(params.grantRoot);
  const action = request.method === "item/permissions/requestApproval"
    ? "授予权限"
    : request.method.includes("command")
    ? "执行命令"
    : request.method.includes("file") || request.method.includes("Patch")
      ? "修改文件"
      : "权限请求";

  return {
    action,
    reason,
    risk: command ? "命令会在本机项目环境中执行" : "需要授予 DevAI 后续操作权限",
    summary: command ?? grantRoot ?? cwd ?? request.method
  };
}

function getString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}
