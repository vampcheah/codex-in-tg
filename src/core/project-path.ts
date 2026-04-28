import { promises as fs } from "node:fs";
import path from "node:path";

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

export function isValidProjectName(name: string): boolean {
  return /^[a-zA-Z0-9_-]{1,80}$/.test(name);
}
