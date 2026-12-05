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
  z
    .object({
      typeSecret: z
        .string()
        .regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
        .describe("Namnet på en miljövariabel vars värde skrivs (t.ex. ett lösenord). Värdet hamnar aldrig i manus, loggar eller rapport."),
      into: selector,
    })
    .strict(),
  z
    .object({
      upload: selector.describe('Filfältet (input[type=file]), t.ex. "input[type=file]".'),
      files: z.array(z.string()).min(1).describe("Filer att ladda upp, relativt manuset."),
      target: selector.optional().describe("Synligt element att peka på (t.ex. en uppladdningsknapp) om filfältet är dolt."),
    })
    .strict(),
  z.object({ closeTab: z.literal(true).describe("Stäng aktuell flik och gå tillbaka till föregående.") }).strict(),
  z
    .object({ waitForAnimations: z.literal(true).describe("Vänta tills sidans animationer är klara (max 5 s).") })
    .strict(),
  z
    .object({
      expect: selector.describe("KONTROLL: elementet måste synas. Misslyckas den avbryts inspelningen (kod 4)."),
      text: z.string().optional().describe("…och innehålla denna text."),
      count: z.number().int().nonnegative().optional().describe("…och exakt så här många synliga element ska matcha."),
      value: z.string().optional().describe("…och fältets värde ska vara exakt detta."),
      checked: z.boolean().optional().describe("…och vara ikryssad (true) eller inte (false)."),
      label: z.string().optional().describe("Text i verifieringsbrickan i videon (standard: genereras)."),
      show: z.boolean().optional().describe("Visa verifieringen i videon (standard true)."),
      timeout: z.number().positive().optional().describe("Sekunder att vänta på att villkoret uppfylls (standard 10)."),
    })
    .strict(),
  z
    .object({
      expectNot: selector.describe("KONTROLL: inget synligt element får matcha (t.ex. ett borttaget objekt eller ett felmeddelande)."),
      label: z.string().optional(),
      show: z.boolean().optional(),
      timeout: z.number().positive().optional(),
    })
    .strict(),
  z
    .object({
      expectUrl: z.string().describe("KONTROLL: URL:en måste innehålla denna text."),
      label: z.string().optional(),
      show: z.boolean().optional(),
      timeout: z.number().positive().optional(),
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
    camera: z
      .enum(["auto", "wide"])
      .optional()
      .describe('"auto" (standard): zooma in på det som händer om det är litet. "wide": visa hela fönstret i detta steg.'),
  })
  .strict()
  .refine((s) => s.say !== undefined || (s.do !== undefined && s.do.length > 0) || s.caption !== undefined, {
    message: "Ett steg måste ha minst `say`, `caption` eller `do`.",
  });

export type Step = z.infer<typeof StepSchema>;

export const VoiceSchema = z
  .object({
    provider: z
      .enum(["piper", "azure", "windows", "chatterbox", "none"])
      .optional()
      .describe(
        '"piper" (standard, lokal neural röst), "azure" (Azure AI Speech, kräver nyckel), "windows" (Windows inbyggda röster), "chatterbox" (lokal röstkloning, kräver helst NVIDIA-grafikkort), "none" (tyst, uppskattad tid – för snabba provkörningar).',
      ),
    voice: z
      .string()
      .optional()
      .describe('Röstnamn. Piper: "sv_SE-alma-medium" (standard), "sv_SE-lisa-medium", "sv_SE-nst-medium". Azure: "sv-SE-SofieNeural". Windows: del av röstnamnet. Chatterbox: sökväg (relativt manuset) till ett ljudklipp på 5–15 s med rösten som ska klonas.'),
    language: z.string().optional().describe('Språkkod, standard "sv-SE".'),
    speed: z.number().min(0.5).max(2).optional().describe("Talhastighet, 1 = normal. 0.9 är lite lugnare."),
    volume: z.number().min(0).max(3).optional(),
    chatterbox: z
      .object({
        exaggeration: z.number().min(0).max(2).optional().describe("Inlevelse, 0.5 = neutralt (standard). Högre ger mer känsla."),
        cfgWeight: z.number().min(0).max(1).optional().describe("0.5 (standard). Lägre ger lugnare, långsammare tal."),
        temperature: z.number().min(0.05).max(2).optional().describe("Variation, 0.8 (standard). Lägre ger stabilare tal."),
        seed: z.number().int().min(0).optional().describe("Slumpfrö (standard 0). Byt för att få en ny tolkning av talet."),
      })
      .strict()
      .optional()
      .describe('Inställningar för provider "chatterbox".'),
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
    camera: z
      .object({
        zoom: z.enum(["auto", "off"]).optional().describe('"auto" (standard): kameran zoomar mjukt in på det som händer. "off": alltid helbild.'),
        maxZoom: z.number().min(1).max(3).optional().describe("Största förstoring (standard 1.6)."),
      })
      .strict()
      .optional(),
    music: z
      .object({
        file: z.string().describe("Ljudfil (mp3/wav/m4a) relativt manuset. Loopas och sänks automatiskt när rösten pratar."),
        volume: z.number().min(0).max(1).optional().describe("Volym när ingen pratar (standard 0.18)."),
        duckTo: z.number().min(0).max(1).optional().describe("Volym under tal, relativt `volume` (standard 0.35)."),
      })
      .strict()
      .optional(),
    preview: z
      .object({
        gif: z.boolean().optional().describe("Skapa en GIF-förhandsvisning (standard true)."),
        width: z.number().int().min(240).max(1920).optional().describe("GIF-bredd i pixlar (standard 800)."),
        fps: z.number().int().min(4).max(30).optional().describe("GIF-bildfrekvens (standard 12)."),
        maxMB: z.number().positive().optional().describe("Största GIF-storlek; krymps automatiskt (standard 10)."),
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
        ignoreHTTPSErrors: z
          .boolean()
          .optional()
          .describe("Godta ogiltiga certifikat, t.ex. en lokal testinloggning på https med självsignerat certifikat."),
      })
      .strict()
      .optional(),
    setup: z
      .object({
        module: z
          .string()
          .min(1)
          .optional()
          .describe(
            "JavaScript-modul (relativt manuset) vars default-export körs först: async ({ page, context, script, url, with, baseDir, fail }). För inloggning som behöver kod.",
          ),
        with: z.record(z.string(), z.unknown()).optional().describe("Värden som skickas till modulen, t.ex. vilken testanvändare som ska loggas in."),
        do: z.array(ActionSchema).optional().describe("Handlingar som utförs efter modulen, i ordning."),
      })
      .strict()
      .refine((s) => s.module !== undefined || (s.do !== undefined && s.do.length > 0), {
        message: "`setup` måste ha `module` eller `do`.",
      })
      .optional()
      .describe(
        "Förberedelse som körs innan inspelningen börjar och inte syns i videon, t.ex. inloggning. Körs före `url` öppnas och listas i rapporten.",
      ),
    hide: z
      .union([z.string().min(1), z.array(z.string().min(1)).min(1)])
      .optional()
      .describe("CSS-selektor(er) för element som aldrig ska synas i videon, t.ex. utvecklingsserverns märke. Listas i rapporten."),
    steps: z.array(StepSchema).min(1),
  })
  .strict();

export type Script = z.infer<typeof ScriptSchema>;

export function scriptJsonSchema(): unknown {
  return z.toJSONSchema(ScriptSchema, { unrepresentable: "any" });
}
