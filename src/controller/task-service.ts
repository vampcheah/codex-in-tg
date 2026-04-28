import type { ProjectRegistry } from "../core/project-registry.js";
import { isActiveStatus } from "../core/state-machine.js";
import type { TaskRepository, TelegramSessionRepository } from "../db/repositories.js";
import type { TelegramNotifier } from "../telegram/notifier.js";
import type { TaskInputItem, TaskStatus } from "../types.js";
import { taskStatusIcon } from "../utils/task-format.js";
import type { Bot } from "grammy";

const STATUS_LIST_LIMIT = 5;

export class TaskService {
  constructor(
    private readonly projects: ProjectRegistry,
    private readonly tasks: TaskRepository,
    private readonly sessions: TelegramSessionRepository,
    private readonly notifier: TelegramNotifier,
    private readonly bot: Bot,
    private readonly enqueue: (projectName: string) => void
  ) {}

  async createTask(input: {
    telegramUserId: string;
    chatId: string;
    instruction: string;
    projectName: string;
    inputItems?: TaskInputItem[];
  }) {
    const project = this.projects.require(input.projectName);
    const task = await this.tasks.create({
      telegramUserId: input.telegramUserId,
      telegramChatId: input.chatId,
      projectName: project.name,
      projectPath: project.path,
      instruction: input.instruction,
      inputItems: input.inputItems?.length ? input.inputItems : [{ type: "text", text: input.instruction }]
    });
    await this.sessions.setCurrentTask(input.telegramUserId, task.id);
    const projectTasks = await this.tasks.listRecentForProject(project.name, STATUS_LIST_LIMIT);
    await this.notifier.taskQueued(task, projectTasks.reverse());
    this.enqueue(project.name);
    return task;
  }

  async pause(taskId: string, telegramUserId: string): Promise<string> {
    const task = await this.tasks.get(taskId);
    if (!task) return "任务不存在";
    if (task.telegramUserId !== telegramUserId) return "无权限操作这个任务";
    if (task.status !== "queued") {
      return isActiveStatus(task.status)
        ? "不支持暂停运行中的 DevAI turn，请使用 /stop"
        : `当前状态 ${task.status} 不能 pause`;
    }
    await this.tasks.transition(task.id, "held");
    return `已暂停排队任务：${task.id}`;
  }

  async resume(taskId: string, telegramUserId: string): Promise<string> {
    const task = await this.tasks.get(taskId);
    if (!task) return "任务不存在";
    if (task.telegramUserId !== telegramUserId) return "无权限操作这个任务";
    if (task.status !== "held") {
      return isActiveStatus(task.status)
        ? "不支持恢复运行中的 DevAI turn，请使用 /stop"
        : `当前状态 ${task.status} 不能 resume`;
    }
    await this.tasks.transition(task.id, "queued");
    this.enqueue(task.projectName);
    return `已恢复排队任务：${task.id}`;
  }

  async formatStatus(taskId?: string, projectName?: string, telegramUserId?: string): Promise<string> {
    const tasks = taskId
      ? await Promise.all([this.tasks.get(taskId)])
      : projectName
        ? await this.tasks.listRecentForProject(projectName, STATUS_LIST_LIMIT)
        : await this.tasks.listRecent(STATUS_LIST_LIMIT);

    const existing = tasks.filter((task) => task && (!telegramUserId || task.telegramUserId === telegramUserId));
    if (taskId && tasks[0] && existing.length === 0) {
      return "无权限查看这个任务";
    }
    if (existing.length === 0) {
      return "没有任务";
    }

    const title = taskId ? "任务状态" : "任务列表";
    const body = existing
      .map((task, index) =>
        [
          `${index + 1}. ${taskStatusIcon(task.status)} ${task.instruction.replace(/\s+/g, " ").trim()}`,
          `   id: ${task.id}`,
          `   status: ${statusLabel(task.status)}`,
          task.status === "waiting_approval" ? "   处理：点击批准卡片，或发送 /approvals 重新显示" : null,
          task.currentStage ? `   stage: ${task.currentStage.replace(/\s+/g, " ").trim()}` : null
        ]
          .filter(Boolean)
          .join("\n")
      )
      .join("\n");

    return `${title}\n\n${body}`;
  }

  async clearStatus(projectName: string | null | undefined, telegramUserId: string): Promise<string> {
    if (!projectName) {
      return "请先用 /select <project> 选择项目";
    }

    const activeTasks = await this.tasks.listActiveForUserProject({ telegramUserId, projectName });
    if (activeTasks.length > 0) {
      return [
        "当前项目还有运行中的任务，不能清空。",
        "",
        "请先停止这些任务：",
        ...activeTasks.map((task, index) => `${index + 1}. ${task.instruction.replace(/\s+/g, " ").trim()}\n   /stop ${task.id}`)
      ].join("\n");
    }

    const cleared = await this.tasks.clearNonActiveForUserProject({ telegramUserId, projectName });
    await this.sessions.setCurrentTask(telegramUserId, null);
    return cleared > 0 ? `已清空 ${cleared} 个任务` : "没有可清空的任务";
  }

  async hasOpenProjectTasks(projectName: string): Promise<boolean> {
    return this.tasks.hasOpenForProject(projectName);
  }

  async logs(taskId: string, telegramUserId: string): Promise<string> {
    const task = await this.tasks.get(taskId);
    if (!task) return "任务不存在";
    if (task.telegramUserId !== telegramUserId) return "无权限查看这个任务";
    const events = await this.tasks.recentEvents(taskId, 25);
    if (events.length === 0) {
      return "没有日志";
    }
    return events
      .reverse()
      .map((event) => `${event.createdAt.toISOString()} ${event.method}`)
      .join("\n");
  }

  async diff(taskId: string, telegramUserId: string): Promise<string> {
    const task = await this.tasks.get(taskId);
    if (!task) return "任务不存在";
    if (task.telegramUserId !== telegramUserId) return "无权限查看这个任务";
    return task.lastDiff?.trim() ? task.lastDiff : "没有 diff";
  }

  async confirmComplete(taskId: string, telegramUserId: string): Promise<string> {
    const task = await this.tasks.get(taskId);
    if (!task) {
      return "任务不存在";
    }
    if (task.telegramUserId !== telegramUserId) {
      return "无权限确认这个任务";
    }
    if (!task.threadId) {
      return "这个任务没有可清空的上下文";
    }

    const currentThreadId = await this.sessions.getCurrentThread(telegramUserId);
    const sameActiveThread = currentThreadId === task.threadId;
    const confirmedTasks = await this.tasks.confirmCompletedThread({ telegramUserId, threadId: task.threadId });

    for (const confirmedTask of confirmedTasks) {
      if (confirmedTask.finalMessageId) {
        await this.bot.api
          .editMessageReplyMarkup(confirmedTask.telegramChatId, Number(confirmedTask.finalMessageId), {
            reply_markup: undefined
          })
          .catch(() => undefined);
      }
    }

    if (sameActiveThread) {
      const cleared = await this.sessions.clearCurrentThreadForTask({ telegramUserId, threadId: task.threadId, taskId: task.id });
      if (!cleared) {
        return confirmedTasks.length > 1
          ? `已确认完成；同时确认了前面 ${confirmedTasks.length - 1} 个任务。当前上下文已被后续任务使用，未清空`
          : "已确认完成；当前上下文已被后续任务使用，未清空";
      }
      return confirmedTasks.length > 1
        ? `已确认完成，并清空上下文；同时确认了前面 ${confirmedTasks.length - 1} 个任务`
        : "已确认完成，并清空上下文";
    }

    return confirmedTasks.length > 1
      ? `已确认完成；同时确认了前面 ${confirmedTasks.length - 1} 个任务。当前上下文已被后续任务使用，未清空`
      : "已确认完成；当前上下文已被后续任务使用，未清空";
  }
}

function statusLabel(status: TaskStatus): string {
  if (status === "completed") return "complete";
  if (status === "running" || status === "starting" || status === "stopping") return "running";
  if (status === "queued" || status === "held") return "pending";
  if (status === "waiting_approval") return "waiting approval";
  return status;
}
