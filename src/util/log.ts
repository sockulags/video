export type Logger = (msg: string) => void;

let quiet = false;
export function setQuiet(q: boolean) {
  quiet = q;
}

/** Loggar till stderr så att stdout kan reserveras för maskinläsbar JSON. */
export const log: Logger = (msg) => {
  if (!quiet) process.stderr.write(`[agent-video] ${msg}\n`);
};
