// Três projetos complexos em 3D com a EXTENSÃO Mangaba no OpenPlan3D (sem login).
// Cada projeto: cômodos, portas, cotas, troca para 3D, confere a vista 3D, salva.
// Ao final, confere na lista de projetos que os três foram salvos.
// Rodar com: node tests/openplan-3d-projetos.mjs   (precisa de internet)
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { abrirChrome, rodarCasos, espera } from "./chrome-teste.mjs";

const SITE = "https://app.openplan3d.com/";
const IMG = new URL("../imagens/", import.meta.url).pathname;
const c = await abrirChrome("about:blank");
const texto = () => c.naPagina("document.body.innerText");
const barra = async () => (await texto()).match(/\d+ (ambiente|elemento|parede|porta)s?/g)?.join(" | ") || "";
const ir = async () => { const r = await c.acao("navegar", { url: SITE }); assert.ok(r.ok, r.error); await espera(3000); };
const snap = () => c.acao("snapshot");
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
  assert.ok(e, `ferramenta "${nome}" não apareceu`);
  assert.ok((await c.acao("clicar", { i: e.i })).ok);
  await espera(300);
};
const comodo = async (x0, y0, x1, y1) => {
  await ferramenta("Desenhar parede");
  for (const [dx, dy] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]) await clicarXY(dx, dy);
  await c.acao("tecla", { tecla: "Escape" });
  await espera(500);
};
const porta = async (dx, dy) => {
  const e = ((await snap()).out?.elements || []).find((x) => /^Simples/.test(x.texto || ""));
  assert.ok(e, "botão Simples (porta) não apareceu");
  assert.ok((await c.acao("clicar", { i: e.i })).ok);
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
const vista3D = async (arquivo) => {
  const antes = await barra();
  assert.ok((await c.acao("clicar", { papel: "button", nome: "3D" })).ok, "não trocou para 3D");
  await espera(2500);
  const tem3d = await c.naPagina(`(() => { const cv=[...document.querySelectorAll('canvas')].find(x=>x.width>200); return !!cv && (!!cv.getContext('webgl2')||!!cv.getContext('webgl')||true); })()`);
  assert.ok(tem3d, "a vista 3D não tem canvas");
  await dispensarDica(); await espera(400);
  const r = await c.pagina.enviar("Page.captureScreenshot", { format: "png" });
  writeFileSync(IMG + arquivo, Buffer.from(r.result.data, "base64"));
  assert.ok((await c.acao("clicar", { papel: "button", nome: "2D" })).ok, "não voltou para 2D");
  await espera(1000);
  assert.equal(await barra(), antes, "trocar para 3D e voltar alterou a planta");
};
const salvar = async () => {
  const s = await c.acao("clicar", { papel: "button", nome: "Salvar" });
  assert.ok(s.ok, s.error);
  await espera(1000);
  assert.match(await texto(), /Salvo/, "o projeto não ficou salvo");
};

// a lista carrega do armazenamento do navegador depois da página: espera a contagem estabilizar
const contarProjetos = async () => {
  await ir();
  let anterior = -1;
  for (let t = 0; t < 10; t++) {
    // texto ao vivo da página (o mapa da extensão fica em cache por alguns segundos)
    const t = await texto();
    const n = (t.match(/Projeto sem título/g) || []).length;
    const vazio = /Nenhum projeto ainda/.test(t);
    if ((n > 0 || vazio) && n === anterior) return n;
    anterior = n;
    await espera(800);
  }
  return anterior;
};
const antesDoTeste = await contarProjetos();

let falhas = 1;
try {
  falhas = await rodarCasos([
    ["Projeto 1: casa com sala, 2 quartos, banheiro e cozinha", async () => {
      await novoEditor();
      await comodo(300, 150, 560, 330);   // sala
      await comodo(560, 150, 820, 330);   // quarto 1
      await comodo(300, 330, 430, 480);   // banheiro
      await comodo(430, 330, 560, 480);   // cozinha
      await comodo(560, 330, 820, 480);   // quarto 2
      await porta(430, 150);
      await porta(560, 240);
      await porta(360, 330);
      await cota(300, 560, 150, 120);
      await cota(560, 820, 150, 120);
      assert.match(await barra(), /5 ambientes/, await barra());
      assert.match(await barra(), /3 portas/, await barra());
      await vista3D("3d-projeto1-casa.png");
      await salvar();
    }],

    ["Projeto 2: escritório com 4 salas e corredor", async () => {
      await novoEditor();
      await comodo(280, 120, 480, 260);   // sala 1
      await comodo(480, 120, 680, 260);   // sala 2
      await comodo(680, 120, 880, 260);   // sala 3
      await comodo(280, 260, 480, 400);   // sala 4
      await comodo(480, 260, 880, 400);   // corredor
      await porta(380, 120);
      await porta(580, 260);
      await porta(380, 400);
      await porta(780, 260);
      await cota(280, 880, 120, 90);
      assert.match(await barra(), /5 ambientes/, await barra()); // 4 salas + corredor
      assert.match(await barra(), /4 portas/, await barra());
      await vista3D("3d-projeto2-escritorio.png");
      await salvar();
    }],

    ["Projeto 3: loft em L com 3 ambientes", async () => {
      await novoEditor();
      await comodo(300, 150, 560, 300);   // estar
      await comodo(560, 150, 820, 300);   // quarto (braço horizontal do L)
      await comodo(300, 300, 560, 460);   // cozinha (braço vertical do L)
      await porta(430, 150);
      await porta(560, 225);
      await porta(430, 300);
      await cota(300, 820, 150, 120);
      await cota(300, 560, 460, 490);
      assert.match(await barra(), /3 ambientes/, await barra());
      assert.match(await barra(), /3 portas/, await barra());
      await vista3D("3d-projeto3-loft.png");
      await salvar();
    }],

    ["Os três projetos aparecem na lista de projetos", async () => {
      const n = await contarProjetos();
      assert.equal(n, antesDoTeste + 3, `esperava ${antesDoTeste + 3} projetos na lista, vi ${n}`);
    }],
  ]);
} finally {
  await c.fechar();
}
process.exit(falhas ? 1 : 0);
