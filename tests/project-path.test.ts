import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createProjectPath,
  discoverWorkspaceProjects,
  isValidProjectName,
  isWorkspaceProjectName,
  matchingWorkspaceProjects,
  resolveProjectPath
} from "../src/core/project-path.js";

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

  it("creates a named project inside the workspace root", async () => {
    const workspaceRoot = createTempWorkspace();
    const projectPath = path.join(workspaceRoot, "050_new_project");

    await expect(createProjectPath("050_new_project", workspaceRoot)).resolves.toBe(projectPath);
    await expect(createProjectPath("../outside", workspaceRoot)).rejects.toThrow("项目名");
  });

  it("discovers numbered projects and matches their three-digit selector", async () => {
    const workspaceRoot = createTempWorkspace();
    mkdirSync(path.join(workspaceRoot, "017_codex_in_tg"));
    mkdirSync(path.join(workspaceRoot, "040_one_meerkat"));
    mkdirSync(path.join(workspaceRoot, "notes"));

    const projects = await discoverWorkspaceProjects(workspaceRoot);

    expect(projects.map((project) => project.name)).toEqual(["017_codex_in_tg", "040_one_meerkat"]);
    expect(matchingWorkspaceProjects(projects, "040").map((project) => project.name)).toEqual(["040_one_meerkat"]);
    expect(matchingWorkspaceProjects(projects, "017_codex_in_tg").map((project) => project.name)).toEqual([
      "017_codex_in_tg"
    ]);
  });

  it("validates project names for command and config usage", () => {
    expect(isValidProjectName("demo_project-1")).toBe(true);
    expect(isValidProjectName("bad/name")).toBe(false);
    expect(isValidProjectName("")).toBe(false);
    expect(isWorkspaceProjectName("017_codex_in_tg")).toBe(true);
    expect(isWorkspaceProjectName("17_codex_in_tg")).toBe(false);
  });

  function createTempWorkspace(): string {
    const root = mkdtempSync(path.join(tmpdir(), "remote-codex-project-"));
    tempRoots.push(root);
    return root;
  }
});
