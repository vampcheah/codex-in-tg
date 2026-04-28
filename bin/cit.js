#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const result = spawnSync("pnpm", ["tsx", "src/cli.ts", ...(args.length > 0 ? args : ["start"])], {
  cwd: root,
  stdio: "inherit"
});

process.exit(result.status ?? 1);
