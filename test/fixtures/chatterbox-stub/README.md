Låtsasversioner av `chatterbox` och `torch` för testerna: samma API som arbetsskriptet
(`scripts/chatterbox_worker.py`) använder, men utan modell och grafikkort. `generate` ger en
ton vars längd följer texten och loggar varje anrop till filen i `CHATTERBOX_STUB_LOG`.
