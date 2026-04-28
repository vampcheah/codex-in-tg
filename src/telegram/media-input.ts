import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { Context } from "grammy";
import type { TaskInputItem } from "../types.js";
import { telegramChatId, telegramUserId } from "./command-utils.js";
import type { BotDeps } from "./deps.js";

const MEDIA_GROUP_DELAY_MS = 1_200;

export interface TelegramInputFile {
  fileId: string;
  mimeType: string;
  fileName?: string | null;
}

interface PendingMediaGroup {
  ctx: Context;
  files: TelegramInputFile[];
  caption: string;
  timer: NodeJS.Timeout;
}

export function createMediaGroupStore(): Map<string, PendingMediaGroup> {
  return new Map();
}

export async function createTaskFromTelegramFilesOrGroup(
  ctx: Context,
  deps: BotDeps,
  token: string,
  mediaGroups: Map<string, PendingMediaGroup>,
  files: TelegramInputFile[]
): Promise<void> {
  const mediaGroupId = ctx.message?.media_group_id;
  if (!mediaGroupId) {
    await createTaskFromTelegramFiles(ctx, deps, token, files);
    return;
  }

  const key = `${telegramChatId(ctx)}:${mediaGroupId}`;
  const existing = mediaGroups.get(key);
  if (existing) {
    existing.files.push(...files);
    if (ctx.message?.caption) {
      existing.caption = ctx.message.caption;
    }
    clearTimeout(existing.timer);
    existing.timer = setTimeout(() => {
      mediaGroups.delete(key);
      void createTaskFromTelegramFiles(existing.ctx, deps, token, existing.files, existing.caption).catch(() => undefined);
    }, MEDIA_GROUP_DELAY_MS);
    return;
  }

  const pending: PendingMediaGroup = {
    ctx,
    files: [...files],
    caption: ctx.message?.caption ?? "",
    timer: setTimeout(() => {
      mediaGroups.delete(key);
      void createTaskFromTelegramFiles(ctx, deps, token, pending.files, pending.caption).catch(() => undefined);
    }, MEDIA_GROUP_DELAY_MS)
  };
  mediaGroups.set(key, pending);
}

async function createTaskFromTelegramFiles(
  ctx: Context,
  deps: BotDeps,
  token: string,
  files: TelegramInputFile[],
  caption = ctx.message?.caption ?? ""
): Promise<void> {
  const parsedCaption = parseMediaCaption(caption);
  if (!parsedCaption.shouldCreate) {
    return;
  }

  const session = await deps.sessions.get(telegramUserId(ctx));
  if (!session?.currentProject) {
    await ctx.reply("请先用 /select <project> 选择项目");
    return;
  }

  const project = deps.projects.get(session.currentProject);
  if (!project) {
    await ctx.reply(`未知项目：${session.currentProject}`);
    return;
  }

  await ctx.reply("👍 Controller 已收到，正在下载图片");

  try {
    const imageItems = await Promise.all(files.map((file) => downloadTelegramImage(ctx, token, project.path, file)));
    const inputItems: TaskInputItem[] = [{ type: "text", text: parsedCaption.instruction }, ...imageItems];

    await deps.taskService.createTask({
      telegramUserId: telegramUserId(ctx),
      chatId: telegramChatId(ctx),
      projectName: session.currentProject,
      instruction: parsedCaption.instruction,
      inputItems
    });
  } catch (error) {
    await ctx.reply(`图片下载失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

async function downloadTelegramImage(
  ctx: Context,
  token: string,
  projectPath: string,
  inputFile: TelegramInputFile
): Promise<TaskInputItem> {
  const telegramFile = await ctx.api.getFile(inputFile.fileId);
  if (!telegramFile.file_path) {
    throw new Error("Telegram 没有返回 file_path");
  }

  const url = `https://api.telegram.org/file/bot${token}/${encodeTelegramFilePath(telegramFile.file_path)}`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Telegram 文件下载返回 ${response.status}`);
  }

  const uploadDir = path.join(projectPath, ".remote-codex", "uploads", new Date().toISOString().slice(0, 10));
  await fs.mkdir(uploadDir, { recursive: true });

  const fileName = `${randomUUID()}${fileExtension(inputFile, telegramFile.file_path)}`;
  const localPath = path.join(uploadDir, fileName);
  const buffer = Buffer.from(await response.arrayBuffer());
  await fs.writeFile(localPath, buffer, { flag: "wx" });

  return {
    type: "localImage",
    path: localPath,
    mimeType: inputFile.mimeType,
    fileName: inputFile.fileName ?? path.basename(telegramFile.file_path)
  };
}

function parseMediaCaption(caption: string): { shouldCreate: boolean; instruction: string } {
  const text = caption.trim();
  if (!text) {
    return { shouldCreate: true, instruction: "请根据这张图片完成任务。" };
  }
  if (text === "/new" || text.startsWith("/new ")) {
    const instruction = text.slice(4).trim();
    return { shouldCreate: true, instruction: instruction || "请根据这张图片完成任务。" };
  }
  if (text.startsWith("/")) {
    return { shouldCreate: false, instruction: "" };
  }
  return { shouldCreate: true, instruction: text };
}

function encodeTelegramFilePath(filePath: string): string {
  return filePath.split("/").map(encodeURIComponent).join("/");
}

function fileExtension(inputFile: TelegramInputFile, telegramFilePath: string): string {
  const fromName = inputFile.fileName ? path.extname(inputFile.fileName) : "";
  if (isSafeExtension(fromName)) {
    return fromName.toLowerCase();
  }

  const fromTelegramPath = path.extname(telegramFilePath);
  if (isSafeExtension(fromTelegramPath)) {
    return fromTelegramPath.toLowerCase();
  }

  if (inputFile.mimeType === "image/png") return ".png";
  if (inputFile.mimeType === "image/webp") return ".webp";
  if (inputFile.mimeType === "image/gif") return ".gif";
  return ".jpg";
}

function isSafeExtension(extension: string): boolean {
  return /^\.[a-zA-Z0-9]{1,8}$/.test(extension);
}
