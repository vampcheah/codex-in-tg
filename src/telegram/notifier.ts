import type { Bot } from "grammy";
import { InlineKeyboard } from "grammy";
import type { ApprovalRow, TaskRow } from "../db/schema.js";
import { isTerminalStatus } from "../core/state-machine.js";
import { buildFinalSummary } from "../utils/summary.js";
import { taskStatusIcon, taskTitle } from "../utils/task-format.js";
import { truncate } from "../utils/text.js";

const TASK_LIST_LIMIT = 5;
const TELEGRAM_MESSAGE_LIMIT = 3900;

export class TelegramNotifier {
  constructor(private readonly bot: Bot) {}

  async taskQueued(task: TaskRow, projectTasks: TaskRow[]): Promise<void> {
    await this.bot.api.sendMessage(task.telegramChatId, formatTaskList("已加入队列", projectTasks));
  }

  async codexAccepted(task: TaskRow): Promise<void> {
    await this.bot.api.sendMessage(task.telegramChatId, "✅ DevAI 已接收");
  }

  async codexStarted(task: TaskRow): Promise<void> {
    await this.bot.api.sendMessage(task.telegramChatId, `🔧 DevAI 开始执行：${taskTitle(task)}`);
  }

  async progress(task: TaskRow, message: string): Promise<void> {
    await this.bot.api.sendMessage(task.telegramChatId, `🔧 ${truncate(message, 900)}`);
  }

  async final(task: TaskRow, title: string): Promise<number> {
    const summary = buildFinalSummary(task.summary, taskTitle(task));
    const lines = buildFinalMessageLines(title, taskTitle(task), summary);

    const keyboard =
      task.status === "completed" && task.threadId
        ? new InlineKeyboard().text("确认完成", `task:confirm:${task.id}`)
        : undefined;
    const chunks = splitMessage(lines.join("\n"));
    let finalMessageId = 0;
    for (const [index, chunk] of chunks.entries()) {
      const isLastChunk = index === chunks.length - 1;
      const message = await this.bot.api.sendMessage(task.telegramChatId, chunk, {
        reply_markup: isLastChunk ? keyboard : undefined
      });
      if (isLastChunk) {
        finalMessageId = message.message_id;
      }
    }

    if (summary.next.length > 0) {
      for (const chunk of splitMessage(["➡️ 后续：", "", ...summary.next].join("\n"))) {
        await this.bot.api.sendMessage(task.telegramChatId, chunk);
      }
    }

    return finalMessageId;
  }

  async error(chatId: string, message: string): Promise<void> {
    await this.bot.api.sendMessage(chatId, `❌ ${truncate(message, 1500)}`);
  }

  async approvalCard(task: TaskRow | null, approval: ApprovalRow, details: ApprovalCardDetails): Promise<number> {
    const keyboard = new InlineKeyboard()
      .text("批准一次", `approval:${approval.id}:accept`)
      .text("拒绝", `approval:${approval.id}:decline`)
      .row()
      .text("停止任务", `approval:${approval.id}:cancel`);

    const chatId = task?.telegramChatId;
    if (!chatId) {
      return 0;
    }

    const message = await this.bot.api.sendMessage(
      chatId,
      [
        "⚠️ 需要批准",
        "",
        `任务：${task.id}`,
        `动作：${details.action}`,
        `原因：${details.reason ?? "-"}`,
        `风险：${details.risk ?? "需要你确认后继续"}`,
        `摘要：${truncate(details.summary ?? "-", 1200)}`
      ].join("\n"),
      { reply_markup: keyboard }
    );
    return message.message_id;
  }
}

function buildFinalMessageLines(
  title: string,
  task: string,
  summary: ReturnType<typeof buildFinalSummary>
): string[] {
  const lines = [`${title}：${task}`];
  if (summary.body) {
    lines.push("", "🛠 处理内容：", "", ...summary.body.split("\n"));
  }

  return lines;
}

function splitMessage(message: string): string[] {
  if (message.length <= TELEGRAM_MESSAGE_LIMIT) {
    return [message];
  }

  const chunks: string[] = [];
  let current = "";
  for (const line of message.split("\n")) {
    const candidate = current ? `${current}\n${line}` : line;
    if (candidate.length <= TELEGRAM_MESSAGE_LIMIT) {
      current = candidate;
      continue;
    }
    if (current) {
      chunks.push(current);
      current = "";
    }
    if (line.length <= TELEGRAM_MESSAGE_LIMIT) {
      current = line;
      continue;
    }
    for (let index = 0; index < line.length; index += TELEGRAM_MESSAGE_LIMIT) {
      chunks.push(line.slice(index, index + TELEGRAM_MESSAGE_LIMIT));
    }
  }
  if (current) {
    chunks.push(current);
  }
  return chunks.length > 0 ? chunks : [message];
}

export function formatTaskList(title: string, tasks: TaskRow[]): string {
  const activeTasks = tasks.filter((task) => !isTerminalStatus(task.status));
  if (activeTasks.length === 0) {
    return `${title}\n\n任务列表：空`;
  }

  return [
    title,
    "",
    "任务列表：",
    ...activeTasks
      .slice(0, TASK_LIST_LIMIT)
      .map((task, index) => `${index + 1}. ${taskStatusIcon(task.status)} ${taskTitle(task)}`)
  ].join("\n");
}

export interface ApprovalCardDetails {
  action: string;
  reason: string | null;
  risk: string | null;
  summary: string | null;
}
