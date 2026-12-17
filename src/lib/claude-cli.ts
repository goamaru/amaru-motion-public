import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { parseClaudeStreamLine } from "@/lib/claude-stream";
import {
  ALLOWED_TOOLS,
  DISALLOWED_TOOLS,
  buildMcpConfig,
  buildPrompt,
  sanitize,
  type ChatTurn,
} from "@/lib/claude-format";
import { getClaudeConfig, type ClaudeConfig } from "@/lib/assistant-backend";

const CLAUDE_TIMEOUT_MS = 120_000;

export interface ClaudeChatParams {
  systemPrompt: string;
  history?: ChatTurn[];
  userMessage: string;
  config?: ClaudeConfig;
}

export interface ClaudeChatDone {
  fullText: string;
  actions: string[];
  error?: string;
}

export interface ClaudeChatResult {
  stream: ReadableStream<string>;
  done: Promise<ClaudeChatDone>;
}

export async function streamClaudeChat(params: ClaudeChatParams): Promise<ClaudeChatResult> {
  const cfg = params.config ?? (await getClaudeConfig());
  const prompt = buildPrompt(params.history, params.userMessage);

  const args = [
    "-p",
    "--system-prompt", params.systemPrompt,
    "--mcp-config", buildMcpConfig(cfg),
    "--strict-mcp-config",
    "--allowedTools", ALLOWED_TOOLS,
    "--disallowedTools", DISALLOWED_TOOLS,
    "--permission-mode", "dontAsk",
    "--output-format", "stream-json",
    "--verbose",
    "--include-partial-messages",
  ];
  if (cfg.model) args.push("--model", cfg.model);

  const scratch = await mkdtemp(join(tmpdir(), "motion-claude-"));
  const child = spawn(cfg.binPath, args, {
    cwd: scratch,
    env: { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: cfg.oauthToken },
  });

  // Prompt via stdin avoids ARG_MAX limits and shell-escaping issues.
  child.stdin.write(prompt);
  child.stdin.end();

  let resolveDone!: (v: ClaudeChatDone) => void;
  const done = new Promise<ClaudeChatDone>((res) => {
    resolveDone = res;
  });

  const stream = new ReadableStream<string>({
    start(controller) {
      let buf = "";
      let fullText = "";
      const actions: string[] = [];
      let resultError: string | undefined;
      let stderrBuf = "";
      let settled = false;

      const finish = (close: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        close();
      };

      const handleLine = (line: string) => {
        for (const ev of parseClaudeStreamLine(line)) {
          if (ev.kind === "text") {
            fullText += ev.text;
            controller.enqueue(ev.text);
          } else if (ev.kind === "tool_use") {
            // Email lookup terms and IDs should not land in the action log.
            const mailRead = /(?:^|__)email_(?:search|read_thread|read_message)$/.test(ev.name);
            actions.push(mailRead ? ev.name : `${ev.name}(${JSON.stringify(ev.input)})`);
          } else if (ev.kind === "result") {
            if (!ev.success) resultError = ev.error;
            else if (!fullText && ev.text) {
              fullText = ev.text;
              controller.enqueue(ev.text);
            }
          }
        }
      };

      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        const msg = `Claude timed out after ${CLAUDE_TIMEOUT_MS / 1000}s`;
        finish(() => {
          controller.error(new Error(msg));
          resolveDone({ fullText, actions, error: msg });
        });
      }, CLAUDE_TIMEOUT_MS);

      child.stdout.setEncoding("utf-8");
      child.stdout.on("data", (chunk: string) => {
        buf += chunk;
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const line of lines) handleLine(line);
      });

      child.stderr.setEncoding("utf-8");
      child.stderr.on("data", (c: string) => {
        stderrBuf += c;
      });

      child.on("error", (err: NodeJS.ErrnoException) => {
        const msg =
          err.code === "ENOENT"
            ? `Claude Code CLI not found at "${cfg.binPath}". Install it or set claude_bin_path in Settings.`
            : `Failed to start Claude: ${err.message}`;
        finish(() => {
          controller.error(new Error(msg));
          resolveDone({ fullText, actions, error: msg });
        });
      });

      child.on("close", (code) => {
        if (buf.trim()) handleLine(buf);
        if (resultError) {
          const msg = sanitize(resultError, cfg);
          finish(() => {
            controller.error(new Error(msg));
            resolveDone({ fullText, actions, error: msg });
          });
        } else if (code !== 0) {
          const msg = `Claude exited with code ${code}.${stderrBuf ? ` ${sanitize(stderrBuf, cfg)}` : ""}`;
          finish(() => {
            controller.error(new Error(msg));
            resolveDone({ fullText, actions, error: msg });
          });
        } else {
          finish(() => {
            controller.close();
            resolveDone({ fullText, actions });
          });
        }
      });
    },
    cancel() {
      child.kill("SIGKILL");
    },
  });

  return { stream, done };
}

export async function checkClaudeHealth(): Promise<{ available: boolean; detail: string }> {
  let cfg: ClaudeConfig;
  try {
    cfg = await getClaudeConfig();
  } catch (err) {
    return { available: false, detail: err instanceof Error ? err.message : "Claude not configured" };
  }
  return new Promise((resolve) => {
    const child = spawn(cfg.binPath, ["--version"], {
      env: { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: cfg.oauthToken },
    });
    let out = "";
    child.stdout.on("data", (c) => (out += String(c)));
    child.on("error", (err: NodeJS.ErrnoException) => {
      resolve({
        available: false,
        detail: err.code === "ENOENT" ? `Claude CLI not found at "${cfg.binPath}"` : err.message,
      });
    });
    child.on("close", (code) => {
      resolve(
        code === 0
          ? { available: true, detail: `${out.trim()} • token set • bridge ${cfg.mcpUrl}` }
          : { available: false, detail: `claude --version exited ${code}` }
      );
    });
  });
}
