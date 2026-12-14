// Teste complexo da EXTENSÃO Mangaba operando o OpenPlan3D (sem login):
// dois cômodos conectados por parede compartilhada, porta numa parede, cota com 3 cliques,
// e conferência de contagem na barra de status do editor.
// Rodar com: node tests/openplan-complexo.mjs   (precisa de internet)
import assert from "node:assert/strict";
import { abrirChrome, rodarCasos, espera } from "./chrome-teste.mjs";

const SITE = "https://app.openplan3d.com/";
const c = await abrirChrome("about:blank");
const texto = () => c.naPagina("document.body.innerText");
const status = async () => (await texto()).match(/\d+ (ambiente|elemento|parede|porta)s?/g) || [];
const ir = async () => { const r = await c.acao("navegar", { url: SITE }); assert.ok(r.ok, r.error); await espera(3000); };
const snap = () => c.acao("snapshot");
const canvasXY = (dx, dy) => c.naPagina(`(() => { const r = document.querySelector('canvas').getBoundingClientRect(); return [Math.round(r.left + ${dx}), Math.round(r.top + ${dy})]; })()`);
const clicarXY = async (dx, dy) => { const [x, y] = await canvasXY(dx, dy); const r = await c.acao("clicar_xy", { x, y }); assert.ok(r.ok, r.error); await espera(250); };
const novoEditor = async () => {
  await ir();
  const alvo = ((await snap()).out?.elements || []).find((x) => /Começar do Zero|Novo projeto/.test(x.texto || ""));
  assert.ok(alvo, "nenhum botão para criar projeto apareceu");
  assert.ok((await c.acao("clicar", { i: alvo.i })).ok);
  await espera(2500);
};
// fecha a dica "Conecte paredes…" (Entendi), que cobre o botão Desenhar parede depois do primeiro cômodo
const dispensarDica = async () => {
  const e = ((await snap()).out?.elements || []).find((x) => /^Entendi/.test(x.texto || ""));
  if (e) await c.acao("clicar", { i: e.i });
};
const retangulo = async (x0, y0, x1, y1) => {
  await dispensarDica();
  await c.acao("clicar", { papel: "button", nome: "Desenhar parede" });
  for (const [dx, dy] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]) await clicarXY(dx, dy);
  await c.acao("tecla", { tecla: "Escape" });
  await espera(500);
};

let falhas = 1;
try {
  falhas = await rodarCasos([
    ["Dois cômodos com parede compartilhada", async () => {
      await novoEditor();
      await retangulo(300, 200, 600, 400);
      await retangulo(600, 200, 900, 400);
      await espera(800);
      const st = (await status()).join(" ");
      assert.match(st, /2 ambientes/, `não criou 2 ambientes (barra: "${st}")`);
    }],

    ["Porta numa parede do primeiro cômodo", async () => {
      await novoEditor();
      await retangulo(300, 200, 600, 400);
      const s = await snap();
      const simples = (s.out?.elements || []).find((x) => /^Simples/.test(x.texto || ""));
      assert.ok(simples, "o botão Simples (porta) não apareceu; abra o grupo PORTAS");
      assert.ok((await c.acao("clicar", { i: simples.i })).ok);
      await espera(300);
      await clicarXY(450, 200);
      await espera(400);
      assert.match((await status()).join(" "), /1 porta/, "a porta não foi colocada na parede");
    }],

    ["Cota com três cliques (ponto, ponto, deslocamento)", async () => {
      await novoEditor();
      await retangulo(300, 200, 600, 400);
      const antes = (await status()).join(" ");
      await c.acao("clicar", { papel: "button", nome: "Dimensão" });
      await espera(300);
      await clicarXY(300, 200); await espera(300);   // canto esquerdo da parede superior
      await clicarXY(600, 200); await espera(300);   // canto direito
      await clicarXY(600, 170); await espera(300);   // deslocamento para fora da parede
      await c.acao("tecla", { tecla: "Escape" });
      await espera(300);
      const depois = (await status()).join(" ");
      assert.notEqual(antes, depois, "a cota não alterou a contagem de elementos");
      assert.match(depois, /5 elemento/, "esperava 5 elementos após a cota");
      // os rótulos "3 m" são desenhados no canvas (fora do texto da página), então a cota é conferida pela contagem de elementos acima
    }],

    ["Tudo junto: dois cômodos, porta e cota, depois desfazer a cota", async () => {
      await novoEditor();
      await retangulo(300, 200, 600, 400);
      await retangulo(600, 200, 900, 400);
      const s = await snap();
      const simples = (s.out?.elements || []).find((x) => /^Simples/.test(x.texto || ""));
      await c.acao("clicar", { i: simples.i }); await espera(300);
      await clicarXY(450, 200); await espera(400);
      await c.acao("clicar", { papel: "button", nome: "Dimensão" }); await espera(300);
      await clicarXY(300, 200); await clicarXY(900, 200); await clicarXY(900, 170);
      await c.acao("tecla", { tecla: "Escape" }); await espera(400);
      const cheio = (await status()).join(" ");
      assert.match(cheio, /2 ambientes/);
      assert.match(cheio, /1 porta/);
      const z = await c.acao("tecla", { tecla: "ctrl+z" });
      assert.ok(z.ok, z.error);
      await espera(400);
      assert.notEqual((await status()).join(" "), cheio, "ctrl+z não desfez nada");
    }],
  ]);
} finally {
  await c.fechar();
}
process.exit(falhas ? 1 : 0);
