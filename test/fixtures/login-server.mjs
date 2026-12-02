// Liten testapp med inloggning: node login-server.mjs <port>
// "/" kräver en kaka och visar vem som är inloggad. "/login" sätter kakan.
// Sidan har ett märke (#dev-badge) av det slag en utvecklingsserver ritar. Märkets barn sätter
// sin egen visibility, som ett märke i en riktig app kan göra.
// Med en tredje parameter väntar servern så många millisekunder före varje svar.
import http from "node:http";

const port = Number(process.argv[2]);
const delay = Number(process.argv[3] ?? 0);
const page = (body) =>
  `<!doctype html><html lang="sv"><head><meta charset="utf-8"><title>Testapp</title></head><body>${body}<div id="dev-badge" style="position:fixed;right:8px;bottom:8px;background:#c00;color:#fff;padding:4px 8px"><span style="visibility:visible">DEV</span></div></body></html>`;

http
  .createServer(async (req, res) => {
    if (delay) await new Promise((r) => setTimeout(r, delay));
    const url = new URL(req.url, "http://x");
    const user = /(?:^|;\s*)user=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
    if (url.pathname === "/login" && req.method === "POST") {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        const form = new URLSearchParams(body);
        if (form.get("password") !== "hemligt-456") {
          res.writeHead(401, { "content-type": "text/html; charset=utf-8" }).end(page("<h1>Fel lösenord</h1>"));
          return;
        }
        res.writeHead(303, { "set-cookie": `user=${encodeURIComponent(form.get("user") ?? "")}; Path=/`, location: "/" }).end();
      });
      return;
    }
    if (url.pathname === "/login") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(
        page(
          `<h1>Logga in</h1><form method="post" action="/login"><label>Användare <input id="user" name="user"></label><label>Lösenord <input id="password" name="password" type="password"></label><button>Logga in</button></form>`,
        ),
      );
      return;
    }
    if (!user) {
      res.writeHead(303, { location: "/login" }).end();
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(
      page(`<h1>Start</h1><p id="who">Inloggad som ${decodeURIComponent(user)}</p><button id="hej">Säg hej</button><p id="out"></p><script>document.getElementById("hej").onclick=()=>{document.getElementById("out").textContent="Hej!"}</script>`),
    );
  })
  .listen(port, "127.0.0.1");
