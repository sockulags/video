# agent-video

Gör narrerade demovideor av webbappar – byggd för att AI-agenter ska kunna
visa upp det de har byggt. Agenten skriver ett kort manus (YAML), kör ett
kommando och får en färdig `.mp4`:

- **Synlig muspekare** som rör sig mjukt och naturligt, med **klickeffekt**
- **Svensk berättarröst** (text till tal) som förklarar vad som händer
- **Undertexter** – inbrända i bilden, som valbart spår i mp4, och som `.srt`/`.vtt`
- **Behaglig takt**: talet syntetiseras först, så varje steg får exakt den tid
  repliken behöver – pekaren rör sig medan rösten berättar
- **Verifiering**: kontroller (`expect`) i manuset – stämmer inte appen med påståendet
  avbryts inspelningen. Godkända kontroller visas som gröna brickor i videon
- **Granskning**: `inspect` tar ut bilder per steg så att agenten kan kontrollera att
  videon visar det den påstår – och `clean` städar efteråt
- **GIF-förhandsvisning** under 10 MB, för PR:er och chatt
- Lugn kamera som zoomar in där det händer, valfri bakgrundsmusik som sänks under tal
- Titelkort, markeringar, tangentbrickor, ritade rullgardinsmenyer, flikar, iframes,
  filuppladdning och hemliga värden (lösenord) som aldrig loggas
- **Förberedelse utanför bild** (`setup`): logga in med en modul eller vanliga handlingar innan
  inspelningen börjar, och **dölj** (`hide`) det som inte hör till appen
- 1080p, H.264/AAC, normaliserad ljudnivå – spelas överallt

Inget gränssnitt: allt sker via kommandoraden eller ett Node-API, med
maskinläsbar JSON-utdata och tydliga felmeddelanden.

## Installation (Windows)

Krav: [Node.js 20+](https://nodejs.org) och [Python 3.9+](https://www.python.org/downloads/) (för den lokala rösten).

```powershell
winget install OpenJS.NodeJS.LTS Python.Python.3.12   # om de saknas
git clone https://github.com/sockulags/video.git agent-video
cd agent-video
npm install                 # bygger även projektet
npm install -g .            # gör kommandot `agent-video` tillgängligt överallt
agent-video setup           # en gång: laddar ner svensk röst + webbläsare
agent-video doctor          # kontrollera att allt är OK
```

`setup` skapar en isolerad Python-miljö med [Piper](https://github.com/OHF-Voice/piper1-gpl)
och laddar ner rösten `sv_SE-alma-medium` från Hugging Face till
`%LOCALAPPDATA%\agent-video`. ffmpeg följer med paketet. Om Playwrights Chromium
inte kan installeras används Microsoft Edge automatiskt.

Fungerar likadant på macOS och Linux (data hamnar i `~/.cache/agent-video`).

## Snabbstart

```powershell
agent-video init demo.yaml                      # exempelmanus att utgå från
agent-video explore http://localhost:5173       # vilka element finns, med selektorer
agent-video validate demo.yaml                  # kontrollera manuset
agent-video render demo.yaml --preview          # snabb provkörning utan röst
agent-video render demo.yaml -o demo.mp4        # den riktiga videon (+ demo.gif)
agent-video inspect demo.mp4                    # bilder per steg att granska
agent-video clean demo.mp4                      # städa granskningsbilderna
```

Prova med den medföljande demoappen:

```powershell
agent-video render examples/demo-app/demo.yaml -o out/demo.mp4
```

## Ett manus

```yaml
title: "Ny funktion: Filtrera uppgifter"
url: http://localhost:5173
server:                       # valfritt – startar appen och stänger den efteråt
  command: npm run dev
  url: http://localhost:5173
steps:
  - do:
      - card: "Filtrera uppgifter"
        subtitle: "Nytt i version 2.3"
    say: "I den här videon visar vi hur du filtrerar dina uppgifter."

  - say: "Vi skriver in en ny uppgift och trycker på Enter."
    do:
      - type: "Köpa mjölk"
        into: "#new-todo"
      - press: Enter

  - say: "Klicka på Klara för att bara se färdiga uppgifter."
    do:
      - click: "role=button[name='Klara']"
      - expect: ".todo-list li"          # kontroll – avbryter om den inte stämmer
        count: 2
        label: "Bara de klara visas"
```

Fullständig referens: **[docs/MANUS.md](docs/MANUS.md)**.

## Utdata

| Fil | Innehåll |
|-----|----------|
| `demo.mp4` | Videon (1920×1080, 30 fps, H.264/AAC, svenskt undertextspår) |
| `demo.gif` | Förhandsvisning för PR:er och chatt (under 10 MB) |
| `demo.srt`, `demo.vtt` | Undertexter |
| `demo.jpg` | Omslagsbild |
| `demo.json` | Tidslinje för steg och undertexter |

Med `--json` skrivs resultatet som en JSON-rad på stdout (loggar går till stderr):

```json
{"ok":true,"video":"C:\\...\\demo.mp4","srt":"...","duration":39.4,"width":1920,"height":1080,"steps":[...],"cues":[...]}
```

Rapporten säger också vad som gjordes utanför bild (`setup`), vad som doldes (`hidden`) och om
körningen själv startade appen (`server.started`).

Avslutningskoder: `0` ok · `1` fel i manuset · `2` fel under inspelningen (t.ex. en selektor
som inte hittas – en skärmbild sparas bredvid videon och felet listar klickbara element
på sidan) · `3` något är inte installerat · `4` en kontroll misslyckades (appen gör inte det
manuset påstår).

## Röster

| `voice.provider` | Röster | Kommentar |
|------------------|--------|-----------|
| `piper` (standard) | `sv_SE-alma-medium` (kvinna, standard), `sv_SE-nst-medium` (man), `sv_SE-lisa-medium` (kvinna) | Lokal neural röst, gratis, fungerar offline. `agent-video setup --voice sv_SE-nst-medium` för att hämta fler. |
| `azure` | `sv-SE-SofieNeural`, `sv-SE-MattiasNeural`, `sv-SE-HilleviNeural` | Högst kvalitet. Kräver en Azure Speech-resurs: sätt `AZURE_SPEECH_KEY` och `AZURE_SPEECH_REGION`. |
| `windows` | Installerade Windows-röster | Använder Windows egna röster (OneCore/SAPI). Kräver att svenska talpaketet är installerat. |
| `chatterbox` | Din egen röst – en sökväg till ett ljudklipp | Lokal röstkloning med [Chatterbox Multilingual](https://github.com/resemble-ai/chatterbox). Gratis och offline, men kräver helst ett NVIDIA-grafikkort. Se [Klona en röst](#klona-en-röst-chatterbox). |
| `none` | – | Tyst, med uppskattad taltid. För snabba provkörningar (`--preview`). |

Provlyssna: `agent-video say "Hej! Så här låter jag." -o prov.wav --voice sv_SE-nst-medium`

**Licenser.** Piper ([piper-tts](https://pypi.org/project/piper-tts/)) är GPL-3.0 och installeras
separat av `setup` – det länkas inte in i den här koden. Rösterna har egna licenser enligt
sina modellkort: `alma` CC BY 4.0 (ange källa, t.ex. "Röst: Piper alma, NST/Språkbanken,
CC BY 4.0"), `nst` CC0 (fri), `lisa` ingen angiven licens – undvik den för publicerat material
tills licensen är utredd. Azure- och Windows-röster följer Microsofts villkor.

### Klona en röst (Chatterbox)

`chatterbox` läser manuset med en röst som klonas från ett kort ljudklipp. Allt körs på din
egen dator. Installera en gång (kräver Python 3.10–3.13, helst 3.11):

```powershell
winget install Python.Python.3.11           # om den saknas
agent-video setup --provider chatterbox     # PyTorch med CUDA + chatterbox-tts + modellen (flera GB)
agent-video doctor                          # ska visa ditt grafikkort på Chatterbox-raden
```

Med ett NVIDIA-kort installeras PyTorch med CUDA, och då går det ungefär i realtid. Utan
grafikkort fungerar det också, men då tar det lång tid. Miljön och modellen hamnar i
`%LOCALAPPDATA%\agent-video` (`chatterbox-venv` och `huggingface`).

Spela in ett **referensklipp**: 5–15 sekunder tydligt tal i ett tyst rum, gärna i samma
tonläge som videon ska ha. Formatet spelar ingen roll (wav, mp3, m4a …). Provlyssna sedan:

```powershell
agent-video say "Hej! Så här låter min klonade röst." --provider chatterbox --voice min-röst.wav -o prov.wav
```

I manuset anges klippet relativt manusfilen:

```yaml
voice:
  provider: chatterbox
  voice: röster/min-röst.wav
  chatterbox:              # valfritt
    exaggeration: 0.5      # inlevelse, 0–2 (0.5 = neutralt)
    cfgWeight: 0.5         # 0–1, lägre ger lugnare tal
    temperature: 0.8       # lägre ger stabilare tal
    seed: 0                # byt om du vill höra en ny tolkning
```

Samma text, klipp och inställningar ger samma ljud, och allt cachas. Låter en replik fel,
skriv om den lite eller byt `seed`. `speed` fungerar som för de andra rösterna. Chatterbox
har ingen egen inställning för hastighet, så tempot ändras i efterhand utan att tonhöjden
påverkas. Utan `voice` används modellens inbyggda (engelska) röst.

**Bara röster du får använda.** Klona din egen röst, eller en röst vars ägare har gett sitt
tillstånd. Chatterbox (MIT-licens) lägger in ett osynligt vattenmärke
([Perth](https://github.com/resemble-ai/Perth)) i allt ljud den skapar.

Talet cachas, så att rendera om samma manus går fort. Vanliga förkortningar
("t.ex.", "bl.a.", "20 %") uttalas automatiskt som hela ord, medan undertexten
visar originaltexten.

## För agenter

Repot är också en Claude Code-plugin och en egen marketplace. Installera den i Claude Code:

```text
/plugin marketplace add sockulags/video
/plugin install agent-video@agent-video
```

Pluginet innehåller skillen [`skills/agent-video/SKILL.md`](skills/agent-video/SKILL.md), som
startar programmet med `node "${CLAUDE_PLUGIN_ROOT}/scripts/plugin-run.mjs"`. Den globala
installationen ovan behövs då inte. Första körningen installerar beroendena (`npm ci`) och
bygger programmet i pluginets katalog; efter det startar kommandot direkt. Rösten och
webbläsaren installeras som vanligt med `setup`.

Versionen i `.claude-plugin/plugin.json` och `.codex-plugin/plugin.json` ska vara densamma som
i `package.json`, annars ser Claude Code ingen uppdatering. `npm test` kontrollerar det.

Skillen fungerar också som instruktion för andra agenter.

## Node-API

```js
import { loadScriptFile, render } from "agent-video";
const script = await loadScriptFile("demo.yaml");
const result = await render(script, { out: "demo.mp4", baseDir: "." });
```

## Hur det fungerar

1. **Tal först.** Varje replik delas i meningar och syntetiseras (med cache). Rösten läser
   en hel mening i ett svep. En lång mening delas bara i textningen, och textningen byter i
   en paus i ljudet.
2. **Inspelning.** Playwright styr Chromium. Ett överlägg i en Shadow DOM ritar
   pekaren, klickeffekter och markeringar ovanpå appen utan att påverka den.
   Pekaren rör sig längs lätt böjda banor med mjuk acceleration; text skrivs med
   mänsklig rytm. Bildrutor fångas direkt från Chromium (CDP screencast) med
   tidsstämplar – skarpare än vanlig skärminspelning.
3. **Sammansättning.** Rösten mixas in på exakt de tidpunkter då replikerna
   startade under inspelningen; undertexterna renderas av Chromium som
   genomskinliga bilder och läggs ovanpå; ffmpeg kodar till H.264/AAC.

4. **Kamera, brickor och GIF.** Kameran planeras i efterhand utifrån var saker hände
   (se docs/MANUS.md) och utförs med ffmpeg. Undertexter och verifieringsbrickor
   läggs ovanpå efter kameran. Sist skapas en GIF med egen färgpalett.

Synken mellan bild, röst och undertext är verifierad i testerna till inom en
bildruta (33 ms). CI kör allt på både Windows och Linux.

## Utveckling

```bash
npm install
npm run build
npm test          # enhetstester + integrationstester (kräver Chromium och ffmpeg)
```

## Exempel

[`examples/demo-app/output/demo.mp4`](examples/demo-app/output/demo.mp4) är renderad från
[`examples/demo-app/demo.yaml`](examples/demo-app/demo.yaml) med standardinställningarna – 41 sekunder, fem godkända kontroller.

![Förhandsvisning](examples/demo-app/output/demo.gif)
