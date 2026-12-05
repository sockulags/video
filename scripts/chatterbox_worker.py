"""Långlivad Chatterbox-process: laddar den flerspråkiga modellen en gång och
syntetiserar sedan en replik per JSON-rad på stdin. Svarar med en JSON-rad per
uppdrag på stdout.

Start: python chatterbox_worker.py [enhet]   (cuda | cpu | mps – standard: bästa tillgängliga)
       python chatterbox_worker.py --download   (hämtar bara modellen och avslutar)

In:  {"id": 1, "text": "...", "out": "C:/.../x.wav", "ref": "C:/.../röst.wav" eller "",
      "language": "sv", "exaggeration": 0.5, "cfg_weight": 0.5, "temperature": 0.8, "seed": 0}
Ut:  {"id": 1, "ok": true} eller {"id": 1, "ok": false, "error": "..."}

Tom "ref" betyder modellens inbyggda röst.
"""

import json
import random
import sys
import wave


def main() -> int:
    # Windows använder annars cp1252 för pipes, vilket förstör å, ä och ö.
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    # Biblioteken skriver ibland med print(). Protokollet behåller stdout för sig självt.
    proto = sys.stdout
    sys.stdout = sys.stderr

    def reply(msg):
        proto.write(json.dumps(msg) + "\n")
        proto.flush()

    try:
        import numpy as np
        import torch
        from chatterbox.mtl_tts import ChatterboxMultilingualTTS
    except ImportError as err:  # pragma: no cover
        reply({"id": 0, "ok": False, "error": f"chatterbox-tts saknas: {err}"})
        return 1

    if len(sys.argv) > 1 and sys.argv[1] == "--download":
        # Laddar modellen på processorn: hämtar filerna och visar att de går att läsa.
        ChatterboxMultilingualTTS.from_pretrained(device="cpu")
        print("Modellen är nedladdad.", file=sys.stderr)
        return 0

    device = sys.argv[1] if len(sys.argv) > 1 and sys.argv[1] else ""
    if not device:
        if torch.cuda.is_available():
            device = "cuda"
        elif getattr(torch.backends, "mps", None) and torch.backends.mps.is_available():
            device = "mps"
        else:
            device = "cpu"
    gpu = torch.cuda.get_device_name(0) if device == "cuda" and torch.cuda.is_available() else None

    try:
        model = ChatterboxMultilingualTTS.from_pretrained(device=device)
    except Exception as err:  # noqa: BLE001
        reply({"id": 0, "ok": False, "error": f"kunde inte ladda modellen: {err!r}"})
        return 1

    builtin = model.conds
    voices = {}  # referensklipp -> förberedda Conditionals

    reply({"id": 0, "ok": True, "ready": True, "device": device, "gpu": gpu, "sample_rate": model.sr})

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        job = {}
        try:
            job = json.loads(line)
            exaggeration = float(job.get("exaggeration", 0.5))
            ref = job.get("ref") or ""
            if ref:
                if ref not in voices:
                    model.prepare_conditionals(ref, exaggeration=exaggeration)
                    voices[ref] = model.conds
                model.conds = voices[ref]
            else:
                if builtin is None:
                    raise RuntimeError("modellen saknar inbyggd röst – ange ett referensklipp")
                model.conds = builtin

            # Samma text och samma frö ger samma ljud.
            seed = int(job.get("seed", 0))
            random.seed(seed)
            np.random.seed(seed)
            torch.manual_seed(seed)
            if device == "cuda":
                torch.cuda.manual_seed_all(seed)

            wav = model.generate(
                job["text"],
                language_id=job.get("language", "sv"),
                exaggeration=exaggeration,
                cfg_weight=float(job.get("cfg_weight", 0.5)),
                temperature=float(job.get("temperature", 0.8)),
            )
            samples = wav.squeeze().detach().cpu().numpy()
            pcm = (np.clip(samples, -1.0, 1.0) * 32767).astype("<i2")
            with wave.open(job["out"], "wb") as f:
                f.setnchannels(1)
                f.setsampwidth(2)
                f.setframerate(int(model.sr))
                f.writeframes(pcm.tobytes())
            reply({"id": job.get("id"), "ok": True})
        except Exception as err:  # noqa: BLE001 – rapportera allt tillbaka till Node
            reply({"id": job.get("id"), "ok": False, "error": repr(err)})
    return 0


if __name__ == "__main__":
    sys.exit(main())
