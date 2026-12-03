// Trava do Google Ads de ponta a ponta: o domínio ads.google.com é apontado para um servidor local
// (host-resolver-rules), e a extensão de dist/ roda no Chrome isolado.
// Cobrança é bloqueada sem perguntar; alteração pede confirmação numa caixa nativa da página.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { abrirChrome, rodarCasos, espera } from "./chrome-teste.mjs";

const html = readFileSync(resolve("tests/paginas/ads-falso.html"));
const srv = createServer((_, res) => { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); res.end(html); });
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const porta = srv.address().port;

const c = await abrirChrome("about:blank", { extraArgs: ["--host-resolver-rules=MAP ads.google.com 127.0.0.1"] });
const titulo = () => c.naPagina("document.title");
const ir = async () => {
  await c.naPagina("1");
  const r = await c.acao("navegar", { url: `http://ads.google.com:${porta}/aw/campaigns` });
  assert.ok(r.ok, r.error);
  await espera(1200);
};
// Responde a caixa de confirmação nativa da página (confirm) com o valor escolhido.
async function clicarEResponder(texto, aceitar) {
  const emVoo = c.acao("clicar_texto", { texto });
  await espera(1500);
  await c.pagina.enviar("Page.handleJavaScriptDialog", { accept: aceitar });
  return emVoo;
}

let falhas = 1;
try {
  await c.pagina.enviar("Page.enable");
  falhas = await rodarCasos([
    ["Google Ads: cobrança (Adicionar fundos) é bloqueada sem perguntar", async () => {
      await ir();
      const r = await c.acao("clicar_texto", { texto: "Adicionar fundos" });
      assert.equal(r.ok, false);
      assert.match(String(r.error ?? ""), /bloqueado/);
      assert.equal(await titulo(), "inicial");
    }],
    ["Google Ads: alteração pede confirmação e executa se o usuário aceita", async () => {
      await ir();
      const r = await clicarEResponder("Pausar campanha", true);
      assert.ok(r.ok, r.error);
      assert.equal(await titulo(), "pausou");
    }],
    ["Google Ads: alteração recusada pelo usuário não acontece", async () => {
      await ir();
      const r = await clicarEResponder("Pausar campanha", false);
      assert.equal(r.ok, false);
      assert.match(String(r.error ?? ""), /cancelado/);
      assert.equal(await titulo(), "inicial");
    }],
  ]);
} finally {
  await c.fechar();
  srv.close();
}
process.exit(falhas ? 1 : 0);
