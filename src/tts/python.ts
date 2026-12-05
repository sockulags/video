import { run } from "../util/proc.js";

const VERSION_PROBE = "import sys; print('%d.%d' % sys.version_info[:2])";

export interface SystemPython {
  cmd: string;
  args: string[];
  version: string;
}

export async function pythonVersion(cmd: string, args: string[]): Promise<string | undefined> {
  try {
    const r = await run(cmd, [...args, "-c", VERSION_PROBE], { check: false });
    return r.code === 0 ? r.stdout.trim() : undefined;
  } catch {
    return undefined;
  }
}

/** Är `version` ("3.12") inom [min, max] för Python 3? */
export function pythonInRange(version: string, min: number, max: number): boolean {
  const [maj, minor] = version.split(".").map(Number);
  return maj === 3 && minor >= min && minor <= max;
}

/**
 * Hittar en systempython 3.x med x i [min, max], helst i ordningen `preferred`.
 * Kastar `onMissing(hittade versioner)` om ingen passar.
 */
export async function findSystemPython(
  min: number,
  max: number,
  preferred: number[],
  onMissing: (found: string[]) => Error,
): Promise<SystemPython> {
  const candidates: { cmd: string; args: string[] }[] =
    process.platform === "win32"
      ? [
          // Windows-startaren `py -3` väljer den NYASTE versionen – därför ber vi om en bestämd.
          ...preferred.map((m) => ({ cmd: "py", args: [`-3.${m}`] })),
          { cmd: "python", args: [] },
          { cmd: "python3", args: [] },
        ]
      : [
          ...preferred.map((m) => ({ cmd: `python3.${m}`, args: [] })),
          { cmd: "python3", args: [] },
          { cmd: "python", args: [] },
        ];
  const found: string[] = [];
  for (const c of candidates) {
    const version = await pythonVersion(c.cmd, c.args);
    if (!version) continue;
    if (pythonInRange(version, min, max)) return { ...c, version };
    found.push(version);
  }
  throw onMissing([...new Set(found)]);
}
