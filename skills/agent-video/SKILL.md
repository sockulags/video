---
name: agent-video
description: Spela in och verifiera en narrerad demovideo (mp4 + GIF, med muspekare, klickeffekter, svensk berättarröst, undertexter och verifierade kontroller) av en webbapp – som bevis på att en ny feature fungerar eller som användarguide. Använd när användaren vill ha en video, demo, screencast, GIF eller guide av något som byggts, eller ett visuellt bevis på att något fungerar.
---

# Videoverifiering med agent-video

`agent-video` spelar in en webbapp utifrån ett YAML-manus och levererar `.mp4` och `.gif`
med muspekare, klickeffekter, svensk röst och undertexter. **Kontroller (`expect`) i
manuset gör videon till ett bevis**: stämmer inte appens beteende med det manuset påstår
avbryts inspelningen (avslutningskod 4) och ingen video skapas.

## Kommandot

`agent-video` i den här skillen betyder alltid:

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/plugin-run.mjs"
```

Skriv ut hela kommandot varje gång, även om `agent-video` finns i PATH: en annan installation
kan ha en annan version. Står `${CLAUDE_PLUGIN_ROOT}` kvar oersatt ovan (en annan agent än
Claude Code) är pluginroten katalogen två nivåer ovanför den här filens katalog.

Första körningen efter en installation eller uppdatering installerar beroendena och bygger
programmet, en eller två minuter. Ge det första kommandot minst 5 minuters timeout. Loggen
går till stderr, så `--json` ger fortfarande ren JSON på stdout.

## Arbetsgång – följ alla steg

1. **Installation** (en gång per dator): `agent-video doctor` → vid behov `agent-video setup`.
   `setup` laddar ner Piper och den svenska rösten till `%LOCALAPPDATA%\agent-video`
   (eller `~/.cache/agent-video`). Manusformatet beskrivs fullständigt i
   `${CLAUDE_PLUGIN_ROOT}/docs/MANUS.md`.

2. **Förstå vad som ska bevisas.** Läs ändringen. Formulera 2–5 påståenden som videon ska
   visa ("en ny uppgift hamnar överst", "räknaren ökar"). Varje påstående blir en `expect`.

3. **Utforska appen**: `agent-video explore <url eller manus.yaml>` listar klickbara element
   med färdiga selektorer och tar en skärmbild (titta på den). Använd dessa selektorer.

4. **Skriv manuset** (t.ex. `demo/feature.yaml`, se mall nedan). Validera:
   `agent-video validate demo/feature.yaml --json`

5. **Provkör snabbt** (ingen röst, 720p, ingen GIF behövs):
   `agent-video render demo/feature.yaml --preview --json -o demo/preview.mp4`
   - Kod 2: en handling misslyckades. Felet listar klickbara element – rätta selektorn.
   - Kod 4: en kontroll misslyckades. **Appen gör inte det du påstår.** Undersök och rätta
     appen (eller påståendet om det var fel) – sänk aldrig kontrollen för att få grönt.
   - Städa provkörningen: `agent-video clean demo/preview.mp4 --outputs`

6. **Rendera på riktigt**: `agent-video render demo/feature.yaml --json -o demo/feature.mp4`

7. **Granska bilderna – obligatoriskt.** `agent-video inspect demo/feature.mp4`
   (lägg till `--detail` för fler bilder per steg). Öppna översiktsbilden och varje stegs
   bild och kontrollera för VARJE steg:
   - Visar bilden det repliken säger? (rätt sida, rätt data, rätt resultat)
   - Är det viktiga synligt i bild – inte bortklippt av kamerans zoom eller dolt av undertexten?
   - Syns felmeddelanden, laddningssnurror, tomma listor eller testdata som inte borde synas?
   - Syns några personuppgifter eller hemligheter? Då får videon inte levereras.
   Hittar du fel: rätta manus eller app och gör om från steg 6.

8. **Städa granskningsbilderna**: `agent-video clean demo/feature.mp4`
   (tar bort bilder och felskärmbilder; videon, GIF:en och undertexterna behålls).

9. **Leverera** `demo/feature.mp4` och `demo/feature.gif` (GIF:en passar i PR-beskrivningar
   och chatt, under 10 MB). Nämn vilka kontroller som gick igenom (står i `demo/feature.json`).
   Nämn också om `eval` användes (listas i rapporten) – den ändrar sidan utan att det syns.

## Manusmall

```yaml
title: "Ny funktion: <namn>"
url: http://localhost:5173
server:                      # ta bort om appen redan körs
  command: npm run dev
  url: http://localhost:5173
  cwd: ..                    # relativt manusfilen
  reuseExisting: false       # videon är ett bevis: spela aldrig in en app du inte startade
setup:                       # ta bort om appen saknar inloggning
  module: login.mjs          # körs utanför bild, se docs/MANUS.md
hide: "<selektor>"           # t.ex. utvecklingsserverns märke – ta bort om inget ska döljas
steps:
  - do:
      - card: "<Funktionens namn>"
        subtitle: "<En mening om nyttan>"
    say: "I den här videon visar vi <vad>."

  - say: "<Förklara vad som görs och varför.>"
    do:
      - type: "<text>"
        into: "role=textbox[name='<fält>']"
      - click: "role=button[name='<Knapptext>']"

  - say: "<Beskriv resultatet.>"
    do:
      - expect: "<selektor för resultatet>"
        text: "<det som ska stå där>"
        label: "<kort text i den gröna brickan>"
```

## Handlingar

Interaktion: `goto`, `click` (`double`, `button`), `hover`, `moveTo`, `type` (+ `into`),
`typeSecret` (miljövariabel, + `into`), `press`, `select` (+ `option`), `check`, `uncheck`,
`upload` (+ `files`, `target`), `scroll`, `closeTab`.
Kontroller: `expect` (+ `text`, `count`, `value`, `checked`), `expectNot`, `expectUrl`.
Visning: `highlight` (+ `label`), `card` (+ `subtitle`).
Väntan: `wait`, `waitFor`, `waitForUrl`, `waitForAnimations`. Nödutgång: `eval`.

Element i iframes: `"iframe#betalning >>> role=button[name='Betala']"`.
Länkar som öppnar ny flik följs automatiskt; `closeTab: true` går tillbaka.

## Riktlinjer

- **Varje påstående i en replik ska ha en `expect`** i samma eller nästa steg.
- **Repliker**: korta, talspråkliga meningar på svenska, max cirka två per steg. Säg *varför*.
- **Selektorer**: använd dem `explore` föreslår. `role=…[name=…]` före `#id` före `text=`.
- **Testdata**: börja från ett känt läge (seedad databas, `setup` eller `storageState` för
  inloggning, `typeSecret` för lösenord). Visa aldrig riktiga personuppgifter.
- **Det som klickas syns i bild.** Inspelaren scrollar själv in målet för varje handling, även
  när en scrollbar yta klipper det eller en fast sidfot ligger över det. Lägg inte till egna
  `scroll` för det. Ser du i granskningen ett klick på något som inte syns, är det ett fel i
  inspelaren: säg det till användaren.
- **Inloggning hör hemma i `setup`**, inte i stegen: den körs utanför bild och videon börjar
  inloggad. Nämn i leveransen vad `setup` gjorde och vad `hide` dolde (står i rapporten).
- **Rätt app**: med `reuseExisting: false` startar körningen appen själv. Står det
  `"started": false` under `server` i rapporten är videon inget bevis för din ändring.
- **Kameran** zoomar lugnt in när det som händer är litet. Använd `camera: wide` på ett steg
  om översikten är viktig där, eller `camera: { zoom: off }` för hela videon.
- **Längd**: 30–90 sekunder för en feature. Använd `pace: slow` för guider till ovana användare.
- **Städa alltid** efter dig: `agent-video clean <video>` efter granskning och
  `--outputs` för provkörningar. Tillfälliga filer rensas annars automatiskt efter 24 h.
