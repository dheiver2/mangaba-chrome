// Teste MAIS complexo da EXTENSÃO Mangaba operando o OpenPlan3D (sem login):
// apartamento com 3 cômodos, 2 portas em cômodos diferentes, 2 cotas, troca 2D/3D,
// cadeia de desfazer/refazer, salvar e reabrir pela lista com a mesma contagem.
// Rodar com: node tests/openplan-mais-complexo.mjs   (precisa de internet)
import assert from "node:assert/strict";
import { abrirChrome, rodarCasos, espera } from "./chrome-teste.mjs";

const SITE = "https://app.openplan3d.com/";
const c = await abrirChrome("about:blank");
const texto = () => c.naPagina("document.body.innerText");
const barra = async () => (await texto()).match(/\d+ (ambiente|elemento|parede|porta)s?/g)?.join(" | ") || "";
const ir = async () => { const r = await c.acao("navegar", { url: SITE }); assert.ok(r.ok, r.error); await espera(3000); };
const snap = () => c.acao("snapshot");
const elementos = async () => Number((await barra()).match(/(\d+) elemento/)?.[1] ?? -1);
const canvasXY = (dx, dy) => c.naPagina(`(() => { const r = document.querySelector('canvas').getBoundingClientRect(); return [Math.round(r.left + ${dx}), Math.round(r.top + ${dy})]; })()`);
const clicarXY = async (dx, dy) => { const [x, y] = await canvasXY(dx, dy); const r = await c.acao("clicar_xy", { x, y }); assert.ok(r.ok, r.error); await espera(250); };
const dispensarDica = async () => {
  const e = ((await snap()).out?.elements || []).find((x) => /^Entendi/.test(x.texto || ""));
  if (e) await c.acao("clicar", { i: e.i });
};
const novoEditor = async () => {
  await ir();
  const alvo = ((await snap()).out?.elements || []).find((x) => /Começar do Zero|Novo projeto/.test(x.texto || ""));
  assert.ok(alvo, "nenhum botão para criar projeto apareceu");
  assert.ok((await c.acao("clicar", { i: alvo.i })).ok);
  await espera(2500);
};
const ferramenta = async (nome) => {
  await dispensarDica();
  const e = ((await snap()).out?.elements || []).find((x) => x.texto?.startsWith(nome));
  assert.ok(e, `ferramenta "${nome}" não apareceu no mapa`);
  assert.ok((await c.acao("clicar", { i: e.i })).ok);
  await espera(300);
};
const retangulo = async (x0, y0, x1, y1) => {
  await ferramenta("Desenhar parede");
  for (const [dx, dy] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]) await clicarXY(dx, dy);
  await c.acao("tecla", { tecla: "Escape" });
  await espera(500);
};
const porta = async (dx, dy) => {
  const s = await snap();
  const simples = (s.out?.elements || []).find((x) => /^Simples/.test(x.texto || ""));
  assert.ok(simples, "o botão Simples (porta) não apareceu");
  assert.ok((await c.acao("clicar", { i: simples.i })).ok);
  await espera(300);
  await clicarXY(dx, dy);
  await espera(400);
};
const cota = async (x0, x1, y, desl) => {
  await ferramenta("Dimensão");
  await clicarXY(x0, y); await clicarXY(x1, y); await clicarXY(x1, desl);
  await c.acao("tecla", { tecla: "Escape" });
  await espera(400);
};
// apartamento: sala (esq. superior), quarto (dir. superior), cozinha (embaixo)
const apartamento = async () => {
  await retangulo(300, 200, 600, 400);   // sala
  await retangulo(600, 200, 900, 400);   // quarto, parede compartilhada com a sala
  await retangulo(300, 400, 600, 580);   // cozinha, embaixo da sala
  await porta(450, 200);                 // porta da sala na parede superior
  await porta(750, 400);                 // porta do quarto na parede inferior
  await cota(300, 600, 200, 170);        // cota da sala
  await cota(600, 900, 200, 170);        // cota do quarto
};

let falhas = 1;
try {
  falhas = await rodarCasos([
    ["Três cômodos conectados", async () => {
      await novoEditor();
      await retangulo(300, 200, 600, 400);
      await retangulo(600, 200, 900, 400);
      await retangulo(300, 400, 600, 580);
      await espera(500);
      assert.match(await barra(), /3 ambientes/, await barra());
    }],

    ["Duas portas em cômodos diferentes", async () => {
      await novoEditor();
      await retangulo(300, 200, 600, 400);
      await retangulo(600, 200, 900, 400);
      await porta(450, 200);
      await porta(750, 400);
      await espera(400);
      assert.match(await barra(), /2 portas/, await barra());
    }],

    ["Duas cotas aumentam a contagem de elementos em 2", async () => {
      await novoEditor();
      await retangulo(300, 200, 600, 400);
      await retangulo(600, 200, 900, 400);
      const antes = await elementos();
      await cota(300, 600, 200, 170);
      await cota(600, 900, 200, 170);
      await espera(300);
      assert.equal(await elementos(), antes + 2, `esperava ${antes + 2} elementos; barra: ${await barra()}`);
    }],

    ["Apartamento completo: 3 cômodos, 2 portas, 2 cotas, troca 2D/3D", async () => {
      await novoEditor();
      await apartamento();
      const cheio = await barra();
      assert.match(cheio, /3 ambientes/, cheio);
      assert.match(cheio, /2 portas/, cheio);
      await c.acao("clicar", { papel: "button", nome: "3D" }); await espera(1500);
      await c.acao("clicar", { papel: "button", nome: "2D" }); await espera(1000);
      assert.equal(await barra(), cheio, "trocar 2D/3D alterou a planta");
    }],

    ["Desfazer e refazer a cadeia completa volta ao estado original", async () => {
      await novoEditor();
      await apartamento();
      const cheio = await barra();
      for (let i = 0; i < 3; i++) { await c.acao("tecla", { tecla: "ctrl+z" }); await espera(300); }
      const meio = await barra();
      assert.notEqual(meio, cheio, "desfazer três vezes não mudou nada");
      for (let i = 0; i < 3; i++) { const r = await c.acao("tecla", { tecla: "ctrl+shift+z" }); assert.ok(r.ok, r.error); await espera(300); }
      assert.equal(await barra(), cheio, "refazer não voltou ao estado original");
    }],

    ["Salvar, reabrir pela lista e manter o apartamento", async () => {
      await novoEditor();
      await apartamento();
      await espera(300);
      const cheio = await barra();
      const s = await c.acao("clicar", { papel: "button", nome: "Salvar" });
      assert.ok(s.ok, s.error);
      await espera(1000);
      await ir();
      const alvo = ((await snap()).out?.elements || []).find((x) => /Projeto sem título/.test(x.texto || ""));
      assert.ok(alvo, "o projeto salvo não apareceu na lista");
      assert.ok((await c.acao("clicar", { i: alvo.i })).ok);
      await espera(2500);
      assert.equal(await barra(), cheio, "ao reabrir, o apartamento não estava igual");
    }],
  ]);
} finally {
  await c.fechar();
}
process.exit(falhas ? 1 : 0);
