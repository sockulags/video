export interface ChatterboxOptions {
  /** Inlevelse, 0–2. 0.5 är neutralt; högre ger mer känsla (och ofta snabbare tal). */
  exaggeration?: number;
  /** Hur hårt modellen följer texten och referensens tempo, 0–1. Lägre ger lugnare tal. */
  cfgWeight?: number;
  /** Variation, 0.05–2. Lägre ger stabilare och mer förutsägbart tal. */
  temperature?: number;
  /** Slumpfrö. Byt för att få en ny tolkning av alla repliker. */
  seed?: number;
}

export interface VoiceOptions {
  provider: "piper" | "azure" | "windows" | "chatterbox" | "none";
  voice: string;
  language: string;
  /** 1 = normal hastighet. */
  speed: number;
  volume: number;
  /** Bara för provider "chatterbox". */
  chatterbox?: ChatterboxOptions;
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
