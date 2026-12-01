import { writeFile } from "node:fs/promises";
import { TtsSetupError, type TtsEngine, type VoiceInfo, type VoiceOptions } from "./types.js";

/**
 * Azure AI Speech (officiellt REST-API). Kräver en egen Speech-resurs:
 *   AZURE_SPEECH_KEY    – nyckel
 *   AZURE_SPEECH_REGION – t.ex. "swedencentral" eller "westeurope"
 * (AZURE_SPEECH_ENDPOINT kan ersätta regionen, t.ex. för egna domäner eller tester.)
 */
export const DEFAULT_AZURE_VOICE = "sv-SE-SofieNeural";

export const AZURE_SWEDISH_VOICES: VoiceInfo[] = [
  { id: "sv-SE-SofieNeural", language: "sv-SE", description: "Kvinnlig neural röst (standard)" },
  { id: "sv-SE-MattiasNeural", language: "sv-SE", description: "Manlig neural röst" },
  { id: "sv-SE-HilleviNeural", language: "sv-SE", description: "Kvinnlig neural röst" },
];

export function escapeXml(s: string): string {
  return s.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]!);
}

export function buildSsml(text: string, opts: Pick<VoiceOptions, "voice" | "language" | "speed" | "volume">): string {
  const rate = `${Math.round((opts.speed - 1) * 100) >= 0 ? "+" : ""}${Math.round((opts.speed - 1) * 100)}%`;
  const volume = `${Math.round((opts.volume - 1) * 100) >= 0 ? "+" : ""}${Math.round((opts.volume - 1) * 100)}%`;
  return (
    `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${escapeXml(opts.language)}">` +
    `<voice name="${escapeXml(opts.voice)}"><prosody rate="${rate}" volume="${volume}">${escapeXml(text)}</prosody></voice></speak>`
  );
}

export function azureEndpoint(): string | undefined {
  if (process.env.AZURE_SPEECH_ENDPOINT) return process.env.AZURE_SPEECH_ENDPOINT.replace(/\/$/, "") + "/cognitiveservices/v1";
  if (process.env.AZURE_SPEECH_REGION) return `https://${process.env.AZURE_SPEECH_REGION}.tts.speech.microsoft.com/cognitiveservices/v1`;
  return undefined;
}

export class AzureEngine implements TtsEngine {
  readonly name = "azure";
  constructor(private readonly opts: VoiceOptions) {}

  cacheKey(): string {
    return `azure|${this.opts.voice}|${this.opts.language}|${this.opts.speed}|${this.opts.volume}`;
  }

  async synthesize(text: string, outFile: string): Promise<void> {
    const key = process.env.AZURE_SPEECH_KEY;
    const endpoint = azureEndpoint();
    if (!key || !endpoint) {
      throw new TtsSetupError("Azure kräver miljövariablerna AZURE_SPEECH_KEY och AZURE_SPEECH_REGION (eller AZURE_SPEECH_ENDPOINT).");
    }
    let lastErr: unknown;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const res = await fetch(endpoint, {
          method: "POST",
          headers: {
            "Ocp-Apim-Subscription-Key": key,
            "Content-Type": "application/ssml+xml",
            "X-Microsoft-OutputFormat": "riff-24khz-16bit-mono-pcm",
            "User-Agent": "agent-video",
          },
          body: buildSsml(text, this.opts),
        });
        if (res.status === 429 || res.status >= 500) {
          lastErr = new Error(`Azure svarade ${res.status}`);
          await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
          continue;
        }
        if (!res.ok) {
          const body = await res.text().catch(() => "");
          throw new TtsSetupError(`Azure TTS misslyckades (${res.status} ${res.statusText}). ${body.slice(0, 300)}`);
        }
        await writeFile(outFile, Buffer.from(await res.arrayBuffer()));
        return;
      } catch (err) {
        if (err instanceof TtsSetupError) throw err;
        lastErr = err;
        await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
      }
    }
    throw new Error(`Azure TTS misslyckades efter flera försök: ${(lastErr as Error)?.message}`);
  }

  async close(): Promise<void> {}
}
