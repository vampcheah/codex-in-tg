import { promises as fs } from "node:fs";
import path from "node:path";
import type { ProjectConfig } from "../types.js";

export async function resolveProjectPath(rawPath: string, workspaceRoot: string): Promise<string> {
  const candidate = path.isAbsolute(rawPath) ? rawPath : path.join(workspaceRoot, rawPath);
  const resolved = await fs.realpath(candidate);
  const stat = await fs.stat(resolved);
  if (!stat.isDirectory()) {
    throw new Error("项目路径必须是目录");
  }

  const relative = path.relative(workspaceRoot, resolved);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("项目路径必须在 WORKSPACE_ROOT 内");
  }

  return resolved;
}

export async function createProjectPath(name: string, workspaceRoot: string): Promise<string> {
  if (!isWorkspaceProjectName(name)) {
    throw new Error("项目名必须是 3 位数字_名字，例如 017_codex_in_tg");
  }
  await fs.mkdir(path.join(workspaceRoot, name), { recursive: true });
  return resolveProjectPath(name, workspaceRoot);
}

export async function discoverWorkspaceProjects(workspaceRoot: string): Promise<ProjectConfig[]> {
  const entries = await fs.readdir(workspaceRoot, { withFileTypes: true });
  const names = entries
    .filter((entry) => entry.isDirectory() && isWorkspaceProjectName(entry.name))
    .map((entry) => entry.name)
    .sort();

  return Promise.all(
    names.map(async (name) => ({
      name,
      path: await resolveProjectPath(name, workspaceRoot)
    }))
  );
}

export function matchingWorkspaceProjects(projects: ProjectConfig[], selector: string): ProjectConfig[] {
  return /^\d{3}$/.test(selector)
    ? projects.filter((project) => project.name.startsWith(`${selector}_`))
    : projects.filter((project) => project.name === selector);
}

export function isValidProjectName(name: string): boolean {
  return /^[a-zA-Z0-9_-]{1,80}$/.test(name);
}

export function isWorkspaceProjectName(name: string): boolean {
  return /^\d{3}_.+$/.test(name) && isValidProjectName(name);
}
