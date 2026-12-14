// Teste da EXTENSÃO Mangaba (não do Claude) operando o OpenPlan3D, um editor de plantas baixas
// que não exige login. Roda com a extensão carregada num Chrome isolado (harness chrome-teste.mjs).
// Rodar com: node tests/openplan-extensao.mjs   (precisa de internet)
import assert from "node:assert/strict";
import { abrirChrome, rodarCasos, indice, espera } from "./chrome-teste.mjs";

const SITE = "https://app.openplan3d.com/";
const c = await abrirChrome("about:blank");
const texto = () => c.naPagina("document.body.innerText");
const ir = async () => { const r = await c.acao("navegar", { url: SITE }); assert.ok(r.ok, r.error); await espera(3000); };
// abre um editor novo: "Começar do Zero" na primeira vez, "Novo projeto" depois que já há projetos salvos
const abrirEditor = async () => {
  await ir();
  const s = await snap();
  const alvo = (s.out?.elements || []).find((x) => /Começar do Zero|Novo projeto/.test(x.texto || ""));
  assert.ok(alvo, "nenhum botão para criar projeto apareceu");
  const r = await c.acao("clicar", { i: alvo.i });
  assert.ok(r.ok, r.error);
  await espera(2500);
};
const snap = () => c.acao("snapshot");
const achar = (s, t) => indice(s, (x) => (x.texto || "").includes(t) || (x.rotulo || "").includes(t));
// posição do canvas do editor, em coordenadas da janela
const canvasXY = (dx, dy) => c.naPagina(`(() => { const r = document.querySelector('canvas').getBoundingClientRect(); return [Math.round(r.left + ${dx}), Math.round(r.top + ${dy})]; })()`);

let falhas = 1;
try {
  falhas = await rodarCasos([
    ["Abre o site e lista a tela inicial pelo mapa da extensão", async () => {
      await ir();
      const s = await snap();
      assert.ok(s.out?.elements?.length > 0, "o mapa da página veio vazio");
      assert.ok(Number.isInteger(achar(s, "Começar do Zero")), "botão Começar do Zero não apareceu");
    }],

    ["Clica em Começar do Zero e abre o editor", async () => {
      await abrirEditor();
      assert.match(await texto(), /Projeto sem título/);
    }],

    ["Seleciona a ferramenta Desenhar parede pelo nome", async () => {
      await abrirEditor();
      const r = await c.acao("clicar", { papel: "button", nome: "Desenhar parede" });
      assert.ok(r.ok, r.error);
      assert.match(await texto(), /Ferramenta: Desenhar parede|Clique para desenhar/);
    }],

    ["Desenha uma parede com dois cliques no canvas (clicar_xy)", async () => {
      await abrirEditor();
      await c.acao("clicar", { papel: "button", nome: "Desenhar parede" });
      const [x1, y1] = await canvasXY(300, 250);
      const [x2, y2] = await canvasXY(600, 250);
      assert.ok((await c.acao("clicar_xy", { x: x1, y: y1 })).ok);
      assert.ok((await c.acao("clicar_xy", { x: x2, y: y2 })).ok);
      assert.ok((await c.acao("tecla", { tecla: "Escape" })).ok);
      await espera(500);
      assert.match(await texto(), /1 parede/, "a parede não apareceu na barra de status do editor");
    }],

    ["Desfazer com ctrl+z remove a parede", async () => {
      await abrirEditor();
      await c.acao("clicar", { papel: "button", nome: "Desenhar parede" });
      const [x1, y1] = await canvasXY(300, 250);
      const [x2, y2] = await canvasXY(600, 250);
      await c.acao("clicar_xy", { x: x1, y: y1 });
      await c.acao("clicar_xy", { x: x2, y: y2 });
      await c.acao("tecla", { tecla: "Escape" });
      await espera(500);
      assert.match(await texto(), /1 parede/);
      const z = await c.acao("tecla", { tecla: "ctrl+z" });
      assert.ok(z.ok, z.error);
      await espera(500);
      assert.doesNotMatch(await texto(), /1 parede/, "ctrl+z não removeu a parede");
    }],
  ]);
} finally {
  await c.fechar();
}
process.exit(falhas ? 1 : 0);
