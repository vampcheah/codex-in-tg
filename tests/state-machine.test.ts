import { describe, expect, it } from "vitest";
import { canTransition, isActiveStatus, isTerminalStatus } from "../src/core/state-machine.js";

describe("task state machine", () => {
  it("supports queued-only pause and resume", () => {
    expect(canTransition("queued", "held")).toBe(true);
    expect(canTransition("held", "queued")).toBe(true);
    expect(canTransition("running", "held")).toBe(false);
    expect(canTransition("waiting_approval", "held")).toBe(false);
  });

  it("supports stop paths for queued and active tasks", () => {
    expect(canTransition("queued", "stopped")).toBe(true);
    expect(canTransition("held", "stopped")).toBe(true);
    expect(canTransition("running", "stopping")).toBe(true);
    expect(canTransition("waiting_approval", "stopping")).toBe(true);
    expect(canTransition("stopping", "stopped")).toBe(true);
  });

  it("allows approval resolution to continue or fail later", () => {
    expect(canTransition("waiting_approval", "running")).toBe(true);
    expect(canTransition("waiting_approval", "failed")).toBe(true);
  });

  it("classifies active and terminal statuses", () => {
    expect(isActiveStatus("starting")).toBe(true);
    expect(isActiveStatus("running")).toBe(true);
    expect(isActiveStatus("waiting_approval")).toBe(true);
    expect(isActiveStatus("queued")).toBe(false);
    expect(isTerminalStatus("completed")).toBe(true);
    expect(isTerminalStatus("failed")).toBe(true);
    expect(isTerminalStatus("queued")).toBe(false);
  });
});
