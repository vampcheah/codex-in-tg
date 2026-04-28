import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import type { ClientRequest } from "../generated/app-server/ClientRequest";
import type { ServerNotification } from "../generated/app-server/ServerNotification";
import type { ServerRequest } from "../generated/app-server/ServerRequest";
import type { InitializeResponse } from "../generated/app-server/InitializeResponse";
import type { ThreadStartParams } from "../generated/app-server/v2/ThreadStartParams";
import type { ThreadStartResponse } from "../generated/app-server/v2/ThreadStartResponse";
import type { TurnStartParams } from "../generated/app-server/v2/TurnStartParams";
import type { TurnStartResponse } from "../generated/app-server/v2/TurnStartResponse";
import type { TurnInterruptResponse } from "../generated/app-server/v2/TurnInterruptResponse";

type JsonRpcId = string | number;

type JsonRpcMessage =
  | { id: JsonRpcId; result?: unknown; error?: unknown }
  | { id: JsonRpcId; method: string; params?: unknown }
  | { method: string; params?: unknown };

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timeout: NodeJS.Timeout;
}

export interface AppServerClientEvents {
  notification: [ServerNotification];
  request: [ServerRequest];
  stderr: [string];
  exit: [number | null, NodeJS.Signals | null];
}

export class AppServerClient extends EventEmitter<AppServerClientEvents> {
  private child: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private pending = new Map<JsonRpcId, PendingRequest>();
  private stdoutBuffer = "";
  private readonly command: string;
  private readonly commandArgs: string[];

  constructor(
    codexBin: string,
    private readonly listen = "stdio://",
    private readonly requestTimeoutMs = 120_000
  ) {
    super();
    const [command, ...commandArgs] = parseCommand(codexBin);
    this.command = command;
    this.commandArgs = commandArgs;
  }

  start(): void {
    if (this.child) {
      return;
    }

    this.child = spawn(this.command, [...this.commandArgs, "app-server", "--listen", this.listen], {
      stdio: ["pipe", "pipe", "pipe"]
    });

    this.child.stdout.setEncoding("utf8");
    this.child.stderr.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => this.handleStdout(chunk));
    this.child.stderr.on("data", (chunk: string) => this.emit("stderr", chunk));
    this.child.on("error", (error) => {
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timeout);
        pending.reject(error);
      }
      this.pending.clear();
      this.child = null;
      this.emit("stderr", `${error.message}\n`);
    });
    this.child.on("exit", (code, signal) => {
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timeout);
        pending.reject(new Error(`app-server exited before response: code=${code} signal=${signal}`));
      }
      this.pending.clear();
      this.child = null;
      this.emit("exit", code, signal);
    });
  }

  async initialize(): Promise<InitializeResponse> {
    const response = await this.request<InitializeResponse>({
      method: "initialize",
      params: {
        clientInfo: {
          name: "remote-codex-telegram",
          title: "Remote Codex Telegram",
          version: "0.1.0"
        },
        capabilities: { experimentalApi: true }
      }
    });
    this.notify({ method: "initialized" });
    return response;
  }

  async threadStart(params: ThreadStartParams): Promise<ThreadStartResponse> {
    return this.request<ThreadStartResponse>({ method: "thread/start", params });
  }

  async turnStart(params: TurnStartParams): Promise<TurnStartResponse> {
    return this.request<TurnStartResponse>({ method: "turn/start", params });
  }

  async turnInterrupt(threadId: string, turnId: string): Promise<TurnInterruptResponse> {
    return this.request<TurnInterruptResponse>({ method: "turn/interrupt", params: { threadId, turnId } });
  }

  respond(serverRequestId: JsonRpcId, result: unknown): void {
    this.write({ id: serverRequestId, result });
  }

  reject(serverRequestId: JsonRpcId, message: string): void {
    this.write({ id: serverRequestId, error: { code: -32603, message } });
  }

  async stop(): Promise<void> {
    if (!this.child) {
      return;
    }
    const child = this.child;
    child.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      const timeout = setTimeout(() => {
        child.kill("SIGKILL");
        resolve();
      }, 3_000);
      child.once("exit", () => {
        clearTimeout(timeout);
        resolve();
      });
    });
  }

  private request<T>(input: { method: ClientRequest["method"]; params: unknown }): Promise<T> {
    const id = this.nextId++;

    return new Promise<T>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`app-server request timed out: ${input.method}`));
      }, this.requestTimeoutMs);
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timeout
      });
      try {
        this.write({ id, method: input.method, params: input.params });
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timeout);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private notify(input: { method: "initialized" }): void {
    this.write(input);
  }

  private write(message: JsonRpcMessage): void {
    if (!this.child) {
      throw new Error("app-server is not running");
    }
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private handleStdout(chunk: string): void {
    this.stdoutBuffer += chunk;
    while (true) {
      const newlineIndex = this.stdoutBuffer.indexOf("\n");
      if (newlineIndex === -1) {
        break;
      }
      const line = this.stdoutBuffer.slice(0, newlineIndex).trim();
      this.stdoutBuffer = this.stdoutBuffer.slice(newlineIndex + 1);
      if (line.length === 0) {
        continue;
      }
      this.handleLine(line);
    }
  }

  private handleLine(line: string): void {
    let message: JsonRpcMessage;
    try {
      message = JSON.parse(line) as JsonRpcMessage;
    } catch (error) {
      this.emit("stderr", `Failed to parse app-server JSON line: ${line}\n`);
      return;
    }

    if ("id" in message && "method" in message) {
      this.emit("request", message as ServerRequest);
      return;
    }

    if ("id" in message) {
      const pending = this.pending.get(message.id);
      if (!pending) {
        return;
      }
      this.pending.delete(message.id);
      clearTimeout(pending.timeout);
      if ("error" in message && message.error) {
        pending.reject(new Error(JSON.stringify(message.error)));
      } else {
        pending.resolve(message.result);
      }
      return;
    }

    if ("method" in message) {
      this.emit("notification", message as ServerNotification);
    }
  }
}

function parseCommand(commandLine: string): string[] {
  const parts = commandLine.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)?.map((part) => {
    if (
      (part.startsWith('"') && part.endsWith('"')) ||
      (part.startsWith("'") && part.endsWith("'"))
    ) {
      return part.slice(1, -1);
    }
    return part;
  });

  if (!parts || parts.length === 0) {
    throw new Error("CODEX_BIN is empty");
  }

  return parts;
}
