import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isValidProjectName, resolveProjectPath } from "../src/core/project-path.js";

describe("project path helpers", () => {
  const tempRoots: string[] = [];

  afterEach(() => {
    for (const root of tempRoots.splice(0)) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("resolves relative project paths inside the workspace root", async () => {
    const workspaceRoot = createTempWorkspace();
    const projectPath = path.join(workspaceRoot, "demo");
    mkdirSync(projectPath);

    await expect(resolveProjectPath("demo", workspaceRoot)).resolves.toBe(projectPath);
  });

  it("rejects paths outside the workspace root", async () => {
    const workspaceRoot = createTempWorkspace();
    const outsideRoot = createTempWorkspace();

    await expect(resolveProjectPath(outsideRoot, workspaceRoot)).rejects.toThrow("WORKSPACE_ROOT");
  });

  it("validates project names for command and config usage", () => {
    expect(isValidProjectName("demo_project-1")).toBe(true);
    expect(isValidProjectName("bad/name")).toBe(false);
    expect(isValidProjectName("")).toBe(false);
  });

  function createTempWorkspace(): string {
    const root = mkdtempSync(path.join(tmpdir(), "remote-codex-project-"));
    tempRoots.push(root);
    return root;
  }
});
