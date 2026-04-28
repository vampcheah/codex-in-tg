import type { ApprovalManager } from "../controller/approval-manager.js";
import type { TaskRunner } from "../controller/task-runner.js";
import type { TaskService } from "../controller/task-service.js";
import type { ProjectRegistry } from "../core/project-registry.js";
import type { ProjectRepository, TelegramSessionRepository } from "../db/repositories.js";

export interface BotDeps {
  allowedUserIds: Set<number>;
  projects: ProjectRegistry;
  projectRepository: ProjectRepository;
  sessions: TelegramSessionRepository;
  workspaceRoot: string;
  taskService: TaskService;
  taskRunner: TaskRunner;
  approvalManager: ApprovalManager;
}
