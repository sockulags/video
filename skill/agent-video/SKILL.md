---
name: agent-video
description: Spela in en narrerad demovideo (mp4 med muspekare, klickeffekter, svensk berättarröst och undertexter) av en webbapp – som bevis på en ny feature eller som användarguide. Använd när användaren vill ha en video, demo, screencast eller guide av något som byggts.
---

# Demovideo med agent-video

`agent-video` spelar in en webbapp utifrån ett YAML-manus och levererar en färdig
`.mp4` med synlig muspekare, klickeffekter, svensk text-till-tal och undertexter.
Takten sköts automatiskt: varje steg varar tills repliken är uppläst.

## Arbetsgång

1. **Kontrollera installationen** (en gång per dator):
   `agent-video doctor` – om något saknas: `agent-video setup`.
2. **Ta reda på vad som ska visas.** Läs koden/ändringen. Planera 4–10 steg som
   berättar en historia: vad är nytt → hur används det → vilket resultat ger det.
3. **Se till att appen kan nås**: använd `server:` i manuset (startar t.ex.
   `npm run dev` och stänger den efteråt) eller en redan körande URL.
4. **Skriv manuset** (t.ex. `demo/feature.yaml`). Referens: `docs/MANUS.md` i
   agent-video-repot, eller `agent-video schema` för JSON Schema.
5. **Validera**: `agent-video validate demo/feature.yaml --json`
6. **Provkör snabbt** (ingen röst, lägre upplösning):
   `agent-video render demo/feature.yaml --preview --json -o demo/preview.mp4`
   Rätta selektorer tills den går igenom. Vid fel (kod 2) listar felet de
   klickbara element som finns på sidan, och en skärmbild sparas.
7. **Rendera på riktigt**:
   `agent-video render demo/feature.yaml --json -o demo/feature.mp4`
8. **Granska**: läs `demo/feature.json` (steg och undertexter med tider) och titta
   på omslagsbilden `demo/feature.jpg`. Kontrollera att varje steg visar det
   repliken påstår.
9. **Leverera** sökvägen till `.mp4` (och `.srt`) till användaren.

## Manusmall

```yaml
title: "Ny funktion: <namn>"
url: http://localhost:5173
server:                      # ta bort om appen redan körs
  command: npm run dev
  url: http://localhost:5173
  cwd: ..                    # relativt manusfilen
steps:
  - do:
      - card: "<Funktionens namn>"
        subtitle: "<En mening om nyttan>"
    say: "I den här videon visar vi <vad>."

  - say: "<Förklara vad som görs och varför.>"
    do:
      - click: "role=button[name='<Knapptext>']"

  - say: "<Beskriv resultatet.>"
    timing: before           # gör först, berätta sedan
    do:
      - waitFor: "text=<Något som visar resultatet>"
      - highlight: "<selektor för resultatet>"
        label: "<kort etikett>"
```

Handlingar: `goto`, `click` (`double`, `button`), `hover`, `moveTo`, `type` (+ `into`),
`press`, `select` (+ `option`), `check`, `uncheck`, `scroll`, `highlight` (+ `label`,
`duration`), `wait`, `waitFor`, `waitForUrl`, `card` (+ `subtitle`), `eval`.

## Riktlinjer för en bra video

- **Repliker**: korta, talspråkliga meningar på svenska. Säg *varför*, inte bara *vad*.
  Max cirka två meningar per steg. Förkortningar som "t.ex." uttalas automatiskt rätt.
- **Ett steg = en sak.** Låt rösten och handlingen höra ihop ("Vi klickar på Spara" +
  `click` på Spara).
- **Visa resultatet**: avsluta med `highlight` eller `waitFor` på det som ändrades.
- **Selektorer**: föredra `role=button[name="…"]`, sedan `[data-testid=…]`, sedan CSS.
  De måste matcha exakt ett element.
- **Testdata**: börja från ett känt läge (`eval: "localStorage.clear()"` + `goto`, eller
  ett seedat konto via `browser.storageState`). Visa aldrig riktiga personuppgifter
  eller hemligheter i videon.
- **Längd**: 30–90 sekunder för en feature, upp till några minuter för en guide.
- Använd `pace: slow` för guider till ovana användare.
