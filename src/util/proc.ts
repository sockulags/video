import { spawn, type SpawnOptions } from "node:child_process";

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export class ProcessError extends Error {
  constructor(
    public readonly command: string,
    public readonly result: RunResult,
  ) {
    const tail = (result.stderr || result.stdout).trim().split(/\r?\n/).slice(-15).join("\n");
    super(`Kommandot misslyckades (kod ${result.code}): ${command}\n${tail}`);
    this.name = "ProcessError";
  }
}

/** Kör ett program utan skal (säkert för sökvägar med mellanslag på Windows). */
export function run(
  cmd: string,
  args: string[],
  opts: SpawnOptions & { input?: string | Buffer; check?: boolean } = {},
): Promise<RunResult> {
  const { input, check = true, ...spawnOpts } = opts;
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true, ...spawnOpts, stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout!.on("data", (d: Buffer) => out.push(d));
    child.stderr!.on("data", (d: Buffer) => err.push(d));
    child.on("error", (e) => reject(new Error(`Kunde inte starta ${cmd}: ${e.message}`)));
    child.on("close", (code) => {
      const res = { code: code ?? -1, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8") };
      if (check && res.code !== 0) reject(new ProcessError([cmd, ...args].join(" "), res));
      else resolve(res);
    });
    if (input !== undefined) child.stdin!.end(input);
    else child.stdin!.end();
  });
}
