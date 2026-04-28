import { index, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { approvalStatuses, taskStatuses, type TaskInputItem } from "../types.js";

export const taskStatusEnum = pgEnum("task_status", taskStatuses);
export const approvalStatusEnum = pgEnum("approval_status", approvalStatuses);

export const projects = pgTable("projects", {
  name: text("name").primaryKey(),
  path: text("path").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
});

export const telegramSessions = pgTable("telegram_sessions", {
  telegramUserId: text("telegram_user_id").primaryKey(),
  chatId: text("chat_id").notNull(),
  currentProject: text("current_project"),
  currentTaskId: uuid("current_task_id"),
  currentThreadId: text("current_thread_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
});

export const tasks = pgTable(
  "tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    telegramUserId: text("telegram_user_id").notNull(),
    telegramChatId: text("telegram_chat_id").notNull(),
    projectName: text("project_name").notNull(),
    projectPath: text("project_path").notNull(),
    instruction: text("instruction").notNull(),
    inputItems: jsonb("input_items").$type<TaskInputItem[]>().notNull().default([]),
    threadId: text("thread_id"),
    turnId: text("turn_id"),
    status: taskStatusEnum("status").notNull().default("queued"),
    currentStage: text("current_stage"),
    summary: text("summary"),
    lastDiff: text("last_diff"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    stoppedAt: timestamp("stopped_at", { withTimezone: true }),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    finalMessageId: text("final_message_id")
  },
  (table) => ({
    projectStatusCreatedIdx: index("tasks_project_status_created_idx").on(table.projectName, table.status, table.createdAt),
    threadIdx: index("tasks_thread_idx").on(table.threadId),
    turnIdx: index("tasks_turn_idx").on(table.turnId)
  })
);

export const taskEvents = pgTable(
  "task_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    taskId: uuid("task_id").references(() => tasks.id),
    threadId: text("thread_id"),
    turnId: text("turn_id"),
    method: text("method").notNull(),
    payload: jsonb("payload").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => ({
    taskCreatedIdx: index("task_events_task_created_idx").on(table.taskId, table.createdAt),
    threadTurnIdx: index("task_events_thread_turn_idx").on(table.threadId, table.turnId)
  })
);

export const approvals = pgTable(
  "approvals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    taskId: uuid("task_id").references(() => tasks.id),
    serverRequestId: text("server_request_id").notNull(),
    method: text("method").notNull(),
    threadId: text("thread_id"),
    turnId: text("turn_id"),
    itemId: text("item_id"),
    approvalId: text("approval_id"),
    status: approvalStatusEnum("status").notNull().default("pending"),
    request: jsonb("request").notNull(),
    response: jsonb("response"),
    telegramMessageId: text("telegram_message_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true })
  },
  (table) => ({
    serverRequestIdx: uniqueIndex("approvals_server_request_idx").on(table.serverRequestId),
    taskStatusIdx: index("approvals_task_status_idx").on(table.taskId, table.status)
  })
);

export type TaskRow = typeof tasks.$inferSelect;
export type NewTaskRow = typeof tasks.$inferInsert;
export type ApprovalRow = typeof approvals.$inferSelect;
export type NewApprovalRow = typeof approvals.$inferInsert;
export type TelegramSessionRow = typeof telegramSessions.$inferSelect;
