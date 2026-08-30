import { Bot, type Context } from "grammy";
import { truncate } from "../utils/text.js";
import { commandPayload, telegramChatId, telegramUserId } from "./command-utils.js";
import type { BotDeps } from "./deps.js";
import { createMediaGroupStore, createTaskFromTelegramFilesOrGroup } from "./media-input.js";
import { handleProjectSelectCallback, handleProjectsCommand, replyProjectsList, selectProject } from "./project-commands.js";
import { createTaskFromText } from "./task-input.js";

export type { BotDeps } from "./deps.js";

export function createTelegramBot(token: string, deps: BotDeps): Bot {
  const bot = new Bot(token);
  const mediaGroups = createMediaGroupStore();

  bot.use(async (ctx, next) => {
    const userId = ctx.from?.id;
    if (!userId || !deps.allowedUserIds.has(userId)) {
      await ctx.reply("无权限");
      return;
    }
    await next();
  });

  bot.command("start", async (ctx) => {
    await ctx.reply("DevAI 已在线。发送 /help 查看可用指令。");
  });

  bot.command("help", async (ctx) => {
    await ctx.reply(helpText());
  });

  bot.command("projects", async (ctx) => {
    const payload = commandPayload(ctx);
    if (payload) {
      await handleProjectsCommand(ctx, deps, payload);
      return;
    }

    await replyProjectsList(ctx, deps);
  });

  bot.command("select", async (ctx) => {
    const projectName = commandPayload(ctx);
    if (!projectName) {
      await ctx.reply("用法：/select <NNN|project>");
      return;
    }
    await selectProject(ctx, deps, projectName);
  });

  bot.command("current", async (ctx) => {
    const session = await deps.sessions.get(telegramUserId(ctx));
    await ctx.reply(session?.currentProject ? `当前项目：${session.currentProject}` : "未选择项目");
  });

  bot.command("exit", async (ctx) => {
    await deps.sessions.setCurrentProject(telegramUserId(ctx), telegramChatId(ctx), null);
    await ctx.reply("已退出当前项目上下文");
  });

  bot.command("new", async (ctx) => {
    await createTaskFromText(ctx, deps, commandPayload(ctx));
  });

  bot.command("status", async (ctx) => {
    const taskId = commandPayload(ctx);
    const session = await deps.sessions.get(telegramUserId(ctx));
    if (taskId === "clear") {
      await ctx.reply(await deps.taskService.clearStatus(session?.currentProject, telegramUserId(ctx)));
      return;
    }
    await ctx.reply(await deps.taskService.formatStatus(taskId || undefined, session?.currentProject ?? undefined, telegramUserId(ctx)));
  });

  bot.command("pause", async (ctx) => {
    await replyTaskCommand(ctx, commandPayload(ctx), "用法：/pause <task_id>", (taskId) =>
      deps.taskService.pause(taskId, telegramUserId(ctx))
    );
  });

  bot.command("resume", async (ctx) => {
    await replyTaskCommand(ctx, commandPayload(ctx), "用法：/resume <task_id>", (taskId) =>
      deps.taskService.resume(taskId, telegramUserId(ctx))
    );
  });

  bot.command("stop", async (ctx) => {
    await replyTaskCommand(ctx, commandPayload(ctx), "用法：/stop <task_id>", (taskId) =>
      deps.taskRunner.stopTask(taskId, telegramUserId(ctx))
    );
  });

  bot.command("clear", async (ctx) => {
    const userId = telegramUserId(ctx);
    const session = await deps.sessions.get(userId);
    if (!session?.currentProject) {
      await ctx.reply("请先用 /select <三位编号> 选择项目");
      return;
    }
    const input = { telegramUserId: userId, projectName: session.currentProject };
    await deps.approvalManager.cancelPendingApprovals(input);
    const stopped = await deps.taskRunner.forceStopProjectTasks(userId, session.currentProject);
    const cleared = await deps.taskService.clearStatus(session.currentProject, userId);
    await deps.sessions.setCurrentThread(userId, null);
    await ctx.reply(stopped > 0 ? `已强制停止 ${stopped} 个任务。${cleared}` : cleared);
  });

  bot.command("logs", async (ctx) => {
    await replyTaskCommand(ctx, commandPayload(ctx), "用法：/logs <task_id>", async (taskId) =>
      truncate(await deps.taskService.logs(taskId, telegramUserId(ctx)), 3900)
    );
  });

  bot.command("diff", async (ctx) => {
    await replyTaskCommand(ctx, commandPayload(ctx), "用法：/diff <task_id>", async (taskId) =>
      truncate(await deps.taskService.diff(taskId, telegramUserId(ctx)), 3900)
    );
  });

  bot.command("approvals", async (ctx) => {
    const session = await deps.sessions.get(telegramUserId(ctx));
    const result = await deps.approvalManager.resendPendingApprovals({
      telegramUserId: telegramUserId(ctx),
      projectName: session?.currentProject ?? null
    });
    await ctx.reply(result);
  });

  bot.callbackQuery(/^approval:([^:]+):(accept|decline|cancel)$/, async (ctx) => {
    const [, approvalId, action] = ctx.match;
    const result = await deps.approvalManager.resolveApproval(
      approvalId,
      action as "accept" | "decline" | "cancel",
      telegramUserId(ctx)
    );
    await ctx.answerCallbackQuery({ text: result });
    await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => undefined);
    await ctx.reply(`✅ ${result}`);
  });

  bot.callbackQuery(/^project:select:(.+)$/, async (ctx) => {
    await handleProjectSelectCallback(ctx, deps, ctx.match[1]);
  });

  bot.callbackQuery(/^task:confirm:([^:]+)$/, async (ctx) => {
    const result = await deps.taskService.confirmComplete(ctx.match[1], telegramUserId(ctx));
    await ctx.answerCallbackQuery({ text: result });
    await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => undefined);
    await ctx.reply(`✅ ${result}`);
  });

  bot.on("message:text", async (ctx) => {
    const text = ctx.message.text.trim();
    if (!text.startsWith("/")) {
      await createTaskFromText(ctx, deps, text);
    }
  });

  bot.on("message:photo", async (ctx) => {
    const photo = ctx.message.photo.at(-1);
    if (!photo) {
      await ctx.reply("没有找到图片");
      return;
    }
    await createTaskFromTelegramFilesOrGroup(ctx, deps, token, mediaGroups, [
      { fileId: photo.file_id, mimeType: "image/jpeg" }
    ]);
  });

  bot.on("message:document", async (ctx) => {
    const document = ctx.message.document;
    if (!document.mime_type?.startsWith("image/")) {
      await ctx.reply("目前只支持 Telegram 图片或 image/* 文件");
      return;
    }
    await createTaskFromTelegramFilesOrGroup(ctx, deps, token, mediaGroups, [
      {
        fileId: document.file_id,
        mimeType: document.mime_type,
        fileName: document.file_name ?? null
      }
    ]);
  });

  return bot;
}

async function replyTaskCommand(
  ctx: Context,
  taskId: string,
  usage: string,
  action: (taskId: string) => Promise<string>
): Promise<void> {
  if (!taskId) {
    await ctx.reply(usage);
    return;
  }
  await ctx.reply(await action(taskId));
}

function helpText(): string {
  return [
    "DevAI 指令：",
    "",
    "/projects - 扫描并显示 WORKSPACE_ROOT 下的 NNN_name 项目",
    "/projects list - 扫描并显示项目按钮列表",
    "/projects add <NNN_name> [path] - 添加并选择项目；省略 path 时创建目录",
    "/select <NNN|project> - 按三位编号或完整名称选择项目",
    "/current - 查看当前项目",
    "/exit - 退出当前项目上下文",
    "",
    "直接发送文字 - 在当前项目创建任务",
    "发送图片/图片文件 - 创建带图片的任务",
    "",
    "/status - 查看最近 5 个任务",
    "/status <task_id> - 查看指定任务",
    "/status clear - 清空当前项目的任务列表",
    "/approvals - 重新显示等待批准的卡片",
    "",
    "/pause <task_id> - 暂停排队任务",
    "/resume <task_id> - 恢复排队任务",
    "/stop <task_id> - 停止任务",
    "/clear - 强制停止并清空当前项目的全部任务",
    "/logs <task_id> - 查看任务事件",
    "/diff <task_id> - 查看任务 diff"
  ].join("\n");
}
