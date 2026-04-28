export const taskStatuses = [
  "queued",
  "held",
  "starting",
  "running",
  "waiting_approval",
  "stopping",
  "completed",
  "failed",
  "interrupted",
  "stopped"
] as const;

export type TaskStatus = (typeof taskStatuses)[number];

export const approvalStatuses = ["pending", "accepted", "declined", "cancelled", "expired"] as const;

export type ApprovalStatus = (typeof approvalStatuses)[number];

export type ApprovalAction = "accept" | "decline" | "cancel";

export interface ProjectConfig {
  name: string;
  path: string;
}

export interface TaskSummary {
  id: string;
  projectName: string;
  status: TaskStatus;
  currentStage: string | null;
  summary: string | null;
  threadId: string | null;
  turnId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export type TaskInputItem =
  | {
      type: "text";
      text: string;
    }
  | {
      type: "localImage";
      path: string;
      mimeType?: string | null;
      fileName?: string | null;
    };
