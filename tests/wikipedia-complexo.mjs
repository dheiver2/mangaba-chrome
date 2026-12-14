// Teste complexo da EXTENSÃO Mangaba em site de conteúdo: Wikipédia (pt), sem login.
// Pesquisa pela caixa de busca, abre o artigo, rola até uma seção, segue um link interno,
// volta com o histórico e confere o título em cada etapa.
// Rodar com: node tests/wikipedia-complexo.mjs   (precisa de internet)
import assert from "node:assert/strict";
import { abrirChrome, rodarCasos, indice, espera } from "./chrome-teste.mjs";

const BASE = "https://pt.wikipedia.org/";
const c = await abrirChrome("about:blank");
const snap = () => c.acao("snapshot");
const titulo = () => c.naPagina("document.querySelector('#firstHeading')?.innerText || ''");
const url = () => c.naPagina("location.href");
const ir = async (u) => { const r = await c.acao("navegar", { url: u }); assert.ok(r.ok, r.error); await espera(2500); };

let falhas = 1;
try {
  falhas = await rodarCasos([
    ["Pesquisa pela caixa de busca e abre o artigo", async () => {
      await ir(BASE);
      const s = await snap();
      const campo = indice(s, (x) => x.tag === "input" && /Pesquisar/.test(x.texto || ""));
      assert.ok(Number.isInteger(campo), "caixa de pesquisa não apareceu");
      assert.ok((await c.acao("digitar", { i: campo, texto: "Planta baixa" })).ok, "não digitou na busca");
      assert.ok((await c.acao("tecla", { tecla: "Enter" })).ok, "Enter não enviou a busca");
      await espera(3000);
      assert.match(await titulo(), /Planta baixa/);
    }],

    ["Rola até uma seção do artigo e confere o cabeçalho dela", async () => {
      await ir("https://pt.wikipedia.org/wiki/Planta_baixa");
      const r = await c.acao("rolar_ate", { texto: "Referências" });
      assert.ok(r.ok, r.error);
      await espera(500);
      const visivel = await c.naPagina(`(() => { const h=[...document.querySelectorAll('h2')].find(h=>/^Referências/.test(h.innerText)); if(!h) return false; const r=h.getBoundingClientRect(); return r.top>=0 && r.top<innerHeight; })()`);
      assert.equal(visivel, true, "a seção não rolou para a área visível");
    }],

    ["Segue um link interno e volta com o histórico", async () => {
      await ir("https://pt.wikipedia.org/wiki/Planta_baixa");
      const antes = await titulo();
      const r = await c.acao("clicar_texto", { texto: "Arquitetura" });
      assert.ok(r.ok, r.error);
      await espera(2500);
      assert.notEqual(await titulo(), antes, "o link não abriu outro artigo");
      const v = await c.acao("voltar", {});
      assert.ok(v.ok, v.error);
      await espera(2000);
      assert.equal(await titulo(), antes, "voltar não retornou ao artigo anterior");
    }],

    ["Abre o artigo direto pela URL e confere título e endereço", async () => {
      await ir("https://pt.wikipedia.org/wiki/Planta_baixa");
      const largura = await c.naPagina("innerWidth");
      assert.ok(largura > 0, "janela sem largura");
      assert.match(await titulo(), /Planta baixa/);
      assert.match(await url(), /Planta_baixa/);
    }],
  ]);
} finally {
  await c.fechar();
}
process.exit(falhas ? 1 : 0);
