#!/usr/bin/env node
import { main } from "../dist/cli.js";

main().catch((err) => {
  process.stderr.write(`\nFel: ${err?.stack ?? err}\n`);
  process.exit(2);
});
