// Teste avançado da EXTENSÃO Mangaba operando o OpenPlan3D (editor de plantas, sem login).
// Fluxo: desenha uma sala de 4 paredes fechada, desfaz, refaz a sala, alterna 2D/3D, salva,
// reabre o projeto pela lista e confere se as paredes persistiram; tenta o menu de exportação.
// Rodar com: node tests/openplan-avancado.mjs   (precisa de internet)
import assert from "node:assert/strict";
import { abrirChrome, rodarCasos, indice, espera } from "./chrome-teste.mjs";

const SITE = "https://app.openplan3d.com/";
const c = await abrirChrome("about:blank");
const texto = () => c.naPagina("document.body.innerText");
const ir = async () => { const r = await c.acao("navegar", { url: SITE }); assert.ok(r.ok, r.error); await espera(3000); };
const snap = () => c.acao("snapshot");
const achar = (s, t) => indice(s, (x) => (x.texto || "").includes(t) || (x.rotulo || "").includes(t));
const canvasXY = (dx, dy) => c.naPagina(`(() => { const r = document.querySelector('canvas').getBoundingClientRect(); return [Math.round(r.left + ${dx}), Math.round(r.top + ${dy})]; })()`);
const clicarXY = async (dx, dy) => { const [x, y] = await canvasXY(dx, dy); const r = await c.acao("clicar_xy", { x, y }); assert.ok(r.ok, r.error); await espera(250); };
// abre um editor novo; "Começar do Zero" na primeira vez, "Novo projeto" quando já há projetos
const novoEditor = async () => {
  await ir();
  const alvo = ((await snap()).out?.elements || []).find((x) => /Começar do Zero|Novo projeto/.test(x.texto || ""));
  assert.ok(alvo, "nenhum botão para criar projeto apareceu");
  assert.ok((await c.acao("clicar", { i: alvo.i })).ok);
  await espera(2500);
};
const sala = async () => {
  // quatro paredes encadeadas, fechando no ponto inicial
  await c.acao("clicar", { papel: "button", nome: "Desenhar parede" });
  await clicarXY(300, 200); await clicarXY(600, 200); await clicarXY(600, 400); await clicarXY(300, 400); await clicarXY(300, 200);
  await c.acao("tecla", { tecla: "Escape" });
  await espera(500);
};

let falhas = 1;
try {
  falhas = await rodarCasos([
    ["Desenha uma sala de 4 paredes fechada", async () => {
      await novoEditor();
      await sala();
      assert.match(await texto(), /4 parede/, "a sala não tem 4 paredes na barra de status");
    }],

    ["Desfazer duas vezes deixa 2 paredes", async () => {
      await novoEditor();
      await sala();
      assert.match(await texto(), /4 parede/);
      await c.acao("tecla", { tecla: "ctrl+z" }); await espera(300);
      await c.acao("tecla", { tecla: "ctrl+z" }); await espera(300);
      assert.match(await texto(), /2 parede/, "o desfazer não voltou duas paredes");
    }],

    ["Refazer com ctrl+shift+z devolve a parede desfeita", async () => {
      await novoEditor();
      await sala();
      await c.acao("tecla", { tecla: "ctrl+z" }); await espera(300);
      const r = await c.acao("tecla", { tecla: "ctrl+shift+z" });
      assert.ok(r.ok, r.error, "refazer (ctrl+shift+z) não funcionou");
      await espera(300);
      assert.match(await texto(), /4 parede/);
    }],

    ["Alterna 2D e 3D e volta para 2D sem perder as paredes", async () => {
      await novoEditor();
      await sala();
      assert.ok((await c.acao("clicar", { papel: "button", nome: "3D" })).ok);
      await espera(1500);
      assert.ok((await c.acao("clicar", { papel: "button", nome: "2D" })).ok);
      await espera(1000);
      assert.match(await texto(), /4 parede/, "as paredes sumiram ao trocar de 2D para 3D");
    }],

    ["Salvar e reabrir o projeto pela lista mantém as paredes", async () => {
      await novoEditor();
      await sala();
      const s = await c.acao("clicar", { papel: "button", nome: "Salvar" });
      assert.ok(s.ok, s.error);
      await espera(1000);
      assert.match(await texto(), /Salvo/, "o projeto não ficou como salvo");
      await ir();
      const alvo = ((await snap()).out?.elements || []).find((x) => /Projeto sem título/.test(x.texto || ""));
      assert.ok(alvo, "o projeto salvo não apareceu na lista");
      assert.ok((await c.acao("clicar", { i: alvo.i })).ok);
      await espera(2500);
      assert.match(await texto(), /4 parede/, "ao reabrir, as paredes não estavam lá");
    }],

    ["Menu Arquivo expõe opções de exportação", async () => {
      await novoEditor();
      await sala();
      const a = await c.acao("clicar", { papel: "button", nome: "Arquivo" });
      assert.ok(a.ok, a.error);
      await espera(600);
      assert.match(await texto(), /Exportar|Exportação|PDF|PNG|SVG|DXF/, "o menu Arquivo não mostrou exportação (JSON não conta: aparece em outras telas)");
    }],
  ]);
} finally {
  await c.fechar();
}
process.exit(falhas ? 1 : 0);
