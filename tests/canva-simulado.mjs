// Testes profundos de operação num editor no estilo Canva, com a extensão num Chrome isolado.
// Página local (tests/paginas/editor-canva.html): lista lateral virtualizada, texto editável
// por duplo clique, ação que só aparece no hover, paleta em popover, salvamento assíncrono
// e campo combobox. Falhas aqui são lacunas reais da extensão, não do teste.
// Rodar com: node tests/canva-simulado.mjs
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { abrirChrome, rodarCasos, indice, espera } from "./chrome-teste.mjs";

const html = readFileSync(resolve("tests/paginas/editor-canva.html"));
const srv = createServer((_, res) => { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); res.end(html); });
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${srv.address().port}/`;

const c = await abrirChrome("about:blank");
const status = () => c.naPagina("document.getElementById('status').textContent");
const ir = async () => { const r = await c.acao("navegar", { url: base }); assert.ok(r.ok, r.error); await espera(1200); };
const snap = () => c.acao("snapshot");
const achar = (s, texto) => indice(s, (x) => (x.texto || "").includes(texto));
const esperarTexto = async (texto, ms = 3000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if ((await status()).includes(texto)) return; await espera(150); } };

let falhas = 1;
try {
  falhas = await rodarCasos([
    ["Seleciona um cartão pelo nome visível e o status confirma", async () => {
      await ir();
      const r = await c.acao("clicar", { papel: "button", nome: "Título da página" });
      assert.ok(r.ok, r.error);
      assert.equal(await status(), "Selecionado: Título da página");
    }],

    ["Duplo clique entra em edição; o texto digitado é gravado no cartão", async () => {
      await ir();
      const r = await c.acao("clicar", { papel: "button", nome: "Título da página", duplo: true });
      assert.ok(r.ok, r.error);
      assert.match(await status(), /Editando: Título da página/, "clicar com duplo não entrou em edição (lacuna: argumento duplo ignorado)");
      const e = await c.acao("escrever", { texto: "Novo título" });
      assert.ok(e.ok, e.error);
      // sair da edição: clicar em outro cartão tira o foco
      await c.acao("clicar", { papel: "button", nome: "Caixa A" });
      await espera(400);
      const txt = await c.naPagina("document.querySelector('#titulo .txt').textContent");
      assert.ok(txt.includes("Novo título"), "o texto digitado não chegou ao cartão: " + txt);
    }],

    ["Arrastar move o cartão e reporta a nova posição (lacuna: ferramenta arrastar)", async () => {
      await ir();
      const s = await snap();
      const i = achar(s, "Caixa A");
      const r = await c.acao("arrastar", { i, dx: 120, dy: 60 });
      assert.ok(r.ok, r.error);
      assert.doesNotMatch(String(r.out ?? ""), /ferramenta desconhecida/, "ferramenta arrastar não existe; a extensão responde ok:true mesmo assim");
      assert.match(await status(), /Movido para 160,260|Movido para/);
    }],

    ["Lista virtualizada: rola até o Modelo 250 e clica nele", async () => {
      await ir();
      let achou = null;
      for (let t = 0; t < 40 && achou === null; t++) {
        const s = await snap();
        const e = (s.out?.elements || []).find((x) => (x.rotulo || x.texto || "").includes("Modelo 250"));
        if (e) achou = e.i; else await c.acao("rolar", { dir: "baixo" });
      }
      assert.ok(Number.isInteger(achou), "Modelo 250 não apareceu ao rolar 40 vezes");
      // clica pelo nome: a lista redesenha ao rolar até o item, então o índice antigo some
      const r = await c.acao("clicar", { papel: "button", nome: "Modelo 250" });
      assert.ok(r.ok, r.error);
      assert.equal(await status(), "Modelo 250 escolhido");
    }],

    ["Mapa da página fica enxuto mesmo com 300 itens na lista", async () => {
      await ir();
      const s = await snap();
      const els = s.out?.elements || [];
      assert.ok(els.length <= 150, `mapa com ${els.length} elementos (lista virtual vazando para o mapa)`);
      assert.ok(JSON.stringify(s.out).length < 30000, "mapa maior que 30 KB");
    }],

    ["Ação que só aparece no hover: não está no mapa antes e é clicável depois", async () => {
      await ir();
      const antes = await snap();
      assert.equal((antes.out?.elements || []).some((x) => (x.rotulo || x.texto || "").includes("Duplicar")), false, "ação oculta apareceu no mapa sem hover");
      const i = achar(antes, "Caixa A");
      const h = await c.acao("hover", { i });
      assert.ok(h.ok, h.error);
      const r = await c.acao("clicar", { papel: "button", nome: "Duplicar" });
      assert.ok(r.ok, r.error, "Duplicar não ficou visível após hover (lacuna: hover não dispara o :hover do CSS)");
      assert.equal(await status(), "Duplicado: Caixa A");
    }],

    ["Paleta em popover: seleciona cartão, abre Cor e aplica a cor", async () => {
      await ir();
      await c.acao("clicar", { papel: "button", nome: "Caixa A" });
      const s1 = await snap();
      const r1 = await c.acao("clicar", { i: achar(s1, "Cor") });
      assert.ok(r1.ok, r1.error);
      const r2 = await c.acao("clicar", { papel: "button", nome: "Cor #2060FF" });
      assert.ok(r2.ok, r2.error, "cor do popover não foi achada pelo nome");
      assert.equal(await status(), "Cor aplicada: #2060FF");
      const bg = await c.naPagina("getComputedStyle(document.getElementById('caixa')).backgroundColor");
      assert.equal(bg, "rgb(32, 96, 255)");
    }],

    ["Cor sem cartão selecionado devolve o aviso, não muda nada", async () => {
      await ir();
      await c.acao("clicar", { i: achar(await snap(), "Cor") });
      const r = await c.acao("clicar", { papel: "button", nome: "Cor #D95F0E" });
      assert.ok(r.ok, r.error);
      assert.equal(await status(), "Selecione um elemento antes de escolher a cor");
    }],

    ["Salvar é assíncrono: espera o aviso 'Alterações salvas' aparecer", async () => {
      await ir();
      const r = await c.acao("clicar", { papel: "button", nome: "Salvar" });
      assert.ok(r.ok, r.error);
      const w = await c.acao("esperar_por", { texto: "Alterações salvas", segundos: 6 });
      assert.match(String(w.out ?? ""), /apareceu/);
    }],

    ["Combobox: limpa o valor antigo, digita 24 e Enter aplica", async () => {
      await ir();
      const s = await snap();
      // o rótulo envolvente ("Tamanho") não chega ao mapa: acha o input pelo tipo e pelo valor atual
      const i = indice(s, (x) => x.tag === "input" && x.valor === "16");
      const l = await c.acao("limpar", { i });
      assert.ok(l.ok, l.error);
      const d = await c.acao("digitar", { i, texto: "24" });
      assert.ok(d.ok, d.error);
      const k = await c.acao("tecla", { tecla: "Enter" });
      assert.ok(k.ok, k.error);
      assert.equal(await status(), "Tamanho 24");
    }],

    ["Fluxo completo: seleciona, aplica cor, salva e confere o aviso final", async () => {
      await ir();
      const a = await c.acao("clicar", { papel: "button", nome: "Caixa A" });
      assert.ok(a.ok, a.error);
      await c.acao("clicar", { i: achar(await snap(), "Cor") });
      const b = await c.acao("clicar", { papel: "button", nome: "Cor #1E8E3E" });
      assert.ok(b.ok, b.error);
      const sv = await c.acao("clicar", { papel: "button", nome: "Salvar" });
      assert.ok(sv.ok, sv.error);
      const w = await c.acao("esperar_por", { texto: "Alterações salvas", segundos: 6 });
      assert.match(String(w.out ?? ""), /apareceu/);
      const bg = await c.naPagina("getComputedStyle(document.getElementById('caixa')).backgroundColor");
      assert.equal(bg, "rgb(30, 142, 62)");
    }],
  ]);
} finally {
  await c.fechar();
  srv.close();
}
process.exit(falhas ? 1 : 0);
