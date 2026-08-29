import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.js";

describe("config parsing", () => {
  const tempRoots: string[] = [];

  afterEach(() => {
    for (const root of tempRoots.splice(0)) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("parses projects and allowed Telegram users", () => {
    const workspaceRoot = createTempWorkspace();
    const projectPath = path.join(workspaceRoot, "demo");
    mkdirSync(projectPath);

    const config = parseConfig({
      TELEGRAM_BOT_TOKEN: "token",
      TELEGRAM_ALLOWED_USER_IDS: "123, 456",
      WORKSPACE_ROOT: workspaceRoot,
      DATABASE_URL: "postgres://postgres:postgres@localhost:5432/remote_codex_telegram",
      PROJECTS: `demo:${projectPath}`
    });

    expect(config.allowedUserIds).toEqual(new Set([123, 456]));
    expect(config.projects).toEqual([{ name: "demo", path: projectPath }]);
  });

  it("preserves colons inside project paths", () => {
    const workspaceRoot = createTempWorkspace();
    const projectPath = path.join(workspaceRoot, "demo:with-colon");
    mkdirSync(projectPath);

    const config = parseConfig({
      TELEGRAM_BOT_TOKEN: "token",
      TELEGRAM_ALLOWED_USER_IDS: "123",
      WORKSPACE_ROOT: workspaceRoot,
      DATABASE_URL: "postgres://postgres:postgres@localhost:5432/remote_codex_telegram",
      PROJECTS: `demo:${projectPath}`
    });

    expect(config.projects[0]?.path).toBe(projectPath);
  });

  it("allows projects to be managed entirely from Telegram", () => {
    const workspaceRoot = createTempWorkspace();

    const config = parseConfig({
      TELEGRAM_BOT_TOKEN: "token",
      TELEGRAM_ALLOWED_USER_IDS: "123",
      WORKSPACE_ROOT: workspaceRoot,
      DATABASE_URL: "postgres://postgres:postgres@localhost:5432/remote_codex_telegram"
    });

    expect(config.projects).toEqual([]);
  });

  it("rejects malformed Telegram user ids", () => {
    const workspaceRoot = createTempWorkspace();
    const projectPath = path.join(workspaceRoot, "demo");
    mkdirSync(projectPath);

    expect(() =>
      parseConfig({
        TELEGRAM_BOT_TOKEN: "token",
        TELEGRAM_ALLOWED_USER_IDS: "123,abc",
        WORKSPACE_ROOT: workspaceRoot,
        DATABASE_URL: "postgres://postgres:postgres@localhost:5432/remote_codex_telegram",
        PROJECTS: `demo:${projectPath}`
      })
    ).toThrow("Invalid Telegram user id");
  });

  function createTempWorkspace(): string {
    const root = mkdtempSync(path.join(tmpdir(), "remote-codex-config-"));
    tempRoots.push(root);
    return root;
  }
});
