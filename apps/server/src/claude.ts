/** Runs `claude -p` for one job: no shell, prompt on stdin, only the Read tool, inside the job folder. */
import { spawn } from "node:child_process";
import type { Settings } from "../../../packages/schema/schema.js";

export class LimitError extends Error {}
export class ClaudeError extends Error {}

export type Usage = { inputTokens: number; outputTokens: number; costUsd: number };
export const noUsage = (): Usage => ({ inputTokens: 0, outputTokens: 0, costUsd: 0 });

const LIMIT_RE = /usage limit|rate.?limit|limit reached|limit will reset|too many requests|\b429\b|overloaded/i;

export const claudeBin = () => process.env.SKIM_CLAUDE_BIN ?? "claude";

export function claudeArgs(s: Pick<Settings, "model" | "effort">, schema: object) {
  return [
    "-p",
    "--model", s.model, "--effort", s.effort,
    "--output-format", "json", "--json-schema", JSON.stringify(schema),
    "--restricted", "--tools", "Read", "--strict-mcp-config", "--disable-slash-commands",
    "--permission-mode", "dontAsk", "--permission-prompts", "none",
    "--no-session-persistence", "--max-turns", "40",
  ];
}

export async function runClaude(o: {
  cwd: string;
  prompt: string;
  schema: object;
  settings: Pick<Settings, "model" | "effort" | "useApiKey">;
  signal?: AbortSignal;
}): Promise<{ output: unknown; usage: Usage }> {
  const env = { ...process.env };
  if (!o.settings.useApiKey) delete env.ANTHROPIC_API_KEY; // never bill the API by accident
  const child = spawn(claudeBin(), claudeArgs(o.settings, o.schema), { cwd: o.cwd, env, stdio: ["pipe", "pipe", "pipe"], signal: o.signal });
  let out = "", err = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (err += d));
  child.stdin.end(o.prompt);
  const code = await new Promise<number | null>((resolve, reject) => {
    child.on("error", (e) => (e.name === "AbortError" ? reject(new ClaudeError("Cancelled")) : reject(new ClaudeError(`Could not start claude: ${e.message}`))));
    child.on("close", resolve);
  });

  let r: Record<string, any>;
  try {
    r = JSON.parse(out);
  } catch {
    const text = (err || out).trim().slice(-600);
    if (LIMIT_RE.test(text)) throw new LimitError(text);
    throw new ClaudeError(`claude exited with ${code} and no JSON result: ${text || "no output"}`);
  }
  const u = r.usage ?? {};
  const usage: Usage = {
    inputTokens: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
    outputTokens: u.output_tokens ?? 0,
    costUsd: r.total_cost_usd ?? 0,
  };
  // Judge by is_error and structured_output, not by subtype alone.
  if (r.is_error || r.structured_output == null) {
    const text = String(r.result ?? r.error ?? r.subtype ?? "unknown error");
    if (r.api_error_status === 429 || LIMIT_RE.test(text)) throw Object.assign(new LimitError(text), { usage });
    throw Object.assign(new ClaudeError(`Claude returned no result: ${text.slice(0, 600)}`), { usage });
  }
  return { output: r.structured_output, usage };
}
