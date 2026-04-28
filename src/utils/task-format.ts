import type { TaskStatus } from "../types.js";
import { truncate } from "./text.js";

export interface TaskDisplay {
  instruction: string;
  status: TaskStatus;
}

export function taskTitle(task: Pick<TaskDisplay, "instruction">): string {
  return truncate(task.instruction.replace(/\s+/g, " ").trim(), 60);
}

export function taskStatusIcon(status: TaskStatus): string {
  if (status === "completed") return "✅";
  if (status === "running" || status === "starting" || status === "stopping") return "🔧";
  if (status === "waiting_approval") return "⚠️";
  if (status === "queued" || status === "held") return "⏳";
  if (status === "failed") return "❌";
  if (status === "interrupted") return "⏹";
  return "🛑";
}
