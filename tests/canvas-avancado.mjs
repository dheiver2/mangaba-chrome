// Testes avançados de operação em páginas tipo canvas, com a extensão num Chrome isolado.
// Página local (tests/paginas/canvas-avancado.html): <canvas> com hit test por coordenada,
// documento editável com atalhos (ctrl+b, ctrl+z), alça de redimensionar e menu com submenu.
// Falhas aqui são lacunas reais da extensão. Rodar com: node tests/canvas-avancado.mjs
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { abrirChrome, rodarCasos, indice, espera } from "./chrome-teste.mjs";

const html = readFileSync(resolve("tests/paginas/canvas-avancado.html"));
const srv = createServer((_, res) => { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); res.end(html); });
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${srv.address().port}/`;

const c = await abrirChrome("about:blank");
const status = () => c.naPagina("document.getElementById('status').textContent");
const ir = async () => { const r = await c.acao("navegar", { url: base }); assert.ok(r.ok, r.error); await espera(1200); };
const snap = () => c.acao("snapshot");
const achar = (s, texto) => indice(s, (x) => (x.texto || "").includes(texto) || (x.rotulo || "").includes(texto));
// centro de um retângulo do canvas, em coordenadas da janela (canvas 400x200 com 1 CSS px por pixel)
const pontoNoCanvas = (x, y) => c.naPagina(`(() => { const r = document.getElementById('cv').getBoundingClientRect(); return [Math.round(r.left + ${x}), Math.round(r.top + ${y})]; })()`);

let falhas = 1;
try {
  falhas = await rodarCasos([
    ["Canvas: o clique numa coordenada atinge o retângulo certo", async () => {
      await ir();
      const [x, y] = await pontoNoCanvas(200, 50); // retângulo verde
      const r = await c.acao("clicar_xy", { x, y });
      assert.ok(r.ok, r.error, "clicar_xy não existe: não há como clicar num ponto de canvas (lacuna)");
      assert.equal(await status(), "Canvas: verde");
    }],

    ["Canvas aparece no mapa da página com o rótulo, para o agente saber que ali é desenho", async () => {
      await ir();
      const s = await snap();
      assert.ok((s.out?.elements || []).some((x) => /Área de desenho/.test(x.rotulo || x.texto || "")), "canvas não apareceu no mapa com o rótulo");
    }],

    ["Atalho ctrl+b deixa o texto selecionado em negrito", async () => {
      await ir();
      const s = await snap();
      const i = achar(s, "Olá mundo");
      const f = await c.acao("clicar", { i });
      assert.ok(f.ok, f.error);
      const a = await c.acao("tecla", { tecla: "ctrl+a" });
      assert.ok(a.ok, a.error, "tecla não aceita modificadores (lacuna: ctrl+a)");
      const b = await c.acao("tecla", { tecla: "ctrl+b" });
      assert.ok(b.ok, b.error);
      assert.equal(await status(), "Negrito aplicado");
      const html2 = await c.naPagina("document.getElementById('doc').innerHTML");
      assert.match(html2, /<b>|<strong>/);
    }],

    ["Atalho ctrl+z desfaz a última digitação", async () => {
      await ir();
      const s = await snap();
      const i = achar(s, "Olá mundo");
      assert.ok((await c.acao("clicar", { i })).ok);
      const e = await c.acao("escrever", { texto: " TESTE" });
      assert.ok(e.ok, e.error);
      await espera(300);
      const com = await c.naPagina("document.getElementById('doc').textContent");
      assert.ok(com.includes("TESTE"), "a digitação não entrou no documento: " + com);
      const z = await c.acao("tecla", { tecla: "ctrl+z" });
      assert.ok(z.ok, z.error, "tecla não aceita modificadores (lacuna: ctrl+z)");
      await espera(200);
      assert.equal(await status(), "Desfeito");
      const sem = await c.naPagina("document.getElementById('doc').textContent");
      assert.ok(!sem.includes("TESTE"), "ctrl+z não desfez a digitação");
    }],

    ["Alça de redimensionar: arrastar aumenta a largura do cartão", async () => {
      await ir();
      const s = await snap();
      const i = achar(s, "Redimensionar");
      const r = await c.acao("arrastar", { i, dx: 100, dy: 0 });
      assert.ok(r.ok, r.error);
      const m = (await status()).match(/Largura: (\d+)/);
      assert.ok(m, "status não informou a largura: " + (await status()));
      assert.ok(Number(m[1]) >= 280, "largura não cresceu o bastante: " + m[1]);
    }],

    ["Submenu: abre Arquivo, passa o mouse em Exportar e clica em PDF", async () => {
      await ir();
      const s1 = await snap();
      const a = await c.acao("clicar", { i: achar(s1, "Arquivo") });
      assert.ok(a.ok, a.error);
      const s2 = await snap();
      const h = await c.acao("hover", { i: achar(s2, "Exportar") });
      assert.ok(h.ok, h.error);
      const p = await c.acao("clicar", { papel: "menuitem", nome: "PDF" });
      assert.ok(p.ok, p.error, "submenu não ficou visível após hover");
      assert.equal(await status(), "Exportado PDF");
    }],

    ["Escape fecha o menu aberto", async () => {
      await ir();
      const s = await snap();
      assert.ok((await c.acao("clicar", { i: achar(s, "Arquivo") })).ok);
      const e = await c.acao("tecla", { tecla: "Escape" });
      assert.ok(e.ok, e.error);
      assert.equal(await status(), "menu fechado");
    }],
  ]);
} finally {
  await c.fechar();
  srv.close();
}
process.exit(falhas ? 1 : 0);
