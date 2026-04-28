import { spawn } from "node:child_process";

const child = spawn("pnpm", ["exec", "drizzle-kit", "migrate"], {
  env: {
    ...process.env,
    FORCE_COLOR: "0"
  },
  stdio: ["ignore", "pipe", "pipe"]
});

let output = "";
child.stdout.setEncoding("utf8");
child.stderr.setEncoding("utf8");
child.stdout.on("data", (chunk: string) => {
  output += chunk;
});
child.stderr.on("data", (chunk: string) => {
  output += chunk;
});

child.on("error", (error) => {
  console.error("数据库迁移启动失败：");
  console.error(error);
  process.exit(1);
});

child.on("exit", (code, signal) => {
  if (code === 0) {
    process.exit(0);
  }

  console.error("数据库迁移失败：");
  if (output.trim().length > 0) {
    console.error(output.trim());
  }
  if (signal) {
    console.error(`migration process exited by signal ${signal}`);
  }
  process.exit(code ?? 1);
});
