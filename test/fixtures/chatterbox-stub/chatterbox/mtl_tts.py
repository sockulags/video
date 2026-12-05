"""Låtsas-Chatterbox för testerna (se README.md)."""
import json
import os

import numpy as np

import torch


def _log(**entry):
    path = os.environ.get("CHATTERBOX_STUB_LOG")
    if path:
        with open(path, "a", encoding="utf-8") as f:
            f.write(json.dumps(entry) + "\n")


class ChatterboxMultilingualTTS:
    sr = 24000

    def __init__(self, device):
        self.device = device
        self.conds = "inbyggd"

    @classmethod
    def from_pretrained(cls, device):
        _log(call="from_pretrained", device=device)
        return cls(device)

    def prepare_conditionals(self, wav_fpath, exaggeration=0.5):
        _log(call="prepare_conditionals", ref=wav_fpath)
        self.conds = "ref:" + wav_fpath

    def generate(self, text, language_id, audio_prompt_path=None, exaggeration=0.5, cfg_weight=0.5, temperature=0.8):
        _log(call="generate", text=text, language=language_id, conds=self.conds, seed=torch.last_seed,
             exaggeration=exaggeration, cfg_weight=cfg_weight, temperature=temperature)
        if "KRASCH" in text:
            raise RuntimeError("låtsasfel")
        seconds = 0.4 + 0.06 * len(text)
        t = np.arange(int(self.sr * seconds)) / self.sr
        return torch.Tensor(0.3 * np.sin(2 * np.pi * 220 * t)[None, :])
