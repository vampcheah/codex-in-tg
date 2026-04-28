import { loadConfig } from "./config.js";
import { ProjectRegistry } from "./core/project-registry.js";
import { AppServerClient } from "./app-server/client.js";
import { createDatabase } from "./db/client.js";
import { ApprovalRepository, ProjectRepository, TaskRepository, TelegramSessionRepository } from "./db/repositories.js";
import { createTelegramBot } from "./telegram/bot.js";
import { TelegramNotifier } from "./telegram/notifier.js";
import { TaskRunner } from "./controller/task-runner.js";
import { TaskService } from "./controller/task-service.js";
import { ApprovalManager } from "./controller/approval-manager.js";

async function main() {
  const config = loadConfig();
  const database = createDatabase(config.databaseUrl);
  let shuttingDown = false;

  const projectRepository = new ProjectRepository(database.db);
  const taskRepository = new TaskRepository(database.db);
  const approvalRepository = new ApprovalRepository(database.db);
  const sessionRepository = new TelegramSessionRepository(database.db);
  await projectRepository.upsertAll(config.projects);
  const projectRegistry = new ProjectRegistry(await projectRepository.listAll());

  const appServer = new AppServerClient(config.codexBin, config.appServerListen);
  appServer.on("stderr", (chunk) => process.stderr.write(chunk));
  console.log("starting app-server...");
  appServer.start();
  const init = await appServer.initialize();
  console.log(`app-server initialized: ${init.userAgent}`);

  let taskRunner!: TaskRunner;
  let approvalManager!: ApprovalManager;
  let taskService!: TaskService;

  const bot = createTelegramBot(config.telegramBotToken, {
    allowedUserIds: config.allowedUserIds,
    projects: projectRegistry,
    projectRepository,
    sessions: sessionRepository,
    workspaceRoot: config.workspaceRoot,
    get taskService() {
      return taskService;
    },
    get taskRunner() {
      return taskRunner;
    },
    get approvalManager() {
      return approvalManager;
    }
  });
  bot.catch((error) => {
    console.error("telegram bot error", error.error);
    void error.ctx.reply("❌ 处理消息时出错，请稍后重试或查看服务日志。").catch(() => undefined);
  });

  const notifier = new TelegramNotifier(bot);
  taskRunner = new TaskRunner(projectRegistry, taskRepository, sessionRepository, appServer, notifier, config.progressThrottleMs);
  taskService = new TaskService(projectRegistry, taskRepository, sessionRepository, notifier, bot, (projectName) =>
    taskRunner.enqueue(projectName)
  );
  approvalManager = new ApprovalManager(approvalRepository, taskRepository, appServer, notifier, taskRunner);

  appServer.on("exit", (code, signal) => {
    if (shuttingDown) {
      return;
    }
    void (async () => {
      console.error(`app-server exited: code=${code} signal=${signal}`);
      await taskRunner.handleAppServerExit();
      console.log("restarting app-server...");
      appServer.start();
      const restarted = await appServer.initialize();
      console.log(`app-server initialized: ${restarted.userAgent}`);
      for (const project of projectRegistry.list()) {
        taskRunner.enqueue(project.name);
      }
    })().catch((error) => {
      console.error("app-server restart failed", error);
      process.exit(1);
    });
  });

  appServer.on("notification", (notification) => {
    void taskRunner.handleNotification(notification).catch((error) => console.error("notification error", error));
    void approvalManager.handleNotification(notification).catch((error) => console.error("approval notification error", error));
  });
  appServer.on("request", (request) => {
    void approvalManager.handleServerRequest(request).catch((error) => console.error("server request error", error));
  });
  await taskRunner.recoverStaleActiveTasks();
  for (const project of projectRegistry.list()) {
    taskRunner.enqueue(project.name);
  }

  process.once("SIGINT", () => void shutdown(bot, appServer, database, () => {
    shuttingDown = true;
  }));
  process.once("SIGTERM", () => void shutdown(bot, appServer, database, () => {
    shuttingDown = true;
  }));

  await bot.start({
    onStart: (botInfo) => {
      console.log(`telegram bot started: @${botInfo.username}`);
    }
  });
}

async function shutdown(
  bot: ReturnType<typeof createTelegramBot>,
  appServer: AppServerClient,
  database: ReturnType<typeof createDatabase>,
  markShuttingDown = () => undefined
) {
  markShuttingDown();
  console.log("shutting down");
  bot.stop();
  await appServer.stop();
  await database.close();
  process.exit(0);
}

main().catch((error) => {
  console.error(formatStartupError(error));
  console.error(error);
  process.exit(1);
});

function formatStartupError(error: unknown): string {
  const maybeTelegramError = error as { error_code?: number; description?: string; method?: string };
  if (maybeTelegramError.error_code === 401 && maybeTelegramError.description === "Unauthorized") {
    return "启动失败：Telegram bot token 无效或已被撤销，请更新 .env 里的 TELEGRAM_BOT_TOKEN 后重新启动。";
  }
  if (maybeTelegramError.error_code === 409) {
    return "启动失败：同一个 Telegram bot 已有另一个运行中的实例，请先停止旧进程后再启动。";
  }

  return "启动失败：请查看下面的错误详情。";
}
