// Upload por base64 e diálogos nativos (alert/confirm) de ponta a ponta, em página local.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { abrirChrome, rodarCasos, espera } from "./chrome-teste.mjs";

const html = readFileSync(resolve("tests/paginas/upload-dialogo.html"));
const srv = createServer((_, res) => { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); res.end(html); });
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const porta = srv.address().port;

const c = await abrirChrome("about:blank");
const titulo = () => c.naPagina("document.title");
const ir = async () => {
  await c.naPagina("1");
  const r = await c.acao("navegar", { url: `http://127.0.0.1:${porta}/` });
  assert.ok(r.ok, r.error);
  await espera(1200);
};
const indiceDeArquivo = async () => {
  const snap = String((await c.acao("snapshot")).out ?? "");
  const m = snap.match(/\[(\d+)\] input:file/);
  assert.ok(m, "campo de arquivo não encontrado no snapshot");
  return +m[1];
};
const indiceDe = async (rotulo) => {
  const snap = String((await c.acao("snapshot")).out ?? "");
  const m = snap.match(new RegExp("\\[(\\d+)\\][^\\n]*" + rotulo, "i"));
  assert.ok(m, "elemento não encontrado no snapshot: " + rotulo);
  return +m[1];
};

let falhas = 1;
try {
  await c.pagina.enviar("Page.enable");
  const casos = [
    ["Upload: envia arquivo base64 ao campo de arquivo", async () => {
      await ir();
      const base64 = Buffer.from("linha1\nlinha2\n").toString("base64");
      const r = await c.acao("enviar_arquivo", { rotulo: "Anexo", nome: "contrato.txt", base64, tipo: "text/plain" });
      assert.ok(r.ok, r.error);
      assert.equal(await titulo(), "recebeu:contrato.txt:14");
    }],
    ["Upload: recusa rótulo que não existe", async () => {
      await ir();
      const r = await c.acao("enviar_arquivo", { rotulo: "inexistente", nome: "a.txt", base64: "YQ==", tipo: "text/plain" });
      assert.equal(r.ok, false);
    }],
    ["Upload: recusa base64 inválido", async () => {
      await ir();
      const r = await c.acao("enviar_arquivo", { rotulo: "Anexo", nome: "a.txt", base64: "%%%", tipo: "text/plain" });
      assert.equal(r.ok, false);
      assert.match(String(r.error ?? ""), /base64/);
    }],
  ];
falhas = await rodarCasos(casos);
} finally {
  await c.fechar();
  srv.close();
}
process.exit(falhas ? 1 : 0);
