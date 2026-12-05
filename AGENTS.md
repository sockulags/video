# Utveckla agent-video

- Källkod i `src/` (TypeScript, ESM). Bygg med `npm run build` – CLI:t i `bin/` kör `dist/`.
- `npm test` kör enhetstester och integrationstester (Chromium + ffmpeg krävs; Piper krävs inte –
  integrationstesterna använder `voice.provider: none`).
- Struktur:
  - `src/script/` – manusschema (zod) och inläsning
  - `src/tts/` – röstmotorer (piper, azure, windows, chatterbox), textuppdelning och cache.
    Piper och Chatterbox körs som långlivade Python-processer (`scripts/*_worker.py`) via `src/tts/worker.ts`.
    Testerna kör Chatterbox-skriptet mot låtsasmoduler i `test/fixtures/chatterbox-stub/` (Python + numpy krävs).
  - `src/browser/` – överlägget (pekare, klickeffekt, kort), regissören (handlingar), inspelaren (CDP screencast)
  - `src/render/` – ljudmix, undertexter, ffmpeg-sammansättning
  - `src/render.ts` – huvudflödet; `src/cli.ts` – kommandoraden
- `scripts/windows_tts.ps1` måste vara ren ASCII (Windows PowerShell 5.1 läser filer utan BOM som ANSI).
- Allt som körs i sidan (`src/browser/overlay.ts`) serialiseras – inga referenser utanför funktionen.
- Användarsynliga texter är på svenska.
