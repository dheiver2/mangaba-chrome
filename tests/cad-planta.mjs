// Testes da extensão numa página tipo CAD (planta baixa): canvas com desenho de paredes,
// arrastar no canvas, comando de comprimento num campo e desfazer com ctrl+z.
// Página local: tests/paginas/cad-planta.html. Rodar com: node tests/cad-planta.mjs
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { abrirChrome, rodarCasos, indice, espera } from "./chrome-teste.mjs";

const html = readFileSync(resolve("tests/paginas/cad-planta.html"));
const srv = createServer((_, res) => { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); res.end(html); });
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${srv.address().port}/`;

const c = await abrirChrome("about:blank");
const status = () => c.naPagina("document.getElementById('status').textContent");
const paredes = async () => Number((await c.naPagina("document.getElementById('info').textContent")).replace(/\D/g, ""));
const ir = async () => { const r = await c.acao("navegar", { url: base }); assert.ok(r.ok, r.error); await espera(1000); };
// coordenada da janela para um ponto (x, y) dentro do canvas de 600x360 (1 px CSS por unidade)
const naTela = (x, y) => c.naPagina(`(() => { const r = document.getElementById('planta').getBoundingClientRect(); return [Math.round(r.left + ${x}), Math.round(r.top + ${y})]; })()`);

let falhas = 1;
try {
  falhas = await rodarCasos([
    ["Mapa da página lista o canvas da planta com o rótulo", async () => {
      await ir();
      const s = await c.acao("snapshot");
      assert.ok((s.out?.elements || []).some((x) => /planta/i.test(x.rotulo || x.texto || "")), "canvas da planta não apareceu no mapa");
    }],

    ["Dois cliques no canvas criam uma parede", async () => {
      await ir();
      const [x1, y1] = await naTela(100, 100);
      const [x2, y2] = await naTela(300, 100);
      const a = await c.acao("clicar_xy", { x: x1, y: y1 });
      assert.ok(a.ok, a.error);
      const b = await c.acao("clicar_xy", { x: x2, y: y2 });
      assert.ok(b.ok, b.error);
      assert.equal(await paredes(), 1, "a parede não foi criada pelos dois cliques");
    }],

    ["Arrastar no canvas cria uma parede (arrastar por coordenada)", async () => {
      await ir();
      const [x1, y1] = await naTela(120, 200);
      const [x2, y2] = await naTela(360, 200);
      const r = await c.acao("arrastar_xy", { x1, y1, x2, y2 });
      assert.ok(r.ok, r.error, "arrastar_xy não existe: não há arrasto livre no canvas (lacuna)");
      assert.equal(await paredes(), 1);
    }],

    ["Comando de comprimento: digitar 3000 e Enter cria a parede", async () => {
      await ir();
      const s = await c.acao("snapshot");
      const i = indice(s, (x) => x.tag === "input");
      const d = await c.acao("digitar", { i, texto: "3000" });
      assert.ok(d.ok, d.error);
      const k = await c.acao("tecla", { tecla: "Enter" });
      assert.ok(k.ok, k.error);
      await espera(200);
      assert.equal(await status(), "comprimento 3000 aplicado");
      assert.equal(await paredes(), 1);
    }],

    ["Ctrl+Z desfaz a última parede", async () => {
      await ir();
      const [x1, y1] = await naTela(100, 100);
      const [x2, y2] = await naTela(200, 100);
      await c.acao("clicar_xy", { x: x1, y: y1 });
      await c.acao("clicar_xy", { x: x2, y: y2 });
      assert.equal(await paredes(), 1);
      const z = await c.acao("tecla", { tecla: "ctrl+z" });
      assert.ok(z.ok, z.error);
      await espera(200);
      assert.equal(await paredes(), 0, "ctrl+z não desfez a parede");
      assert.equal(await status(), "desfeito");
    }],
  ]);
} finally {
  await c.fechar();
  srv.close();
}
process.exit(falhas ? 1 : 0);
