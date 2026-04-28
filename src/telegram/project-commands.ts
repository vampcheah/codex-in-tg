import { InlineKeyboard, type Context } from "grammy";
import { isValidProjectName, resolveProjectPath } from "../core/project-path.js";
import type { BotDeps } from "./deps.js";
import { telegramChatId, telegramUserId } from "./command-utils.js";

export async function replyProjectsList(ctx: Context, deps: BotDeps): Promise<void> {
  const configuredProjects = deps.projects.list();
  if (configuredProjects.length === 0) {
    await ctx.reply("没有配置项目");
    return;
  }

  const keyboard = new InlineKeyboard();
  for (const project of configuredProjects) {
    keyboard.text(project.name, `project:select:${project.name}`).row();
  }

  const lines = configuredProjects.map((project) => `- ${project.name}`);
  await ctx.reply(`请选择项目：\n\n${lines.join("\n")}`, { reply_markup: keyboard });
}

export async function handleProjectsCommand(ctx: Context, deps: BotDeps, payload: string): Promise<void> {
  const [action = "", ...rest] = payload.split(/\s+/);
  if (action === "list") {
    await replyProjectsList(ctx, deps);
    return;
  }

  if (action === "add") {
    await addProject(ctx, deps, rest);
    return;
  }

  if (action === "remove") {
    await removeProject(ctx, deps, rest[0] ?? "");
    return;
  }

  await ctx.reply(["未知项目指令。", "用法：", "/projects list", "/projects add <name> <path>", "/projects remove <name>"].join("\n"));
}

export async function selectProject(ctx: Context, deps: BotDeps, projectName: string): Promise<void> {
  const project = deps.projects.get(projectName);
  if (!project) {
    await ctx.reply(`未知项目：${projectName}`);
    return;
  }
  await deps.sessions.setCurrentProject(telegramUserId(ctx), telegramChatId(ctx), project.name);
  await ctx.reply(`当前项目：${project.name}`);
}

export async function handleProjectSelectCallback(ctx: Context, deps: BotDeps, projectName: string): Promise<void> {
  const project = deps.projects.get(projectName);
  if (!project) {
    await ctx.answerCallbackQuery({ text: "项目不存在", show_alert: true });
    return;
  }

  await deps.sessions.setCurrentProject(telegramUserId(ctx), telegramChatId(ctx), project.name);
  await ctx.answerCallbackQuery({ text: `已选择 ${project.name}` });
  await ctx.editMessageText(`当前项目：${project.name}`).catch(async () => {
    await ctx.reply(`当前项目：${project.name}`);
  });
}

async function addProject(ctx: Context, deps: BotDeps, args: string[]): Promise<void> {
  const name = args[0] ?? "";
  const rawPath = args.slice(1).join(" ");
  if (!name || !rawPath) {
    await ctx.reply("用法：/projects add <name> <path>");
    return;
  }
  if (!isValidProjectName(name)) {
    await ctx.reply("项目名只允许字母、数字、下划线和横线");
    return;
  }

  const existing = deps.projects.get(name);
  let resolvedPath: string;
  try {
    resolvedPath = await resolveProjectPath(rawPath, deps.workspaceRoot);
  } catch (error) {
    await ctx.reply(`添加失败：${error instanceof Error ? error.message : String(error)}`);
    return;
  }

  await deps.projectRepository.upsert({ name, path: resolvedPath });
  deps.projects.upsert({ name, path: resolvedPath });
  await ctx.reply(existing ? `✅ 已更新项目：${name}` : `✅ 已添加项目：${name}`);
}

async function removeProject(ctx: Context, deps: BotDeps, name: string): Promise<void> {
  if (!name) {
    await ctx.reply("用法：/projects remove <name>");
    return;
  }
  if (!deps.projects.get(name)) {
    await ctx.reply(`未知项目：${name}`);
    return;
  }
  if (await deps.taskService.hasOpenProjectTasks(name)) {
    await ctx.reply(`项目还有排队或运行中的任务，不能移除：${name}`);
    return;
  }

  await deps.projectRepository.delete(name);
  deps.projects.remove(name);
  await deps.sessions.clearProjectForAll(name);
  await ctx.reply(`✅ 已移除项目：${name}`);
}
