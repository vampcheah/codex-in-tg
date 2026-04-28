import "dotenv/config";
import { realpathSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { isValidProjectName } from "./core/project-path.js";
import type { ProjectConfig } from "./types.js";

const envSchema = z.object({
  TELEGRAM_BOT_TOKEN: z.string().min(1),
  TELEGRAM_ALLOWED_USER_IDS: z.string().min(1),
  WORKSPACE_ROOT: z.string().default(process.cwd()),
  DATABASE_URL: z.string().url(),
  CODEX_BIN: z.string().default("codex"),
  APP_SERVER_LISTEN: z.string().default("stdio://"),
  PROJECTS: z.string().min(1),
  PROGRESS_THROTTLE_SECONDS: z.coerce.number().int().min(10).max(300).default(45)
});

export interface AppConfig {
  telegramBotToken: string;
  allowedUserIds: Set<number>;
  workspaceRoot: string;
  databaseUrl: string;
  codexBin: string;
  appServerListen: string;
  projects: ProjectConfig[];
  progressThrottleMs: number;
}

export function loadConfig(): AppConfig {
  return parseConfig(process.env);
}

export function parseConfig(env: NodeJS.ProcessEnv): AppConfig {
  const parsed = envSchema.parse(env);
  const workspaceRoot = realpathSync(parsed.WORKSPACE_ROOT);
  const projects = parseProjects(parsed.PROJECTS, workspaceRoot);
  const allowedUserIds = parseAllowedUserIds(parsed.TELEGRAM_ALLOWED_USER_IDS);

  return {
    telegramBotToken: parsed.TELEGRAM_BOT_TOKEN,
    allowedUserIds,
    workspaceRoot,
    databaseUrl: parsed.DATABASE_URL,
    codexBin: parsed.CODEX_BIN,
    appServerListen: parsed.APP_SERVER_LISTEN,
    projects,
    progressThrottleMs: parsed.PROGRESS_THROTTLE_SECONDS * 1000
  };
}

function parseProjects(raw: string, workspaceRoot: string): ProjectConfig[] {
  const projects = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const separator = entry.indexOf(":");
      const name = separator === -1 ? "" : entry.slice(0, separator).trim();
      const projectPath = separator === -1 ? "" : entry.slice(separator + 1).trim();
      if (!name || !projectPath) {
        throw new Error(`Invalid PROJECTS entry: ${entry}`);
      }
      if (!isValidProjectName(name)) {
        throw new Error(`Invalid project name in PROJECTS: ${name}`);
      }

      const resolved = realpathSync(path.resolve(projectPath));
      const relative = path.relative(workspaceRoot, resolved);
      if (relative.startsWith("..") || path.isAbsolute(relative)) {
        throw new Error(`Project path is outside WORKSPACE_ROOT: ${resolved}`);
      }

      return { name, path: resolved };
    });

  if (projects.length === 0) {
    throw new Error("At least one project must be configured");
  }

  return projects;
}

function parseAllowedUserIds(raw: string): Set<number> {
  const tokens = raw
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);

  if (tokens.length === 0) {
    throw new Error("TELEGRAM_ALLOWED_USER_IDS must contain at least one Telegram user id");
  }

  const ids = tokens.map((token) => {
    const id = Number(token);
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new Error(`Invalid Telegram user id in TELEGRAM_ALLOWED_USER_IDS: ${token}`);
    }
    return id;
  });

  return new Set(ids);
}
