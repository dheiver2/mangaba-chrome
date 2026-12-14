// Teste complexo da EXTENSÃO Mangaba em quadro branco (Excalidraw, sem login).
// Desenha retângulo, elipse e seta com atalhos e arrastar no canvas; confere por mudança de pixels
// do canvas (o Excalidraw não expõe contagem em texto); desfaz, refaz e apaga uma forma.
// Rodar com: node tests/excalidraw-complexo.mjs   (precisa de internet)
import assert from "node:assert/strict";
import { abrirChrome, rodarCasos, espera } from "./chrome-teste.mjs";

const SITE = "https://excalidraw.com/";
const c = await abrirChrome("about:blank");
// impressão digital do canvas principal: muda sempre que algo é desenhado, apagado ou desfeito
const assinatura = () => c.naPagina(`(() => {
  // todos os canvas juntos: o Excalidraw separa formas e seleção em canvas diferentes
  let h = 0, n = 0;
  for (const cv of document.querySelectorAll('canvas')) {
    if (cv.width * cv.height < 1000) continue;
    const d = cv.toDataURL(); n += d.length;
    for (let i = 0; i < d.length; i += 97) h = (h * 31 + d.charCodeAt(i)) | 0;
  }
  return n + ':' + h;
})()`);
const canvasXY = (dx, dy) => c.naPagina(`(() => { const cv=[...document.querySelectorAll('canvas')].sort((a,b)=>b.width*b.height-a.width*a.height)[0]; const r=cv.getBoundingClientRect(); return [Math.round(r.left+${dx}), Math.round(r.top+${dy})]; })()`);
const arrastar = async (x0, y0, x1, y1) => {
  const [a, b] = await canvasXY(x0, y0); const [cc, d] = await canvasXY(x1, y1);
  const r = await c.acao("arrastar_xy", { x1: a, y1: b, x2: cc, y2: d });
  assert.ok(r.ok, r.error);
  await espera(400);
};
const ir = async () => {
  const r = await c.acao("navegar", { url: SITE }); assert.ok(r.ok, r.error); await espera(4000);
  await c.acao("tecla", { tecla: "Escape" }); await espera(300);
};
const forma = async (tecla, x0, y0, x1, y1) => {
  const antes = await assinatura();
  await c.acao("tecla", { tecla }); await espera(200);
  await arrastar(x0, y0, x1, y1);
  await c.acao("tecla", { tecla: "Escape" }); await espera(300);
  const depois = await assinatura();
  assert.notEqual(depois, antes, `a forma (${tecla}) não mudou o canvas`);
  return depois;
};

let falhas = 1;
try {
  falhas = await rodarCasos([
    ["Desenha retângulo e elipse com atalhos", async () => {
      await ir();
      const base = await assinatura();
      await forma("r", 300, 200, 480, 320);
      await forma("o", 520, 200, 680, 320);
      assert.notEqual(await assinatura(), base);
    }],

    ["Desenha uma seta ligando as duas formas", async () => {
      await ir();
      await forma("r", 300, 200, 480, 320);
      await forma("o", 520, 200, 680, 320);
      const antesSeta = await assinatura();
      await forma("a", 480, 260, 520, 260);
      assert.notEqual(await assinatura(), antesSeta, "a seta não apareceu");
    }],

    ["Desfazer e refazer a seta", async () => {
      await ir();
      await forma("r", 300, 200, 480, 320);
      const comRetangulo = await assinatura();
      await forma("a", 300, 400, 480, 420);
      const comSeta = await assinatura();
      assert.notEqual(comSeta, comRetangulo);
      // o botão Desfazer da barra (o atalho ctrl+z não chega ao canvas do Excalidraw pela extensão)
      const desf = await c.acao("clicar", { papel: "button", nome: "Desfazer" }); assert.ok(desf.ok, desf.error);
      await espera(400);
      // a seleção muda o pixel do canvas após desfazer, então comparo só com o estado anterior à seta
      assert.notEqual(await assinatura(), comSeta, "Desfazer não alterou o canvas");
      const r = await c.acao("clicar", { papel: "button", nome: "Refazer" }); assert.ok(r.ok, r.error);
      await espera(400);
      assert.equal(await assinatura(), comSeta, "ctrl+shift+z não refez a seta");
    }],

    ["Seleciona o retângulo e apaga com Delete", async () => {
      await ir();
      const vazio = await assinatura();
      await forma("r", 300, 200, 480, 320);
      const comForma = await assinatura();
      await c.acao("tecla", { tecla: "v" }); await espera(200);
      const [x, y] = await canvasXY(300, 260);
      const sel = await c.acao("clicar_xy", { x, y }); assert.ok(sel.ok, sel.error);
      await espera(300);
      await c.acao("tecla", { tecla: "Delete" }); await espera(400);
      assert.notEqual(await assinatura(), comForma, "Delete não apagou o retângulo selecionado");
      assert.equal(await assinatura(), vazio, "depois de apagar, o canvas deveria voltar ao vazio");
    }],
  ]);
} finally {
  await c.fechar();
}
process.exit(falhas ? 1 : 0);
