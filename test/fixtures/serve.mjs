// Minimal statisk server för tester: node serve.mjs <katalog> <port>
import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
const [dir, port] = [process.argv[2], Number(process.argv[3])];
http
  .createServer(async (req, res) => {
    const p = path.join(dir, decodeURIComponent(new URL(req.url, "http://x").pathname).replace(/\/$/, "/index.html"));
    try {
      res.writeHead(200, { "content-type": p.endsWith(".html") ? "text/html; charset=utf-8" : "application/octet-stream" });
      res.end(await readFile(p));
    } catch {
      res.writeHead(404).end();
    }
  })
  .listen(port, "127.0.0.1");
