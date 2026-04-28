import { spawn } from "node:child_process";

const command = process.argv[2];

if (command === "start") {
  const child = spawn("pnpm", ["start"], { stdio: "inherit" });
  child.on("exit", (code) => process.exit(code ?? 1));
} else if (command === "check") {
  const child = spawn("pnpm", ["check"], { stdio: "inherit" });
  child.on("exit", (code) => process.exit(code ?? 1));
} else {
  console.log("Usage: remote-codex <start|check>");
  process.exit(command ? 1 : 0);
}
