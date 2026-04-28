import { describe, expect, it } from "vitest";
import { buildTurnInput } from "../src/controller/task-runner.js";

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
