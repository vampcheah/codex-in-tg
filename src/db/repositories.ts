import { and, asc, desc, eq, inArray, notInArray } from "drizzle-orm";
import type { Database } from "./client.js";
import { approvals, projects, taskEvents, tasks, telegramSessions } from "./schema.js";
import type { ApprovalAction, ApprovalStatus, ProjectConfig, TaskInputItem, TaskStatus } from "../types.js";
import { activeStatuses, assertTransition, openStatuses } from "../core/state-machine.js";

export class ProjectRepository {
  constructor(private readonly db: Database) {}

  async listAll(): Promise<ProjectConfig[]> {
    return this.db.select({ name: projects.name, path: projects.path }).from(projects).orderBy(asc(projects.name));
  }

  async upsert(project: ProjectConfig): Promise<void> {
    await this.db
      .insert(projects)
      .values({ name: project.name, path: project.path })
      .onConflictDoUpdate({
        target: projects.name,
        set: { path: project.path, updatedAt: new Date() }
      });
  }

  async upsertAll(projectConfigs: ProjectConfig[]): Promise<void> {
    for (const project of projectConfigs) {
      await this.upsert(project);
    }
  }

  async delete(name: string): Promise<boolean> {
    const [deleted] = await this.db.delete(projects).where(eq(projects.name, name)).returning();
    return Boolean(deleted);
  }
}

export class TelegramSessionRepository {
  constructor(private readonly db: Database) {}

  async setCurrentProject(telegramUserId: string, chatId: string, projectName: string | null): Promise<void> {
    await this.db
      .insert(telegramSessions)
      .values({ telegramUserId, chatId, currentProject: projectName, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: telegramSessions.telegramUserId,
        set: { chatId, currentProject: projectName, updatedAt: new Date() }
      });
  }

  async setCurrentTask(telegramUserId: string, taskId: string | null): Promise<void> {
    await this.db
      .update(telegramSessions)
      .set({ currentTaskId: taskId, updatedAt: new Date() })
      .where(eq(telegramSessions.telegramUserId, telegramUserId));
  }

  async setCurrentThread(telegramUserId: string, threadId: string | null): Promise<void> {
    await this.db
      .update(telegramSessions)
      .set({ currentThreadId: threadId, updatedAt: new Date() })
      .where(eq(telegramSessions.telegramUserId, telegramUserId));
  }

  async clearCurrentThreadIfMatches(telegramUserId: string, threadId: string): Promise<boolean> {
    const [updated] = await this.db
      .update(telegramSessions)
      .set({ currentThreadId: null, currentTaskId: null, updatedAt: new Date() })
      .where(and(eq(telegramSessions.telegramUserId, telegramUserId), eq(telegramSessions.currentThreadId, threadId)))
      .returning();
    return Boolean(updated);
  }

  async clearCurrentThreadForTask(input: { telegramUserId: string; threadId: string; taskId: string }): Promise<boolean> {
    const [updated] = await this.db
      .update(telegramSessions)
      .set({ currentThreadId: null, currentTaskId: null, updatedAt: new Date() })
      .where(
        and(
          eq(telegramSessions.telegramUserId, input.telegramUserId),
          eq(telegramSessions.currentThreadId, input.threadId),
          eq(telegramSessions.currentTaskId, input.taskId)
        )
      )
      .returning();
    return Boolean(updated);
  }

  async clearProjectForAll(projectName: string): Promise<void> {
    await this.db
      .update(telegramSessions)
      .set({ currentProject: null, currentTaskId: null, currentThreadId: null, updatedAt: new Date() })
      .where(eq(telegramSessions.currentProject, projectName));
  }

  async getCurrentThread(telegramUserId: string): Promise<string | null> {
    const session = await this.get(telegramUserId);
    return session?.currentThreadId ?? null;
  }

  async get(telegramUserId: string) {
    const [session] = await this.db
      .select()
      .from(telegramSessions)
      .where(eq(telegramSessions.telegramUserId, telegramUserId))
      .limit(1);
    return session ?? null;
  }
}

export class TaskRepository {
  constructor(private readonly db: Database) {}

  async create(input: {
    telegramUserId: string;
    telegramChatId: string;
    projectName: string;
    projectPath: string;
    instruction: string;
    inputItems: TaskInputItem[];
  }) {
    const [task] = await this.db
      .insert(tasks)
      .values({
        telegramUserId: input.telegramUserId,
        telegramChatId: input.telegramChatId,
        projectName: input.projectName,
        projectPath: input.projectPath,
        instruction: input.instruction,
        inputItems: input.inputItems,
        status: "queued"
      })
      .returning();
    return task;
  }

  async get(taskId: string) {
    const [task] = await this.db.select().from(tasks).where(eq(tasks.id, taskId)).limit(1);
    return task ?? null;
  }

  async listRecent(limit = 5) {
    return this.db.select().from(tasks).orderBy(desc(tasks.createdAt)).limit(limit);
  }

  async listRecentForProject(projectName: string, limit = 5) {
    return this.db
      .select()
      .from(tasks)
      .where(eq(tasks.projectName, projectName))
      .orderBy(desc(tasks.createdAt))
      .limit(limit);
  }

  async findByThreadTurn(threadId: string | null, turnId: string | null) {
    if (turnId) {
      const [task] = await this.db.select().from(tasks).where(eq(tasks.turnId, turnId)).limit(1);
      if (task) return task;
    }
    if (threadId) {
      const [task] = await this.db
        .select()
        .from(tasks)
        .where(
          and(
            eq(tasks.threadId, threadId),
            inArray(tasks.status, activeStatuses)
          )
        )
        .limit(1);
      return task ?? null;
    }
    return null;
  }

  async findActiveByProject(projectName: string) {
    const [task] = await this.db
      .select()
      .from(tasks)
      .where(
        and(
          eq(tasks.projectName, projectName),
          inArray(tasks.status, activeStatuses)
        )
      )
      .orderBy(asc(tasks.createdAt))
      .limit(1);
    return task ?? null;
  }

  async nextQueued(projectName: string) {
    const [task] = await this.db
      .select()
      .from(tasks)
      .where(and(eq(tasks.projectName, projectName), eq(tasks.status, "queued")))
      .orderBy(asc(tasks.createdAt))
      .limit(1);
    return task ?? null;
  }

  async transition(taskId: string, nextStatus: TaskStatus, extra: Partial<typeof tasks.$inferInsert> = {}) {
    const task = await this.get(taskId);
    if (!task) {
      throw new Error(`Task not found: ${taskId}`);
    }
    if (task.status !== nextStatus) {
      assertTransition(task.status, nextStatus);
    }

    const now = new Date();
    const timestamps: Partial<typeof tasks.$inferInsert> = {};
    if (nextStatus === "running" && !task.startedAt) timestamps.startedAt = now;
    if (nextStatus === "completed" || nextStatus === "failed" || nextStatus === "interrupted") {
      timestamps.completedAt = now;
    }
    if (nextStatus === "stopped") timestamps.stoppedAt = now;

    const [updated] = await this.db
      .update(tasks)
      .set({ ...extra, ...timestamps, status: nextStatus, updatedAt: now })
      .where(eq(tasks.id, taskId))
      .returning();
    return updated;
  }

  async update(taskId: string, patch: Partial<typeof tasks.$inferInsert>) {
    const [updated] = await this.db
      .update(tasks)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(tasks.id, taskId))
      .returning();
    return updated;
  }

  async appendEvent(input: {
    taskId: string | null;
    threadId: string | null;
    turnId: string | null;
    method: string;
    payload: unknown;
  }) {
    await this.db.insert(taskEvents).values({
      taskId: input.taskId,
      threadId: input.threadId,
      turnId: input.turnId,
      method: input.method,
      payload: input.payload
    });
  }

  async recentEvents(taskId: string, limit = 20) {
    return this.db
      .select()
      .from(taskEvents)
      .where(eq(taskEvents.taskId, taskId))
      .orderBy(desc(taskEvents.createdAt))
      .limit(limit);
  }

  async activeTasks() {
    return this.db
      .select()
      .from(tasks)
      .where(inArray(tasks.status, activeStatuses));
  }

  async hasOpenForProject(projectName: string): Promise<boolean> {
    const [task] = await this.db
      .select({ id: tasks.id })
      .from(tasks)
      .where(and(eq(tasks.projectName, projectName), inArray(tasks.status, openStatuses)))
      .limit(1);
    return Boolean(task);
  }

  async listActiveForUserProject(input: { telegramUserId: string; projectName: string }) {
    return this.db
      .select()
      .from(tasks)
      .where(
        and(
          eq(tasks.telegramUserId, input.telegramUserId),
          eq(tasks.projectName, input.projectName),
          inArray(tasks.status, activeStatuses)
        )
      )
      .orderBy(asc(tasks.createdAt));
  }

  async listOpenForUserProject(input: { telegramUserId: string; projectName: string }) {
    return this.db
      .select()
      .from(tasks)
      .where(
        and(
          eq(tasks.telegramUserId, input.telegramUserId),
          eq(tasks.projectName, input.projectName),
          inArray(tasks.status, openStatuses)
        )
      )
      .orderBy(asc(tasks.createdAt));
  }

  async clearNonActiveForUserProject(input: { telegramUserId: string; projectName: string }) {
    const removableTasks = await this.db
      .select({ id: tasks.id })
      .from(tasks)
      .where(
        and(
          eq(tasks.telegramUserId, input.telegramUserId),
          eq(tasks.projectName, input.projectName),
          notInArray(tasks.status, activeStatuses)
        )
      );

    const taskIds = removableTasks.map((task) => task.id);
    if (taskIds.length === 0) {
      return 0;
    }

    await this.db.delete(approvals).where(inArray(approvals.taskId, taskIds));
    await this.db.delete(taskEvents).where(inArray(taskEvents.taskId, taskIds));
    await this.db.delete(tasks).where(inArray(tasks.id, taskIds));
    return taskIds.length;
  }

  async setFinalMessage(taskId: string, messageId: string) {
    await this.db.update(tasks).set({ finalMessageId: messageId, updatedAt: new Date() }).where(eq(tasks.id, taskId));
  }

  async confirmCompletedThread(input: { telegramUserId: string; threadId: string }) {
    const confirmedAt = new Date();
    const confirmed = await this.db
      .update(tasks)
      .set({ confirmedAt, updatedAt: confirmedAt })
      .where(
        and(
          eq(tasks.telegramUserId, input.telegramUserId),
          eq(tasks.threadId, input.threadId),
          eq(tasks.status, "completed")
        )
      )
      .returning();
    return confirmed;
  }
}

export class ApprovalRepository {
  constructor(private readonly db: Database) {}

  async create(input: {
    taskId: string | null;
    serverRequestId: string;
    method: string;
    threadId: string | null;
    turnId: string | null;
    itemId: string | null;
    approvalId: string | null;
    request: unknown;
  }) {
    const [approval] = await this.db
      .insert(approvals)
      .values({ ...input, status: "pending" })
      .returning();
    return approval;
  }

  async get(id: string) {
    const [approval] = await this.db.select().from(approvals).where(eq(approvals.id, id)).limit(1);
    return approval ?? null;
  }

  async getByServerRequestId(serverRequestId: string) {
    const [approval] = await this.db
      .select()
      .from(approvals)
      .where(eq(approvals.serverRequestId, serverRequestId))
      .limit(1);
    return approval ?? null;
  }

  async listPendingForUser(input: { telegramUserId: string; projectName?: string | null; limit?: number }) {
    const conditions = [
      eq(approvals.status, "pending"),
      eq(tasks.telegramUserId, input.telegramUserId),
      input.projectName ? eq(tasks.projectName, input.projectName) : undefined
    ].filter((condition) => condition !== undefined);

    return this.db
      .select({ approval: approvals, task: tasks })
      .from(approvals)
      .innerJoin(tasks, eq(approvals.taskId, tasks.id))
      .where(and(...conditions))
      .orderBy(desc(approvals.createdAt))
      .limit(input.limit ?? 5);
  }

  async setTelegramMessage(id: string, messageId: string) {
    await this.db.update(approvals).set({ telegramMessageId: messageId }).where(eq(approvals.id, id));
  }

  async resolve(id: string, status: ApprovalStatus, response: unknown) {
    const [approval] = await this.db
      .update(approvals)
      .set({ status, response, resolvedAt: new Date() })
      .where(eq(approvals.id, id))
      .returning();
    return approval;
  }
}
