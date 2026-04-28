import type { Context } from "grammy";
import type { BotDeps } from "./deps.js";
import { telegramChatId, telegramUserId } from "./command-utils.js";

export async function createTaskFromText(ctx: Context, deps: BotDeps, instruction: string): Promise<void> {
  if (!instruction.trim()) {
    await ctx.reply("请输入任务内容");
    return;
  }

  await ctx.reply("👍 Controller 已收到");
  const session = await deps.sessions.get(telegramUserId(ctx));
  if (!session?.currentProject) {
    await ctx.reply("请先用 /select <project> 选择项目");
    return;
  }

  await deps.taskService.createTask({
    telegramUserId: telegramUserId(ctx),
    chatId: telegramChatId(ctx),
    projectName: session.currentProject,
    instruction,
    inputItems: [{ type: "text", text: instruction }]
  });
}
