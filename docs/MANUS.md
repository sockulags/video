# Manusformatet

Ett manus är en YAML- eller JSON-fil som beskriver videon. Kontrollera alltid
manuset med `agent-video validate manus.yaml` innan du renderar. Hela schemat
finns som JSON Schema via `agent-video schema`.

```yaml
title: "Ny funktion: Export till Excel"   # metadata i mp4-filen
url: http://localhost:5173                 # öppnas före första steget
server:                                    # valfritt: starta appen åt dig
  command: npm run dev
  url: http://localhost:5173
  cwd: ..                                  # relativt manusfilen
  reuseExisting: false                     # vägra spela in en app som redan svarar
setup:                                     # valfritt: körs utanför bild före inspelningen
  module: login.mjs
  with: { user: admin-1 }
hide: "nextjs-portal"                      # element som aldrig ska synas i videon
viewport: { width: 1280, height: 720 }     # CSS-pixlar (standard)
scale: 1.5                                 # 1280x720 × 1.5 = 1920x1080-video (standard)
fps: 30
pace: normal                               # slow | normal | fast
voice:
  provider: piper                          # piper | azure | windows | chatterbox | none
  voice: sv_SE-alma-medium                 # chatterbox: sökväg till ett ljudklipp att klona
  speed: 1.0                               # 0.9 = lite lugnare
camera:
  zoom: auto                               # auto | off – lugn inzoomning där det händer
  maxZoom: 1.5
music:
  file: musik.mp3                          # valfritt: sänks automatiskt under tal
  volume: 0.18
preview:
  gif: true                                # GIF-förhandsvisning (standard)
  width: 800
  fps: 12
  maxMB: 10
subtitles:
  burnIn: true                             # inbrända undertexter (standard)
  embed: true                              # valbart undertextspår i mp4 (standard)
  fontSize: 26
  position: bottom                         # bottom | top
cursor:
  size: 1.2
  clickColor: "#ff8a00"
browser:
  channel: chromium                        # chromium | msedge | chrome
  colorScheme: light
  storageState: auth.json                  # inloggad session (Playwright storageState)
  ignoreHTTPSErrors: true                  # godta t.ex. en lokal testinloggning med självsignerat certifikat
steps:
  - say: "Det här sägs av rösten och visas som undertext."
    do:
      - click: "role=button[name='Exportera']"
```

## Förberedelse utanför bild

`setup` körs efter att appen har startat och innan `url` öppnas. Ingenting av det spelas in,
så videon börjar till exempel redan inloggad. Det finns två former, och de går att kombinera
(modulen körs först):

```yaml
setup:
  module: login.mjs            # relativt manuset
  with: { user: admin-1 }      # skickas till modulen
  do:                          # vanliga handlingar, samma som i ett steg
    - goto: /login
    - type: "anna"
      into: "#user"
    - typeSecret: APP_PASSWORD
      into: "#password"
    - click: "role=button[name='Logga in']"
    - waitFor: "text=Välkommen"
```

Modulen har en default-export som får sidan och manuset:

```js
export default async function ({ page, context, script, url, with: values, baseDir, fail, secret }) {
  secret(process.env.APP_PASSWORD);            // maskeras i fel och rapport
  await page.goto(new URL("/login", url).toString());
  // … logga in …
  if (!ok) fail("Inloggningen kom inte tillbaka till appen.");
}
```

- Misslyckas förberedelsen avbryts körningen med **kod 2** och en skärmbild. Det är inget
  verifieringsfel: appen har inte motbevisat något påstående, den gick bara inte att förbereda.
- Kontroller (`expect`) i `setup` väntar och avbryter som vanligt, men räknas inte som bevis
  och ger ingen bricka.
- Rapporten (`video.json` → `setup`) listar modulen och handlingarna, eftersom de ändrar
  läget utan att det syns. Hemliga värden maskeras.
- `explore` och `--preview` kör samma förberedelse.

## Dölj element

`hide` tar en CSS-selektor eller en lista. Elementen döljs på varje sida och efter varje
navigering, även i nya flikar. Använd det för sådant som inte hör till appen, till exempel
utvecklingsserverns märke. Elementets barn döljs också, även om de sätter sin egen synlighet.
Ett dolt element räknas som osynligt av `expect`, så dölj aldrig något som ett påstående
handlar om. En selektor som webbläsaren inte kan tolka avbryter körningen (kod 2) i stället för
att hoppas över. Rapporten listar det som doldes under `hidden`.

## Vilken app spelades in?

`server.reuseExisting` är `true` som standard: svarar något redan på adressen spelas det in.
Det är bekvämt, men appen kan då vara en annan utcheckning än den du har ändrat. Sätt
`reuseExisting: false` när videon ska vara ett bevis. Då startar körningen alltid appen
själv. Den avbryter (kod 2) om något redan lyssnar på porten i `server.url` eller `url`, även
en app som svarar långsamt eller med fel. Välj då en annan port, och stäng aldrig en app som du
inte själv har startat. Rapporten säger vilket det blev: `server.started` är `true` när
körningen startade appen, och `server.cwd` är katalogen som kommandot kördes i. Kontrollera
att det är utcheckningen med din ändring.

## Steg

Varje steg har en replik och/eller handlingar:

| Fält      | Betydelse |
|-----------|-----------|
| `say`     | Det rösten säger. Rösten läser en hel mening i ett svep. Visas också som undertext, och en lång mening delas då bara i textningen. |
| `caption` | Valfri undertext som skiljer sig från `say` (eller undertext utan röst). |
| `do`      | Lista med handlingar som utförs i ordning. |
| `timing`  | `with` (standard): tal och handlingar startar samtidigt – pekaren börjar röra sig strax efter att rösten börjat. `after`: säg först, gör sedan ("Nu ska vi klicka på Spara."). `before`: gör först, berätta sedan om resultatet ("Som du ser sparades filen."). |
| `pause`   | Extra paus i sekunder efter steget. |
| `camera`  | `wide` visar hela fönstret i detta steg (standard `auto`). |

**Takten sköts automatiskt.** Talet syntetiseras innan inspelningen börjar, så
tjänsten vet exakt hur lång varje replik är. Ett steg varar tills både repliken
och handlingarna är klara, plus en kort paus. Du behöver alltså inte lägga in
`wait` för att rösten ska hinna prata klart.

## Handlingar

| Handling | Exempel | Vad som händer |
|----------|---------|----------------|
| `goto` | `- goto: /installningar` | Navigerar (relativt `url`). |
| `click` | `- click: "#spara"` | Pekaren glider dit, vilar kort, klickeffekt, klick. `double: true` för dubbelklick, `button: right` för högerklick. |
| `hover` | `- hover: "text=Meny"` | Pekaren glider dit och hovrar (öppnar t.ex. menyer). |
| `moveTo` | `- moveTo: ".diagram"` eller `- moveTo: { x: 640, y: 360 }` | Pekar på något utan att klicka. |
| `type` | `- type: "Anna Svensson"`<br>`  into: "#namn"` | Klickar i fältet, tömmer det och skriver tecken för tecken. Utan `into` skrivs i fältet som har fokus. `clear: false` behåller befintlig text. |
| `press` | `- press: Enter` / `- press: Control+S` | Trycker tangent. Tangenten visas som en bricka överst i bild. |
| `select` | `- select: "#land"`<br>`  option: "Sverige"` | Väljer i `<select>` (värde eller synlig text). En ritad rullgardinsmeny visas eftersom webbläsarens egen inte syns i inspelningen. |
| `check` / `uncheck` | `- check: "#villkor"` | Kryssar i/ur – klickar bara om det behövs. |
| `scroll` | `- scroll: "#prisplaner"` eller `- scroll: { y: 600 }` | Mjukscrollar till ett element, eller relativt (i den scrollbara yta pekaren står över). |
| `highlight` | `- highlight: ".total"`<br>`  label: "Summa"`<br>`  duration: 2` | Ritar en markering med valfri etikett och tonar ner resten. |
| `typeSecret` | `- typeSecret: APP_PASSWORD`<br>`  into: "#losenord"` | Skriver värdet av en miljövariabel. Värdet maskeras (•••) i rapport, loggar och felmeddelanden. I ett lösenordsfält syns prickar; i ett vanligt fält fylls värdet i direkt. |
| `upload` | `- upload: "input[type=file]"`<br>`  files: [bild.png]`<br>`  target: "role=button[name='Välj fil']"` | Laddar upp filer (relativt manuset). Pekaren klickar på `target` om filfältet är dolt. |
| `closeTab` | `- closeTab: true` | Stänger aktuell flik och går tillbaka. (Nya flikar som öppnas av en handling följs automatiskt.) |
| `wait` | `- wait: 1.5` | Väntar (sekunder). |
| `waitForAnimations` | `- waitForAnimations: true` | Väntar tills animationer är klara (görs även automatiskt efter klick). |
| `waitFor` | `- waitFor: "text=Sparat"` | Väntar tills ett element syns (t.ex. efter en laddning). `timeout` i sekunder. |
| `waitForUrl` | `- waitForUrl: "/klart"` | Väntar tills URL:en innehåller texten. |
| `card` | `- card: "Ny funktion"`<br>`  subtitle: "Version 2.3"` | Helskärms titelkort. Ligger det först i videon börjar videon direkt på kortet. |
| `eval` | `- eval: "localStorage.clear()"` | Kör JavaScript i sidan (syns inte). Nödutgång för att t.ex. återställa testdata. |

### Målet scrollas in i bild

Innan pekaren rör sig mot ett element (`click`, `hover`, `moveTo`, `type` med `into`, `select`,
`check`, `upload`, `highlight`) mjukscrollas elementet till mitten om det inte syns helt. Det
gäller också när elementet ligger inom fönstret men klipps av en scrollbar yta, eller när något
annat ligger över det, till exempel en fast sidfot. Klicket sker alltså aldrig på något som
tittaren inte ser. Du behöver ingen egen `scroll` före en handling.

## Kontroller – det som gör videon till ett bevis

Kontroller väntar (standard upp till 10 s) tills villkoret uppfylls. Uppfylls det inte
**avbryts inspelningen med kod 4**, en skärmbild sparas och ingen video skapas. När
kontrollen går igenom visas en grön bricka ("✓ …") i videon och en grön ram runt elementet.

| Kontroll | Exempel | Godkänd när |
|----------|---------|-------------|
| `expect` | `- expect: "#todos li:first-child"`<br>`  text: "Köpa mjölk"` | Minst ett synligt element matchar (och innehåller `text`). |
| | `  count: 3` | Exakt så många synliga element matchar. |
| | `  value: "Anna"` | Fältets värde är exakt detta. |
| | `  checked: true` | Kryssrutan är ikryssad. |
| `expectNot` | `- expectNot: "text=Felmeddelande"` | Inget synligt element matchar. |
| `expectUrl` | `- expectUrl: "/kvitto"` | URL:en innehåller texten. |

Gemensamma fält: `label` (text i brickan), `show: false` (verifiera utan att visa),
`timeout` (sekunder). "Synligt" betyder att elementet är renderat och inte dolt – även
om det är utscrollat ur bild.

Alla kontroller listas i rapporten (`video.json` → `checks`). `eval`-handlingar listas
under `evals`, eftersom de kan ändra sidan utan att det syns.

## Selektorer

Alla [Playwright-selektorer](https://playwright.dev/docs/other-locators) fungerar. Föredra i den här ordningen:

1. `role=button[name="Spara"]` – roll och tillgängligt namn (stabilast, läsbart)
2. `[data-testid=spara]` – test-id om appen har sådana
3. `#spara`, `.klass` – CSS
4. `text=Spara` – synlig text (kan matcha flera element)

Element i en iframe nås med ` >>> `: `"iframe#betalning >>> role=button[name='Betala']"`.

Kör `agent-video explore <url>` för att få en lista med färdiga selektorer för sidan.

En selektor i en handling måste matcha **exakt ett** element. Om den inte hittar något listar
felmeddelandet de klickbara element som faktiskt finns på sidan, med färdiga
selektorer att välja bland.

## Skrivtips för rösten

- Skriv som man pratar: korta meningar, en sak i taget.
- Berätta *varför* något görs, inte bara *vad* ("Vi filtrerar så att bara klara uppgifter syns").
- Skriv ut förkortningar och symboler som de ska uttalas ("till exempel" hellre än "t.ex.", "procent" hellre än "%").
- Långa meningar delas automatiskt i flera undertexter, men blir lättare att följa om du delar dem själv.

## Utdata

`agent-video render manus.yaml -o video.mp4` skapar:

| Fil | Innehåll |
|-----|----------|
| `video.mp4` | H.264 + AAC, 1080p30, normaliserat ljud (-16 LUFS), inbrända undertexter och ett valbart svenskt undertextspår. Spelas direkt i webbläsare, Teams, Slack och PowerPoint. |
| `video.srt` / `video.vtt` | Undertexter som separata filer. |
| `video.jpg` | Omslagsbild. |
| `video.gif` | Förhandsvisning (800 px, 12 fps, under 10 MB) – för PR-beskrivningar och chatt. |
| `video.json` | Tidslinje (steg, undertexter, kamerarörelser), godkända kontroller och använda `eval`. |

## Granskning och städning

```
agent-video inspect video.mp4 [--detail]   # bilder per steg ur den färdiga videon
agent-video clean video.mp4                # tar bort granskningsbilder och felskärmbilder
agent-video clean preview.mp4 --outputs    # tar även bort videofilerna (provkörningar)
agent-video clean --all [--tts-cache]      # alla tillfälliga filer
```

Tillfälliga filer hamnar i systemets temp-katalog och rensas även automatiskt: arbetskataloger
från avbrutna körningar efter 6 h, granskningsbilder efter 24 h, och röstcachen hålls under
500 MB (klipp som inte använts på 30 dagar tas bort).

## Kameran

Kameran zoomar mjukt in på det som händer, men är medvetet återhållsam:

- Efterföljande steg som ryms i samma vy blir en scen med **en** rörelse. Kameran följer aldrig pekaren.
- Den zoomar bara när det som händer är litet, och högst 1,5×.
- Titelkort och steg med `camera: wide` visar helbild.
- Övergångarna tar 1,2 s, och kameran står still minst 1,6 s mellan rörelser.

Undertexter och verifieringsbrickor ligger utanför kameran och syns alltid.
