// Teste complexo da EXTENSÃO Mangaba em editor de diagramas (diagrams.net, sem login).
// Insere formas pelo atalho Forma (D), cria um conector com a ferramenta (C) arrastando no canvas,
// apaga a forma selecionada com Delete e confere o desfazer/refazer pelo botão da barra.
// A contagem usa os grupos <g> do SVG principal do diagrama (o editor não expõe contagem em texto).
// Rodar com: node tests/diagramsnet-complexo.mjs   (precisa de internet)
import assert from "node:assert/strict";
import { abrirChrome, rodarCasos, espera } from "./chrome-teste.mjs";

const SITE = "https://app.diagrams.net/";
const c = await abrirChrome("about:blank");
const cenas = () => c.naPagina(`(() => {
  const s = [...document.querySelectorAll('svg')].filter(s => s.getBoundingClientRect().width > 200)
    .sort((a, b) => b.getBoundingClientRect().width - a.getBoundingClientRect().width)[0];
  return s ? s.querySelectorAll('g').length : -1;
})()`);
const snap = () => c.acao("snapshot");
const botao = async (re) => {
  const e = ((await snap()).out?.elements || []).find((x) => re.test(x.texto || ""));
  assert.ok(e, `botão ${re} não apareceu`);
  return e.i;
};
const ir = async () => {
  // o caso anterior deixa um diagrama não salvo; sem isto o Chrome abre "Sair do site?" e a navegação para
  await c.naPagina("window.onbeforeunload = null; true").catch(() => {});
  const r = await c.acao("navegar", { url: SITE }); assert.ok(r.ok, r.error); await espera(6000);
  await c.acao("tecla", { tecla: "Escape" }); await espera(300);
};
const inserirForma = async () => {
  const antes = await cenas();
  assert.ok((await c.acao("clicar", { i: await botao(/^Forma \(D\)/) })).ok);
  await espera(600);
  return antes;
};
const xyCentro = () => c.naPagina(`(() => { const s=[...document.querySelectorAll('svg')].filter(s=>s.getBoundingClientRect().width>200).sort((a,b)=>b.getBoundingClientRect().width-a.getBoundingClientRect().width)[0]; const r=s.getBoundingClientRect(); return [Math.round(r.left+r.width/2), Math.round(r.top+r.height/2)]; })()`);

let falhas = 1;
try {
  falhas = await rodarCasos([
    ["Insere uma forma pelo atalho e aumenta a contagem", async () => {
      await ir();
      const antes = await inserirForma();
      await espera(300);
      assert.ok((await cenas()) > antes, `a forma não apareceu (${antes} -> ${await cenas()})`);
    }],

    ["Insere três formas e a contagem cresce a cada uma", async () => {
      await ir();
      const seq = [await cenas()];
      for (let i = 0; i < 3; i++) { await inserirForma(); await espera(300); seq.push(await cenas()); }
      for (let i = 1; i < seq.length; i++) assert.ok(seq[i] > seq[i - 1], `sem crescer na forma ${i}: ${seq.join(" -> ")}`);
    }],

    ["Desfazer e refazer pelo botão da barra", async () => {
      await ir();
      await inserirForma(); await espera(300);
      const com = await cenas();
      assert.ok((await c.acao("clicar", { i: await botao(/^Desfazer/) })).ok);
      await espera(500);
      const sem = await cenas();
      assert.ok(sem < com, `desfazer não removeu a forma (${com} -> ${sem})`);
      assert.ok((await c.acao("clicar", { i: await botao(/^Refazer/) })).ok);
      await espera(500);
      assert.equal(await cenas(), com, "refazer não devolveu a forma");
    }],

    ["Apaga a forma selecionada com Delete", async () => {
      await ir();
      await inserirForma(); await espera(300);
      const com = await cenas();
      const r = await c.acao("tecla", { tecla: "Delete" }); assert.ok(r.ok, r.error);
      await espera(500);
      assert.ok((await cenas()) < com, "Delete não apagou a forma selecionada");
    }],

    ["Cria um conector arrastando no canvas com a ferramenta Conector", async () => {
      await ir();
      await inserirForma(); await espera(300);
      await c.acao("tecla", { tecla: "Escape" }); await espera(200);
      const antes = await cenas();
      const [cx, cy] = await xyCentro();
      assert.ok((await c.acao("clicar", { i: await botao(/^Conector \(C\)/) })).ok);
      await espera(300);
      const r = await c.acao("arrastar_xy", { x1: cx - 200, y1: cy + 120, x2: cx + 200, y2: cy + 120 });
      assert.ok(r.ok, r.error);
      await espera(800);
      assert.ok((await cenas()) > antes, `o conector não apareceu (${antes} -> ${await cenas()})`);
    }],
  ]);
} finally {
  await c.fechar();
}
process.exit(falhas ? 1 : 0);
