"""Långlivad Piper-process: laddar röstmodellen en gång och syntetiserar sedan
en replik per JSON-rad på stdin. Svarar med en JSON-rad per uppdrag på stdout.

In:  {"id": 1, "text": "...", "out": "C:/.../x.wav", "length_scale": 1.0, "volume": 1.0}
Ut:  {"id": 1, "ok": true} eller {"id": 1, "ok": false, "error": "..."}
"""

import json
import sys
import wave


def main() -> int:
    # Windows använder annars cp1252 för pipes, vilket förstör å, ä och ö.
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")

    model = sys.argv[1]
    try:
        from piper import PiperVoice, SynthesisConfig
    except ImportError as err:  # pragma: no cover
        print(json.dumps({"id": 0, "ok": False, "error": f"piper-tts saknas: {err}"}), flush=True)
        return 1

    voice = PiperVoice.load(model)
    print(json.dumps({"id": 0, "ok": True, "ready": True, "sample_rate": voice.config.sample_rate}), flush=True)

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        job = {}
        try:
            job = json.loads(line)
            config = SynthesisConfig(
                length_scale=float(job.get("length_scale", 1.0)),
                volume=float(job.get("volume", 1.0)),
            )
            with wave.open(job["out"], "wb") as wav_file:
                voice.synthesize_wav(job["text"], wav_file, syn_config=config)
            print(json.dumps({"id": job.get("id"), "ok": True}), flush=True)
        except Exception as err:  # noqa: BLE001 – rapportera allt tillbaka till Node
            print(json.dumps({"id": job.get("id"), "ok": False, "error": repr(err)}), flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
