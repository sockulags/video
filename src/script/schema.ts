import { z } from "zod";

/**
 * Manusformatet som en agent skriver (YAML eller JSON).
 *
 * Grundidé: videon består av en lista "steg". Varje steg har (valfritt) en
 * berättarröst `say` och (valfritt) en lista med handlingar `do`. Tjänsten
 * syntetiserar talet i förväg, vet därför exakt hur länge varje replik är,
 * och ser till att steget varar tills både tal och handlingar är klara.
 * Det är det som ger videon en lugn, begriplig takt.
 */

const selector = z
  .string()
  .min(1)
  .describe(
    'Playwright-selektor, t.ex. "#spara", "text=Spara", \'role=button[name="Spara"]\' eller "[data-testid=save]".',
  );

const point = z.object({ x: z.number(), y: z.number() }).describe("Koordinat i CSS-pixlar relativt viewporten.");

export const ActionSchema = z.union([
  z
    .object({ goto: z.string().min(1).describe("URL eller sökväg (relativ till `url` i manuset).") })
    .strict(),
  z
    .object({
      click: selector,
      button: z.enum(["left", "right", "middle"]).optional(),
      double: z.boolean().optional().describe("Dubbelklick."),
    })
    .strict(),
  z.object({ hover: selector }).strict(),
  z
    .object({
      moveTo: z.union([selector, point]).describe("Flytta muspekaren utan att klicka (för att peka på något)."),
    })
    .strict(),
  z
    .object({
      type: z.string().describe("Text att skriva, tecken för tecken som en människa."),
      into: selector.optional().describe("Fält att klicka i först. Utelämna för att skriva i fältet som har fokus."),
      clear: z.boolean().optional().describe("Töm fältet innan (standard: true när `into` anges)."),
    })
    .strict(),
  z
    .object({ press: z.string().min(1).describe('Tangent eller kombination, t.ex. "Enter", "Tab", "Control+A".') })
    .strict(),
  z
    .object({
      select: selector.describe("<select>-element."),
      option: z.string().describe("Värde eller synlig text för alternativet."),
    })
    .strict(),
  z
    .object({
      check: selector.describe("Kryssruta/radioknapp som ska bli ikryssad (klickas bara om den inte redan är det)."),
    })
    .strict(),
  z.object({ uncheck: selector }).strict(),
  z
    .object({
      scroll: z
        .union([selector, z.object({ y: z.number() }).strict()])
        .describe("Mjukscrolla till ett element, eller `{ y: 400 }` för att scrolla relativt."),
    })
    .strict(),
  z
    .object({
      highlight: selector.describe("Rita en markering runt elementet."),
      duration: z.number().positive().optional().describe("Sekunder (standard 2)."),
      label: z.string().optional().describe("Kort etikett som visas vid markeringen."),
    })
    .strict(),
  z.object({ wait: z.number().nonnegative().describe("Vänta så här många sekunder.") }).strict(),
  z
    .object({
      waitFor: selector.describe("Vänta tills elementet är synligt."),
      timeout: z.number().positive().optional().describe("Sekunder (standard 15)."),
    })
    .strict(),
  z
    .object({
      waitForUrl: z.string().describe("Vänta tills URL:en innehåller denna text."),
      timeout: z.number().positive().optional(),
    })
    .strict(),
  z
    .object({
      card: z.string().describe("Rubrik på ett helskärmskort (titel-/kapitelskylt)."),
      subtitle: z.string().optional(),
      duration: z.number().positive().optional().describe("Minsta visningstid i sekunder (standard 2.5)."),
    })
    .strict(),
  z
    .object({
      eval: z
        .string()
        .describe("JavaScript som körs i sidan (nödutgång, t.ex. för att återställa testdata). Syns inte i videon."),
    })
    .strict(),
]);

export type Action = z.infer<typeof ActionSchema>;

export const StepSchema = z
  .object({
    say: z
      .string()
      .optional()
      .describe("Berättarröst för steget. Visas även som undertext. Skriv som du pratar: korta, tydliga meningar."),
    caption: z
      .string()
      .optional()
      .describe("Valfri annan undertext än det som sägs (standard: samma som `say`)."),
    do: z.array(ActionSchema).optional().describe("Handlingar som utförs i steget, i ordning."),
    timing: z
      .enum(["with", "before", "after"])
      .optional()
      .describe(
        '"with" (standard): tal och handlingar startar samtidigt. "before": handlingarna görs först, sedan berättas resultatet. "after": berätta först, gör sedan.',
      ),
    pause: z.number().nonnegative().optional().describe("Extra paus i sekunder efter steget."),
  })
  .strict()
  .refine((s) => s.say !== undefined || (s.do !== undefined && s.do.length > 0) || s.caption !== undefined, {
    message: "Ett steg måste ha minst `say`, `caption` eller `do`.",
  });

export type Step = z.infer<typeof StepSchema>;

export const VoiceSchema = z
  .object({
    provider: z
      .enum(["piper", "azure", "windows", "none"])
      .optional()
      .describe(
        '"piper" (standard, lokal neural röst), "azure" (Azure AI Speech, kräver nyckel), "windows" (Windows inbyggda röster), "none" (tyst, uppskattad tid – för snabba provkörningar).',
      ),
    voice: z
      .string()
      .optional()
      .describe('Röstnamn. Piper: "sv_SE-alma-medium" (standard), "sv_SE-lisa-medium", "sv_SE-nst-medium". Azure: "sv-SE-SofieNeural". Windows: del av röstnamnet.'),
    language: z.string().optional().describe('Språkkod, standard "sv-SE".'),
    speed: z.number().min(0.5).max(2).optional().describe("Talhastighet, 1 = normal. 0.9 är lite lugnare."),
    volume: z.number().min(0).max(3).optional(),
  })
  .strict();

export const ScriptSchema = z
  .object({
    title: z.string().optional().describe("Videons titel (metadata)."),
    url: z.string().optional().describe("Bas-URL som öppnas innan första steget, t.ex. http://localhost:5173."),
    viewport: z
      .object({ width: z.number().int().min(320).max(3840), height: z.number().int().min(240).max(2160) })
      .strict()
      .optional()
      .describe("Webbläsarfönstrets storlek i CSS-pixlar (standard 1280x720)."),
    scale: z
      .number()
      .min(1)
      .max(3)
      .optional()
      .describe("Pixeltäthet. 1280x720 med scale 1.5 ger en skarp 1920x1080-video (standard 1.5)."),
    fps: z.number().int().min(15).max(60).optional().describe("Bildfrekvens i utdata (standard 30)."),
    pace: z
      .enum(["slow", "normal", "fast"])
      .optional()
      .describe("Övergripande tempo för muspekare, skrivande och pauser (standard normal)."),
    voice: VoiceSchema.optional(),
    subtitles: z
      .object({
        burnIn: z.boolean().optional().describe("Bränn in undertexterna i bilden (standard true)."),
        embed: z.boolean().optional().describe("Lägg även undertexterna som valbart spår i mp4 (standard true)."),
        fontSize: z.number().positive().optional().describe("Textstorlek i CSS-pixlar relativt viewporten (standard 26)."),
        position: z.enum(["bottom", "top"]).optional(),
      })
      .strict()
      .optional(),
    cursor: z
      .object({
        size: z.number().positive().optional().describe("Pekarens storlek (standard 1.2)."),
        clickColor: z.string().optional().describe("CSS-färg för klickeffekten."),
      })
      .strict()
      .optional(),
    server: z
      .object({
        command: z.string().min(1).describe('Kommando som startar appen, t.ex. "npm run dev". Körs i ett skal.'),
        url: z.string().describe("URL som ska svara när servern är redo (oftast samma som `url`)."),
        cwd: z.string().optional().describe("Katalog att köra kommandot i, relativt manuset (t.ex. repots rot)."),
        timeout: z.number().positive().optional().describe("Max väntetid i sekunder (standard 120)."),
        reuseExisting: z.boolean().optional().describe("Återanvänd en server som redan svarar (standard true)."),
        env: z.record(z.string(), z.string()).optional(),
      })
      .strict()
      .optional()
      .describe("Starta appens utvecklingsserver före inspelningen och stäng den efteråt."),
    browser: z
      .object({
        channel: z
          .string()
          .optional()
          .describe('"chromium" (standard, Playwrights), "msedge" eller "chrome" (installerad webbläsare – bra på Windows).'),
        headless: z.boolean().optional(),
        colorScheme: z.enum(["light", "dark"]).optional(),
        locale: z.string().optional(),
        storageState: z.string().optional().describe("Sökväg till Playwright storageState-fil (inloggad session)."),
      })
      .strict()
      .optional(),
    steps: z.array(StepSchema).min(1),
  })
  .strict();

export type Script = z.infer<typeof ScriptSchema>;

export function scriptJsonSchema(): unknown {
  return z.toJSONSchema(ScriptSchema, { unrepresentable: "any" });
}
