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
viewport: { width: 1280, height: 720 }     # CSS-pixlar (standard)
scale: 1.5                                 # 1280x720 × 1.5 = 1920x1080-video (standard)
fps: 30
pace: normal                               # slow | normal | fast
voice:
  provider: piper                          # piper | azure | windows | none
  voice: sv_SE-alma-medium
  speed: 1.0                               # 0.9 = lite lugnare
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
steps:
  - say: "Det här sägs av rösten och visas som undertext."
    do:
      - click: "role=button[name='Exportera']"
```

## Steg

Varje steg har en replik och/eller handlingar:

| Fält      | Betydelse |
|-----------|-----------|
| `say`     | Det rösten säger. Visas också som undertext, mening för mening. |
| `caption` | Valfri undertext som skiljer sig från `say` (eller undertext utan röst). |
| `do`      | Lista med handlingar som utförs i ordning. |
| `timing`  | `with` (standard): tal och handlingar startar samtidigt – pekaren börjar röra sig strax efter att rösten börjat. `after`: säg först, gör sedan ("Nu ska vi klicka på Spara."). `before`: gör först, berätta sedan om resultatet ("Som du ser sparades filen."). |
| `pause`   | Extra paus i sekunder efter steget. |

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
| `wait` | `- wait: 1.5` | Väntar (sekunder). |
| `waitFor` | `- waitFor: "text=Sparat"` | Väntar tills ett element syns (t.ex. efter en laddning). `timeout` i sekunder. |
| `waitForUrl` | `- waitForUrl: "/klart"` | Väntar tills URL:en innehåller texten. |
| `card` | `- card: "Ny funktion"`<br>`  subtitle: "Version 2.3"` | Helskärms titelkort. Ligger det först i videon börjar videon direkt på kortet. |
| `eval` | `- eval: "localStorage.clear()"` | Kör JavaScript i sidan (syns inte). Nödutgång för att t.ex. återställa testdata. |

## Selektorer

Alla [Playwright-selektorer](https://playwright.dev/docs/other-locators) fungerar. Föredra i den här ordningen:

1. `role=button[name="Spara"]` – roll och tillgängligt namn (stabilast, läsbart)
2. `[data-testid=spara]` – test-id om appen har sådana
3. `#spara`, `.klass` – CSS
4. `text=Spara` – synlig text (kan matcha flera element)

En selektor måste matcha **exakt ett** element. Om den inte hittar något listar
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
| `video.json` | Tidslinje: start/slut för varje steg och varje undertext. Bra för att kontrollera resultatet utan att titta på videon. |
