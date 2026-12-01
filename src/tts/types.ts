export interface VoiceOptions {
  provider: "piper" | "azure" | "windows" | "none";
  voice: string;
  language: string;
  /** 1 = normal hastighet. */
  speed: number;
  volume: number;
}

export interface VoiceInfo {
  id: string;
  language: string;
  description?: string;
  installed?: boolean;
}

export interface TtsEngine {
  readonly name: string;
  /** Skriver talet som ljudfil (wav eller mp3) till `outFile`. */
  synthesize(text: string, outFile: string): Promise<void>;
  /** En sträng som identifierar rösten och inställningarna – används som cache-nyckel. */
  cacheKey(): string;
  close(): Promise<void>;
}

export class TtsSetupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TtsSetupError";
  }
}
