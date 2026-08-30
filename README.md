# Codex In Telegram

Telegram 控制台，用来远程观察和管理本机 Codex 开发任务。

它不是 IDE，而是一个 CLI 风格的远程任务管理系统：
- Telegram 是唯一的人类交互入口
- Controller 管理项目上下文、任务队列、状态机、approval、日志和 diff
- `codex app-server` 是底层通信层，Controller 通过 JSON-RPC over stdio 驱动 Codex agent

## 前置需求

- Node.js 20+
- pnpm
- Docker 和同级的 `002_infrastructure`（用于启动共享 PostgreSQL）
- Codex CLI（需要支持 `codex app-server`）
- 一个 Telegram bot token
- 你的 Telegram user id

## 快速开始

```bash
pnpm install
cp .env.example .env
make -C ../002_infrastructure up-postgres
pnpm db:ensure
pnpm db:migrate
pnpm start
```

启动前必须编辑 `.env`，至少填好 `TELEGRAM_BOT_TOKEN`、`TELEGRAM_ALLOWED_USER_IDS` 和 `WORKSPACE_ROOT`。

## 配置 `.env`

复制示例：

```bash
cp .env.example .env
```

示例配置：

```env
TELEGRAM_BOT_TOKEN=123456:telegram-bot-token
TELEGRAM_ALLOWED_USER_IDS=123456789
WORKSPACE_ROOT=/absolute/path/to/your/workspace
DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/remote_codex_telegram
CODEX_BIN=codex
APP_SERVER_LISTEN=stdio://
PROJECTS=
PROGRESS_THROTTLE_SECONDS=45
```

字段说明：

- `TELEGRAM_BOT_TOKEN`: Telegram bot token，从 BotFather 获取。
- `TELEGRAM_ALLOWED_USER_IDS`: 允许使用这个 bot 的 Telegram user id，多个 id 用逗号分隔，例如 `123,456`。
- `WORKSPACE_ROOT`: 允许被管理的项目根目录。`/projects` 会扫描其第一层中符合 `NNN_name` 格式的目录。
- `PROJECTS`: 可选的初始项目列表，格式是 `name:/abs/path`。项目路径必须在 `WORKSPACE_ROOT` 里面；之后可从 Telegram 添加，不需要修改 `.env` 或重启。
- `DATABASE_URL`: PostgreSQL 连接地址。默认使用 `002_infrastructure/.env.example` 的 PostgreSQL 账号、密码和端口，并保留项目独立数据库。
- `CODEX_BIN`: Codex CLI 命令，默认是 `codex`。
- `PROGRESS_THROTTLE_SECONDS`: Telegram 进度消息节流时间，默认 45 秒。

`PROJECTS` 支持多个项目：

```env
PROJECTS=foo:/abs/workspace/foo,bar:/abs/workspace/bar
```

项目名只允许字母、数字、下划线和横线；自动发现和远程新建使用 `3 位数字_名字` 格式，例如 `017_codex_in_tg`。

## PostgreSQL

本项目复用同级 `002_infrastructure` 的 `infra-postgres`，不再维护项目内 PostgreSQL 容器：

```bash
make -C ../002_infrastructure up-postgres
```

默认连接配置：

```env
DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/remote_codex_telegram
```

首次启动前创建项目数据库并跑 migration：

```bash
pnpm db:ensure
pnpm db:migrate
```

## 启动

开发目录内启动：

```bash
make -C ../002_infrastructure up-postgres
pnpm start
```

或使用项目 CLI：

```bash
pnpm remote-codex start
```

长期运行建议放在 `tmux`、`screen` 或 systemd 里。

## 全局命令 `cit`

如果想以后在任何终端直接执行 `cit`，在项目目录执行一次：

```bash
pnpm link --global
```

之后可以使用：

```bash
cit
cit check
```

`cit` 不带参数时默认启动服务，等价于：

```bash
pnpm start
```

Windows `cmd` 下，`pnpm link --global` 会生成 `cit.cmd`。如果 pnpm 提示 global bin 目录没有配置，先执行：

```bash
pnpm setup
```

然后重新打开终端。

## Telegram 命令

- `/help`: 查看指令
- `/projects`: 扫描并显示 `WORKSPACE_ROOT` 下所有 `NNN_name` 项目目录
- `/projects list`: 扫描并显示项目按钮列表
- `/projects add <NNN_name> [path]`: 添加并选择项目；省略路径时创建 `WORKSPACE_ROOT/<NNN_name>`
- `/select <NNN|project>`: 按三位编号（如 `017`）或完整名称选择当前项目
- `/current`: 查看当前项目
- `/exit`: 退出当前项目上下文
- `/new <instruction>`: 创建任务
- `/status`: 查看最近任务
- `/status <task_id>`: 查看指定任务
- `/status clear`: 清空当前项目的非运行任务
- `/approvals`: 重新显示等待批准的卡片
- `/pause <task_id>`: 暂停排队任务
- `/resume <task_id>`: 恢复排队任务
- `/stop <task_id>`: 停止任务
- `/clear`: 强制取消批准、停止并清空当前项目的全部任务与上下文
- `/logs <task_id>`: 查看任务事件
- `/diff <task_id>`: 查看任务 diff

普通文本在已选择项目时等价于 `/new <instruction>`。

发送 Telegram 图片、图片文件或带 caption 的图片，会创建包含文本和图片的多模态任务；相册会合并为一个多图任务。图片会下载到所选项目的 `.remote-codex/uploads/`，再以 Codex app-server 的 `localImage` 输入发送。

## 任务行为

- 同一 project 同时只允许一个 active task
- `/pause` 只暂停 queued task，使其进入 held
- `/resume` 只恢复 held task，使其回到 queued
- running / waiting_approval task 不支持真正 pause/resume
- `/stop` 对 active task 使用 app-server `turn/interrupt`
- `/clear` 不依赖完成通知：尽力中断 active turn 后立即释放本地任务状态和队列
- Controller 重启后，旧的 running task 会标记为 interrupted，后续队列会继续处理

Approval 行为：

- Telegram 只响应 Codex app-server 已发起的 approval request
- Telegram 不直接执行 shell
- callback 只携带 approval id 和 action
- Controller 从 DB 读取原始 request 后构造协议 response
- 多用户配置时，用户只能处理自己的任务 approval

## 开发

```bash
pnpm install
pnpm protocol:generate
pnpm check
```

如需重新生成 DB migration：

```bash
pnpm db:generate
```

## 验证

```bash
pnpm check
make -C ../002_infrastructure status
```

当前测试覆盖：

- task state machine
- approval response mapping
- task runner input mapping
- final summary cleanup
- config parsing
- project path validation

## 常见问题

### `cit` 找不到

先确认执行过：

```bash
pnpm link --global
```

如果 pnpm 提示 global bin 目录未配置，执行：

```bash
pnpm setup
```

然后重新打开终端。

### Telegram bot 启动失败：Unauthorized

`.env` 里的 `TELEGRAM_BOT_TOKEN` 无效或已撤销，重新从 BotFather 获取 token。

### Telegram bot 启动失败：409

同一个 Telegram bot 已经有另一个进程在运行。先停止旧进程，再重新启动。

### 提示项目路径在 `WORKSPACE_ROOT` 外

`PROJECTS` 里的项目路径必须在 `WORKSPACE_ROOT` 目录里面。例如：

```env
WORKSPACE_ROOT=/Users/me/projects
PROJECTS=demo:/Users/me/projects/demo
```

### 数据库连不上

确认共享 PostgreSQL 已启动：

```bash
make -C ../002_infrastructure up-postgres
```

然后确认 `.env` 的 `DATABASE_URL` 和 README 示例一致。
