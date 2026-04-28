import { describe, expect, it } from "vitest";
import { buildFinalSummary, cleanSummaryText } from "../src/utils/summary.js";

describe("final summary formatting", () => {
  it("keeps readable list and paragraph spacing", () => {
    expect(cleanSummaryText("结果：\n已完成：\n1. 第一项 2. 第二项\n\n这是第一段。\n\n这是第二段。")).toBe(
      "1. 第一项\n2. 第二项\n\n这是第一段。\n\n这是第二段。"
    );
  });

  it("does not force the body into bullet points", () => {
    expect(
      buildFinalSummary("处理内容：\n这是一个段落。\n\n- 已经分开的条目\n- 另一个条目", "fallback")
    ).toEqual({
      body: "这是一个段落。\n\n- 已经分开的条目\n- 另一个条目",
      next: []
    });
  });

  it("splits an explicit next section without changing its formatting", () => {
    expect(buildFinalSummary("修复了问题。\n\n后续：\n确认线上配置\n保留观察", "fallback")).toEqual({
      body: "修复了问题。",
      next: ["确认线上配置", "保留观察"]
    });
  });
});
