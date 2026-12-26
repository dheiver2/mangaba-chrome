// Teste da EXTENSÃO: o print que o agente usa para enxergar a página (ferramenta olhar).
// Confere tamanho, números do snapshot desenhados, dados pessoais cobertos, conversão de
// coordenadas do print (no_print) e um print real do OpenPlan3D com uma sala desenhada.
// Rodar com: node tests/print-agente.mjs   (precisa de internet)
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync } from "node:fs";
import { abrirChrome, rodarCasos, espera } from "./chrome-teste.mjs";

const c = await abrirChrome("about:blank");
const PAGINA = `
  <style>body{font:16px sans-serif;margin:20px} button{margin:8px;padding:10px 18px}</style>
  <h1>Teste do print</h1>
  <button id="b1">Comprar</button><button id="b2">Cancelar</button>
  <p><label>E-mail <input id="email" value="pessoa@exemplo.com.br"></label></p>
  <canvas id="tela" width="400" height="200" style="border:1px solid #999"></canvas>`;

const montar = async () => {
  const r = await c.acao("navegar", { url: "https://example.com/" });
  assert.ok(r.ok, r.error);
  await c.naPagina(`document.body.innerHTML = ${JSON.stringify(PAGINA)}; window.__mgbEls = undefined; true`);
  await espera(300);
};
const olhar = async (args = {}) => {
  const r = await c.acao("olhar", args);
  assert.ok(r.ok, r.error);
  assert.match(r.out.imagem, /^data:image\/jpeg;base64,/);
  return r.out;
};
// cor média de um retângulo do print (no contexto da extensão, que decodifica a imagem)
const corMedia = (imagem, x, y, w, h) => c.painel.avaliar(`(async () => {
  const bmp = await createImageBitmap(await (await fetch(${JSON.stringify(imagem)})).blob());
  const cv = new OffscreenCanvas(bmp.width, bmp.height), g = cv.getContext("2d");
  g.drawImage(bmp, 0, 0);
  const d = g.getImageData(${Math.round(x)}, ${Math.round(y)}, ${Math.max(1, Math.round(w))}, ${Math.max(1, Math.round(h))}).data;
  let s = 0; for (let i = 0; i < d.length; i += 4) s += (d[i] + d[i + 1] + d[i + 2]) / 3;
  return s / (d.length / 4);
})()`);
const retangulo = (sel) => c.naPagina(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return {x: r.left, y: r.top, w: r.width, h: r.height}; })()`);

let falhas = 1;
try {
  falhas = await rodarCasos([
    ["olhar devolve JPEG de até 1280 px com os números do snapshot", async () => {
      await montar();
      const p = await olhar();
      assert.ok(p.largura <= 1280 && p.altura > 0, `tamanho ${p.largura}x${p.altura}`);
      assert.match(p.texto, /elementos marcados com o número do snapshot/);
      assert.ok(p.imagem.length > 5000, "imagem pequena demais");
    }],

    ["Números desenhados ficam sobre os botões (rótulo laranja)", async () => {
      await montar();
      const p = await olhar();
      const b = await retangulo("#b1");
      // o rótulo do número fica no canto de cima do botão, em laranja escuro
      const cinza = await corMedia(p.imagem, b.x * p.escala + 3, (b.y + 3) * p.escala, 6, 6);
      assert.ok(cinza < 200, `não achei o rótulo sobre o botão (média ${cinza.toFixed(0)})`);
      const semMarcas = await olhar({ marcas: false });
      const limpo = await corMedia(semMarcas.imagem, b.x * p.escala + 3, (b.y + 3) * p.escala, 6, 6);
      assert.ok(limpo > cinza + 20, "sem marcas o print deveria ficar limpo nesse ponto");
    }],

    ["Campo com meus dados sai coberto de preto", async () => {
      await montar();
      const p = await olhar({ ocultar: ["pessoa@exemplo.com.br"] });
      assert.match(p.texto, /campo\(s\) com seus dados cobertos/);
      const r = await retangulo("#email");
      const media = await corMedia(p.imagem, (r.x + r.w / 2 - 10) * p.escala, (r.y + r.h / 2 - 3) * p.escala, 20, 6);
      assert.ok(media < 30, `o campo não ficou preto (média ${media.toFixed(0)})`);
    }],

    ["clicar_xy com no_print converte coordenadas do print (página de 1600 px)", async () => {
      await montar();
      await c.pagina.enviar("Emulation.setDeviceMetricsOverride", { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false });
      await espera(400);
      try {
        // botão desenhado no canvas: não existe no DOM, só no print
        await c.naPagina(`(() => { const cv = document.getElementById("tela"); cv.style.marginLeft = "900px";
          const g = cv.getContext("2d"); g.fillStyle = "#1a7f37"; g.fillRect(250, 120, 120, 50);
          cv.onclick = (e) => { const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
            document.title = (x >= 250 && x <= 370 && y >= 120 && y <= 170) ? "acertou" : "errou " + Math.round(x) + "," + Math.round(y); };
          return true; })()`);
        const p = await olhar();
        assert.ok(p.escala < 0.85, `escala ${p.escala} (a página deveria ser maior que o print)`);
        const r = await retangulo("#tela");
        const xPrint = (r.x + 310) * p.escala, yPrint = (r.y + 145) * p.escala;
        const k = await c.acao("clicar_xy", { x: Math.round(xPrint), y: Math.round(yPrint), no_print: true });
        assert.ok(k.ok, k.error);
        await espera(300);
        assert.equal(await c.naPagina("document.title"), "acertou");
      } finally {
        await c.pagina.enviar("Emulation.clearDeviceMetricsOverride");
      }
    }],

    ["Elemento coberto por uma dica não recebe número", async () => {
      await montar();
      await c.naPagina(`(() => { const d = document.createElement("div"); d.id = "dica";
        const a = document.getElementById("b1").getBoundingClientRect(); d.style.cssText = "position:fixed;left:0;top:" + (a.top - 30) + "px;width:100vw;height:" + (a.height + 60) + "px;background:#222;z-index:9";
        const b = document.createElement("button"); b.id = "fechar"; b.textContent = "Entendi"; d.appendChild(b);
        document.body.appendChild(d); window.__mgbEls = undefined; return true; })()`);
      const s = await c.acao("snapshot");
      const els = s.out?.elements || [];
      const coberto = els.find((x) => /Comprar/.test(x.texto || ""));
      const fechar = els.find((x) => /Entendi/.test(x.texto || ""));
      assert.ok(coberto && fechar, "snapshot sem os botões");
      const p = await olhar();
      const vistos = await c.acao("snapshot");
      assert.ok(vistos.ok);
      const r = await retangulo("#b1");
      const media = await corMedia(p.imagem, r.x * p.escala + 3, (r.y + 3) * p.escala, 6, 6);
      assert.ok(media < 50, `o botão coberto deveria aparecer só escuro (média ${media.toFixed(0)}, ${JSON.stringify(r)})`);
    }],

    ["OpenPlan3D: desenha uma sala e o print mostra o editor com números", async () => {
      const r = await c.acao("navegar", { url: "https://app.openplan3d.com/" });
      assert.ok(r.ok, r.error);
      await espera(3000);
      const s = await c.acao("snapshot");
      const novo = (s.out?.elements || []).find((x) => /Começar do Zero|Novo projeto/.test(x.texto || ""));
      assert.ok(novo, "sem botão para criar projeto");
      await c.acao("clicar", { i: novo.i });
      await espera(2500);
      await c.acao("clicar", { papel: "button", nome: "Desenhar parede" });
      const pt = (dx, dy) => c.naPagina(`(() => { const r = document.querySelector('canvas').getBoundingClientRect(); return [Math.round(r.left + ${dx}), Math.round(r.top + ${dy})]; })()`);
      for (const [dx, dy] of [[300, 200], [600, 200], [600, 400], [300, 400], [300, 200]]) {
        const [x, y] = await pt(dx, dy);
        assert.ok((await c.acao("clicar_xy", { x, y })).ok);
      }
      await c.acao("tecla", { tecla: "Escape" });
      await espera(800);
      const p = await olhar();
      assert.match(p.texto, /elementos marcados/);
      mkdirSync("imagens", { recursive: true });
      writeFileSync("imagens/print-agente-openplan.jpg", Buffer.from(p.imagem.split(",")[1], "base64"));
      if (process.env.PRINT_TEXTO) writeFileSync(process.env.PRINT_TEXTO, p.texto);
      assert.ok(p.imagem.length > 20000, "print do editor pequeno demais");
    }],
  ]);
} finally {
  await c.fechar();
}
process.exit(falhas ? 1 : 0);
