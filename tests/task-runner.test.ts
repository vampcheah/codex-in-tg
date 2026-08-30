import { describe, expect, it } from "vitest";
import { buildTurnInput, TaskRunner } from "../src/controller/task-runner.js";

describe("task runner input mapping", () => {
  it("maps text and local images to app-server user input", () => {
    expect(
      buildTurnInput({
        instruction: "分析这张图",
        inputItems: [
          { type: "text", text: "分析这张图" },
          { type: "localImage", path: "/tmp/example.png", mimeType: "image/png" }
        ]
      })
    ).toEqual([
      { type: "text", text: "分析这张图", text_elements: [] },
      { type: "localImage", path: "/tmp/example.png" }
    ]);
  });

  it("falls back to instruction for old queued tasks without stored input items", () => {
    expect(buildTurnInput({ instruction: "继续任务", inputItems: [] })).toEqual([
      { type: "text", text: "继续任务", text_elements: [] }
    ]);
  });
});

describe("force clearing tasks", () => {
  it("stops queued and active tasks even when turn interrupt fails", async () => {
    const rows = new Map([
      ["queued", { id: "queued", status: "queued", projectName: "017_app", threadId: null, turnId: null }],
      ["active", { id: "active", status: "waiting_approval", projectName: "017_app", threadId: "thread", turnId: "turn" }]
    ]);
    const tasks = {
      listOpenForUserProject: async () => [...rows.values()],
      get: async (id: string) => rows.get(id) ?? null,
      transition: async (id: string, status: string) => {
        const row = { ...rows.get(id)!, status };
        rows.set(id, row);
        return row;
      }
    };
    let clearedThread = false;
    const runner = new TaskRunner(
      {} as never,
      tasks as never,
      { clearCurrentThreadIfMatches: async () => (clearedThread = true) } as never,
      {
        turnInterrupt: async () => {
          throw new Error("offline");
        }
      } as never,
      {} as never,
      0
    );

    await expect(runner.forceStopProjectTasks("user", "017_app")).resolves.toBe(2);
    expect([...rows.values()].map((task) => task.status)).toEqual(["stopped", "stopped"]);
    expect(clearedThread).toBe(true);
  });
});
