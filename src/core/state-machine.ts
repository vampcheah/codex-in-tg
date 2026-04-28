import type { TaskStatus } from "../types.js";

export const activeStatuses: TaskStatus[] = ["starting", "running", "waiting_approval", "stopping"];
export const terminalStatuses: TaskStatus[] = ["completed", "failed", "interrupted", "stopped"];
export const openStatuses: TaskStatus[] = ["queued", "held", ...activeStatuses];

const activeStatusSet = new Set<TaskStatus>(activeStatuses);
const terminalStatusSet = new Set<TaskStatus>(terminalStatuses);

const allowedTransitions: Record<TaskStatus, TaskStatus[]> = {
  queued: ["held", "starting", "stopped"],
  held: ["queued", "stopped"],
  starting: ["running", "stopping", "failed"],
  running: ["waiting_approval", "stopping", "completed", "failed", "interrupted"],
  waiting_approval: ["running", "stopping", "completed", "failed", "interrupted"],
  stopping: ["stopped", "failed"],
  completed: [],
  failed: [],
  interrupted: [],
  stopped: []
};

export function canTransition(from: TaskStatus, to: TaskStatus): boolean {
  return allowedTransitions[from].includes(to);
}

export function assertTransition(from: TaskStatus, to: TaskStatus): void {
  if (!canTransition(from, to)) {
    throw new Error(`Invalid task state transition: ${from} -> ${to}`);
  }
}

export function isTerminalStatus(status: TaskStatus): boolean {
  return terminalStatusSet.has(status);
}

export function isActiveStatus(status: TaskStatus): boolean {
  return activeStatusSet.has(status);
}
