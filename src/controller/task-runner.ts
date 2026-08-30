import type { ServerNotification } from "../generated/app-server/ServerNotification";
import type { AppServerClient } from "../app-server/client.js";
import type { ProjectRegistry } from "../core/project-registry.js";
import { isActiveStatus, isTerminalStatus } from "../core/state-machine.js";
import type { TaskRepository, TelegramSessionRepository } from "../db/repositories.js";
import type { TaskRow } from "../db/schema.js";
import type { TelegramNotifier } from "../telegram/notifier.js";
import type { TaskStatus } from "../types.js";
import type { UserInput } from "../generated/app-server/v2/UserInput";

export class TaskRunner {
  private readonly runningProjects = new Set<string>();
  private readonly lastProgressAt = new Map<string, number>();
  private readonly agentMessageBuffers = new Map<string, string>();

  constructor(
    private readonly projects: ProjectRegistry,
    private readonly tasks: TaskRepository,
    private readonly sessions: TelegramSessionRepository,
    private readonly appServer: AppServerClient,
    private readonly notifier: TelegramNotifier,
    private readonly progressThrottleMs: number
  ) {}

  enqueue(projectName: string): void {
    void this.processProject(projectName);
  }

  async recoverStaleActiveTasks(): Promise<void> {
    const activeTasks = await this.tasks.activeTasks();
    for (const task of activeTasks) {
      if (task.status === "starting") {
        await this.tasks.transition(task.id, "failed", { summary: "Controller 重启时任务仍在启动中，已标记失败" });
      } else if (task.status === "stopping") {
        await this.tasks.transition(task.id, "stopped", { summary: "Controller 重启时任务正在停止，已标记停止" });
      } else {
        await this.tasks.transition(task.id, "interrupted", { summary: "Controller 重启后无法恢复旧 DevAI turn，已标记中断" });
      }
    }
  }

  async handleAppServerExit(): Promise<void> {
    const activeTasks = await this.tasks.activeTasks();
    this.runningProjects.clear();
    this.lastProgressAt.clear();
    this.agentMessageBuffers.clear();

    for (const task of activeTasks) {
      const nextStatus = task.status === "starting" ? "failed" : task.status === "stopping" ? "stopped" : "interrupted";
      const updated = await this.tasks.transition(task.id, nextStatus, {
        summary: "app-server 进程退出，旧 DevAI turn 已无法继续"
      });
      await this.sendFinal(updated, finalTitle(nextStatus));
    }
  }

  async stopTask(taskId: string, telegramUserId?: string): Promise<string> {
    const task = await this.tasks.get(taskId);
    if (!task) {
      return "任务不存在";
    }
    if (telegramUserId && task.telegramUserId !== telegramUserId) {
      return "无权限操作这个任务";
    }
    if (task.status === "queued" || task.status === "held") {
      await this.tasks.transition(task.id, "stopped");
      this.enqueue(task.projectName);
      return `已停止排队任务：${task.id}`;
    }
    if (task.status === "stopping") {
      return `任务已在停止中：${task.id}`;
    }
    if (!isActiveStatus(task.status)) {
      return `当前状态 ${task.status} 不能停止`;
    }
    if (!task.threadId || !task.turnId) {
      await this.tasks.transition(task.id, "stopping");
      return `任务正在启动，已标记停止：${task.id}`;
    }

    await this.tasks.transition(task.id, "stopping");
    try {
      await this.appServer.turnInterrupt(task.threadId, task.turnId);
      return `已请求停止任务：${task.id}`;
    } catch (error) {
      const failed = await this.tasks.transition(task.id, "failed", {
        summary: error instanceof Error ? error.message : String(error)
      });
      await this.sendFinal(failed, "❌ 失败");
      this.enqueue(task.projectName);
      return `停止任务失败：${failed.summary ?? "未知错误"}`;
    }
  }

  async forceStopProjectTasks(telegramUserId: string, projectName: string): Promise<number> {
    const tasks = await this.tasks.listOpenForUserProject({ telegramUserId, projectName });
    for (const task of tasks) {
      if (task.status === "queued" || task.status === "held") {
        await this.tasks.transition(task.id, "stopped", { summary: "由 /clear 清除" });
        continue;
      }

      if (task.status !== "stopping") {
        await this.tasks.transition(task.id, "stopping");
      }
      if (task.threadId && task.turnId) {
        void this.appServer.turnInterrupt(task.threadId, task.turnId).catch(() => undefined);
      }
      const latest = await this.tasks.get(task.id);
      if (latest?.status === "stopping") {
        await this.tasks.transition(task.id, "stopped", { summary: "由 /clear 强制停止" });
      }
      if (task.threadId) {
        await this.sessions.clearCurrentThreadIfMatches(telegramUserId, task.threadId);
      }
    }
    return tasks.length;
  }

  async handleNotification(notification: ServerNotification): Promise<void> {
    const method = notification.method;
    const params = notification.params as Record<string, unknown>;
    const threadId = typeof params.threadId === "string" ? params.threadId : extractThreadId(params);
    const turnId = typeof params.turnId === "string" ? params.turnId : extractTurnId(params);
    const task = await this.tasks.findByThreadTurn(threadId, turnId);

    await this.tasks.appendEvent({
      taskId: task?.id ?? null,
      threadId,
      turnId,
      method,
      payload: notification
    });

    if (!task) {
      return;
    }
    if (isTerminalStatus(task.status)) {
      return;
    }

    if (method === "turn/started") {
      if (task.status === "stopping") {
        return;
      }
      if (task.status === "starting") {
        const updated = await this.tasks.transition(task.id, "running");
        await this.notifier.codexStarted(updated);
      }
      return;
    }

    if (method === "turn/plan/updated") {
      const plan = params.plan as Array<{ step: string; status: string }> | undefined;
      const current = plan?.find((step) => step.status === "inProgress") ?? plan?.find((step) => step.status === "pending");
      const stage = current?.step ?? (typeof params.explanation === "string" ? params.explanation : null);
      if (stage) {
        const updated = await this.tasks.update(task.id, { currentStage: stage, summary: stage });
        await this.sendThrottledProgress(updated, stage);
      }
      return;
    }

    if (method === "item/completed") {
      const item = params.item as CompletedItem | undefined;
      if (!item || item.type === "userMessage" || item.type === "reasoning" || item.type === "agentMessage") {
        return;
      }
      const stage = completedItemStage(item);
      const updated = await this.tasks.update(task.id, { currentStage: stage, summary: summarizeItem(item) });
      await this.sendThrottledProgress(updated, stage);
      return;
    }

    if (method === "item/agentMessage/delta") {
      const delta = typeof params.delta === "string" ? params.delta : "";
      if (delta.trim()) {
        const existing = this.agentMessageBuffers.get(task.id) ?? "";
        const next = `${existing}${delta}`;
        this.agentMessageBuffers.set(task.id, next);
        await this.tasks.update(task.id, { summary: compactMessage(next) });
      }
      return;
    }

    if (method === "turn/diff/updated") {
      const diff = typeof params.diff === "string" ? params.diff : "";
      await this.tasks.update(task.id, { lastDiff: diff, currentStage: "更新 diff" });
      return;
    }

    if (method === "thread/status/changed") {
      const status = params.status as { type?: string; activeFlags?: string[] } | undefined;
      if (status?.type === "active" && status.activeFlags?.includes("waitingOnApproval") && task.status !== "waiting_approval") {
        await this.transitionToWaitingApproval(task);
      }
      return;
    }

    if (method === "turn/completed") {
      const turn = params.turn as { status?: string } | undefined;
      const nextStatus = mapTurnStatus(turn?.status, task.status);
      const updated = await this.transitionToTurnCompleted(task, nextStatus);
      this.agentMessageBuffers.delete(task.id);
      await this.sendFinal(updated, finalTitle(nextStatus));
      this.runningProjects.delete(task.projectName);
      this.enqueue(task.projectName);
      return;
    }

    if (method === "error") {
      const willRetry = params.willRetry === true;
      if (!willRetry && task.status !== "failed") {
        const updated = await this.tasks.transition(task.id, "failed");
        await this.sendFinal(updated, "❌ 失败");
        this.runningProjects.delete(task.projectName);
        this.enqueue(task.projectName);
      }
    }
  }

  async processProject(projectName: string): Promise<void> {
    if (this.runningProjects.has(projectName)) {
      return;
    }
    this.runningProjects.add(projectName);
    try {
      const active = await this.tasks.findActiveByProject(projectName);
      if (active) {
        return;
      }

      const task = await this.tasks.nextQueued(projectName);
      if (!task) {
        return;
      }

      await this.startTask(task);
    } finally {
      this.runningProjects.delete(projectName);
    }
  }

  private async startTask(task: TaskRow): Promise<void> {
    const starting = await this.tasks.transition(task.id, "starting");
    try {
      const session = await this.sessions.get(starting.telegramUserId);
      const reusableThreadId = session?.currentProject === starting.projectName ? session.currentThreadId : null;
      let threadId = reusableThreadId;

      if (!threadId) {
        threadId = await this.startThread(starting.projectPath);
      }

      await this.tasks.update(starting.id, { threadId });
      await this.sessions.setCurrentThread(starting.telegramUserId, threadId);
      if (await this.stopIfRequested(starting.id, starting.projectName)) {
        return;
      }

      let turn;
      try {
        turn = await this.appServer.turnStart({
          threadId,
          input: buildTurnInput(starting)
        });
      } catch (error) {
        if (!reusableThreadId) {
          throw error;
        }
        threadId = await this.startThread(starting.projectPath);
        await this.tasks.update(starting.id, { threadId });
        await this.sessions.setCurrentThread(starting.telegramUserId, threadId);
        if (await this.stopIfRequested(starting.id, starting.projectName)) {
          return;
        }
        turn = await this.appServer.turnStart({
          threadId,
          input: buildTurnInput(starting)
        });
      }
      const accepted = await this.tasks.update(starting.id, { threadId, turnId: turn.turn.id });
      const latest = await this.tasks.get(starting.id);
      if (!latest || latest.status === "stopping" || latest.status === "stopped") {
        await this.appServer.turnInterrupt(threadId, turn.turn.id);
        return;
      }
      await this.notifier.codexAccepted(accepted);
    } catch (error) {
      const failed = await this.tasks.transition(starting.id, "failed", {
        summary: error instanceof Error ? error.message : String(error)
      });
      await this.sendFinal(failed, "❌ 失败");
      this.enqueue(starting.projectName);
    }
  }

  private async sendFinal(task: TaskRow, title: string): Promise<void> {
    const messageId = await this.notifier.final(task, title);
    if (task.status === "completed") {
      await this.tasks.setFinalMessage(task.id, String(messageId));
    }
  }

  private async startThread(projectPath: string): Promise<string> {
    const thread = await this.appServer.threadStart({
      cwd: projectPath,
      approvalPolicy: "on-request",
      approvalsReviewer: "user",
      sandbox: "workspace-write",
      experimentalRawEvents: false,
      persistExtendedHistory: true
    });
    return thread.thread.id;
  }

  private async stopIfRequested(taskId: string, projectName: string): Promise<boolean> {
    const latest = await this.tasks.get(taskId);
    if (!latest || latest.status === "stopped") {
      return true;
    }
    if (latest.status !== "stopping") {
      return false;
    }
    await this.tasks.transition(taskId, "stopped", { summary: "任务启动期间收到停止请求，未启动 DevAI turn" });
    this.enqueue(projectName);
    return true;
  }

  private async sendThrottledProgress(task: TaskRow, message: string): Promise<void> {
    const last = this.lastProgressAt.get(task.id) ?? 0;
    const now = Date.now();
    if (now - last < this.progressThrottleMs) {
      return;
    }
    this.lastProgressAt.set(task.id, now);
    await this.notifier.progress(task, message);
  }

  private async transitionToWaitingApproval(task: TaskRow): Promise<void> {
    if (task.status === "running") {
      await this.tasks.transition(task.id, "waiting_approval");
      return;
    }
    if (task.status === "starting") {
      const running = await this.tasks.transition(task.id, "running");
      await this.tasks.transition(running.id, "waiting_approval");
    }
  }

  private async transitionToTurnCompleted(task: TaskRow, nextStatus: TaskStatus): Promise<TaskRow> {
    if (task.status === "starting" && nextStatus !== "failed") {
      const running = await this.tasks.transition(task.id, "running");
      return this.tasks.transition(running.id, nextStatus);
    }
    return this.tasks.transition(task.id, nextStatus);
  }
}

export function buildTurnInput(task: Pick<TaskRow, "instruction" | "inputItems">): UserInput[] {
  const sourceItems = task.inputItems.length > 0 ? task.inputItems : [{ type: "text" as const, text: task.instruction }];
  const input: UserInput[] = [];

  for (const item of sourceItems) {
    if (item.type === "text") {
      const text = item.text.trim();
      if (text) {
        input.push({ type: "text", text, text_elements: [] });
      }
      continue;
    }

    if (item.type === "localImage" && item.path.trim()) {
      input.push({ type: "localImage", path: item.path });
    }
  }

  if (input.length === 0) {
    input.push({ type: "text", text: task.instruction, text_elements: [] });
  }

  return input;
}

function extractThreadId(params: Record<string, unknown>): string | null {
  const thread = params.thread as { id?: string } | undefined;
  return thread?.id ?? null;
}

function extractTurnId(params: Record<string, unknown>): string | null {
  const turn = params.turn as { id?: string } | undefined;
  return turn?.id ?? null;
}

function mapTurnStatus(status: string | undefined, currentStatus: TaskStatus): TaskStatus {
  if (currentStatus === "stopping") return "stopped";
  if (status === "completed") return "completed";
  if (status === "interrupted") return "interrupted";
  if (status === "failed") return "failed";
  return "completed";
}

function finalTitle(status: TaskStatus): string {
  if (status === "completed") return "✅ 完成";
  if (status === "stopped") return "⏹ 已停止";
  if (status === "interrupted") return "⏹ 已中断";
  return "❌ 失败";
}

interface CompletedItem {
  type?: string;
  command?: string;
  text?: string;
  aggregatedOutput?: string | null;
  changes?: Array<{ path?: string; kind?: string }>;
}

function summarizeItem(item: CompletedItem | undefined): string | null {
  if (!item) return null;
  if (item.command) {
    const output = compactText(item.aggregatedOutput ?? "", 500);
    return output ? `执行了命令：${item.command}\n输出摘要：${output}` : `执行了命令：${item.command}`;
  }
  if (item.text) return item.text;
  return item.type ?? null;
}

function completedItemStage(item: CompletedItem): string {
  if (item.type === "commandExecution") {
    const output = compactText(item.aggregatedOutput ?? "", 220);
    if (item.command && output) return `执行命令：${item.command}\n输出：${output}`;
    if (item.command) return `执行命令：${item.command}`;
    return output ? `命令执行完成：${output}` : "命令执行完成";
  }
  if (item.type === "fileChange") {
    const paths = item.changes?.map((change) => change.path).filter(Boolean).slice(0, 3);
    return paths && paths.length > 0 ? `文件修改完成：${paths.join(", ")}` : "文件修改完成";
  }
  if (item.type === "mcpToolCall") return "工具调用完成";
  if (item.type === "webSearch") return "搜索完成";
  return "完成一个步骤";
}

function compactText(text: string, maxLength: number): string {
  const normalized = text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-8)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

  if (normalized.length <= maxLength) {
    return normalized;
  }
  return `${normalized.slice(0, maxLength - 1)}…`;
}

function compactMessage(text: string): string {
  const normalized = text
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return normalized;
}
