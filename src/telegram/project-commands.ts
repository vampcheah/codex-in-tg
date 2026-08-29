import { InlineKeyboard, type Context } from "grammy";
import {
  createProjectPath,
  discoverWorkspaceProjects,
  isWorkspaceProjectName,
  matchingWorkspaceProjects,
  resolveProjectPath
} from "../core/project-path.js";
import type { BotDeps } from "./deps.js";
import { telegramChatId, telegramUserId } from "./command-utils.js";

export async function replyProjectsList(ctx: Context, deps: BotDeps): Promise<void> {
  const configuredProjects = await syncWorkspaceProjects(deps);
  if (configuredProjects.length === 0) {
    await ctx.reply("WORKSPACE_ROOT 下没有符合 3位数字_名字 格式的项目目录");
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
    await ctx.reply("项目会从 WORKSPACE_ROOT 自动发现；请在主机上移动或重命名目录，机器人不会删除代码");
    return;
  }

  await ctx.reply(
    ["未知项目指令。", "用法：", "/projects list", "/projects add <NNN_name> [path]"].join("\n")
  );
}

export async function selectProject(ctx: Context, deps: BotDeps, projectName: string): Promise<void> {
  const matches = matchingWorkspaceProjects(await syncWorkspaceProjects(deps), projectName);
  if (matches.length === 0) {
    await ctx.reply(`未知项目：${projectName}`);
    return;
  }
  if (matches.length > 1) {
    await ctx.reply(`项目编号不唯一：\n${matches.map((project) => `- ${project.name}`).join("\n")}`);
    return;
  }
  const project = matches[0]!;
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
  if (!name) {
    await ctx.reply("用法：/projects add <NNN_name> [path]");
    return;
  }
  if (!isWorkspaceProjectName(name)) {
    await ctx.reply("项目名必须是 3 位数字_名字，例如 017_codex_in_tg");
    return;
  }

  const existing = deps.projects.get(name);
  let resolvedPath: string;
  try {
    resolvedPath = rawPath
      ? await resolveProjectPath(rawPath, deps.workspaceRoot)
      : existing?.path ?? (await createProjectPath(name, deps.workspaceRoot));
  } catch (error) {
    await ctx.reply(`添加失败：${error instanceof Error ? error.message : String(error)}`);
    return;
  }

  await deps.projectRepository.upsert({ name, path: resolvedPath });
  deps.projects.upsert({ name, path: resolvedPath });
  await deps.sessions.setCurrentProject(telegramUserId(ctx), telegramChatId(ctx), name);
  await ctx.reply(existing ? `✅ 已更新并选择项目：${name}` : `✅ 已添加并选择项目：${name}`);
}

async function syncWorkspaceProjects(deps: BotDeps) {
  const projects = await discoverWorkspaceProjects(deps.workspaceRoot);
  await deps.projectRepository.upsertAll(projects);
  for (const project of projects) {
    deps.projects.upsert(project);
  }
  return projects;
}
