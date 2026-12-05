import os from "node:os";
import path from "node:path";

/**
 * Katalog för nedladdade röster, Piper-miljö och TTS-cache.
 * Windows: %LOCALAPPDATA%\agent-video  ·  övriga: ~/.cache/agent-video
 * Kan överstyras med miljövariabeln AGENT_VIDEO_HOME.
 */
export function dataDir(): string {
  if (process.env.AGENT_VIDEO_HOME) return path.resolve(process.env.AGENT_VIDEO_HOME);
  if (process.platform === "win32") {
    const base = process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local");
    return path.join(base, "agent-video");
  }
  const base = process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), ".cache");
  return path.join(base, "agent-video");
}

export const voicesDir = () => path.join(dataDir(), "voices");
export const piperVenvDir = () => path.join(dataDir(), "piper-venv");
export const chatterboxVenvDir = () => path.join(dataDir(), "chatterbox-venv");
/** Hugging Face-cachen för Chatterbox-modellen (några GB). */
export const huggingFaceDir = () => path.join(dataDir(), "huggingface");
export const ttsCacheDir = () => path.join(dataDir(), "tts-cache");

export function venvPython(venv: string): string {
  return process.platform === "win32" ? path.join(venv, "Scripts", "python.exe") : path.join(venv, "bin", "python");
}
