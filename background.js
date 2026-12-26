chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- CACHE DE SNAPSHOTS (60s TTL, multi-tab com session) ----
const SNAPSHOT_CACHE = {};
const SNAPSHOT_TTL = 60000; // 60s (configurável)
// ferramentas que só leem a página: não invalidam o mapa guardado
const LEITURA_SEM_EFEITO = new Set(["snapshot", "snapshot_segmentado", "ler", "ler_varias", "links", "listar_abas", "olhar", "esperar", "esperar_por", "aguarda_carregamento", "detectar_paginacao", "segmentar"]);

// Obter session hash da página (localStorage ou meta tag)
const getSessionHash = async (tabId) => {
  try {
    return await Promise.race([new Promise((r) => setTimeout(() => r("nosession"), 1500)), exec(tabId, () => {
      const stored = localStorage.getItem("__auth_token") || localStorage.getItem("session") || "";
      const meta = document.querySelector('meta[name="csrf-token"]')?.content || "";
      const hash = (stored + meta).substring(0, 20);
      return hash || "nosession";
    }).catch(() => "nosession")]);
  } catch { return "nosession"; }
};

const cacheSnapshot = (tabId, url, sessionId, data) => {
  const key = `${tabId}:${url}:${sessionId}`;
  SNAPSHOT_CACHE[key] = { data, ts: Date.now() };
};

const getCachedSnapshot = async (tabId, url) => {
  const sessionId = await getSessionHash(tabId);
  const key = `${tabId}:${url}:${sessionId}`;
  const cached = SNAPSHOT_CACHE[key];
  if (cached && Date.now() - cached.ts < SNAPSHOT_TTL) return cached.data;
  delete SNAPSHOT_CACHE[key];
  return null;
};

// apaga todo mapa guardado da aba, sem rodar nada na página: com um aviso "Sair do site?"
// aberto, qualquer script na aba fica parado e o agente travava aqui
const invalidateSnapshot = async (tabId) => {
  for (const k of Object.keys(SNAPSHOT_CACHE)) if (k.startsWith(`${tabId}:`)) delete SNAPSHOT_CACHE[k];
};

// windowId vem do side panel que enviou a mensagem (ele sabe em qual janela está,
// via chrome.windows.getCurrent()). Sem isso, "currentWindow" aqui no service worker
// resolve pra ÚLTIMA janela com foco do SO, não necessariamente a do side panel que
// pediu — com várias janelas do Chrome abertas, isso lia a aba errada silenciosamente.
// permitirInterna: ações que só trocam o endereço (navegar, voltar…) funcionam também a
// partir de uma aba nova ou about:blank, onde não dá para ler nem mexer na página.
// ---- Google Ads: trava fixa de cobrança e confirmação humana para alterações ----
// Cobrança e pagamento nunca são feitos pela extensão. Alterações pedem confirmação numa caixa
// nativa da página, que só o usuário responde.
const ADS_BLOQUEAR = /fundos|pagamento|pagar|cobran|cart[aã]o|\bpix\b|faturamento|termos e condi|excluir conta|apagar conta|remover conta|delete account|add funds|payment|billing/i;
const ADS_CONFIRMAR = /pausar|ativar|salvar|aplicar|remover|excluir|alterar|editar|publicar|confirmar|enviar|criar|or[çc]amento|lance|pause|enable|save|apply|remove|delete|edit|create|digit|escrever/i;
const ehAds = (url) => { try { return /(^|\.)ads\.google\.com$/.test(new URL(url).hostname); } catch { return false; } };

// Rótulo visível do elemento [i] (para decidir se é cobrança ou alteração).
function rotuloDe(tabId, i) {
  return exec(tabId, (idx) => {
    const el = (window.__mgbEls || [])[idx];
    if (!el) return "";
    return String(el.getAttribute("aria-label") || el.innerText || el.value || el.title || "").replace(/\s+/g, " ").slice(0, 120);
  }, [i]).catch(() => "");
}

async function guardaAds(tab, ferramenta, rotulo, texto) {
  if (!ehAds(tab.url)) return;
  const url = tab.url || "";
  const nome = String(rotulo || "").slice(0, 120);
  if (/\/billing|\/payments/i.test(url) || ADS_BLOQUEAR.test(nome) || ADS_BLOQUEAR.test(String(texto || ""))) {
    throw new Error("bloqueado: cobrança ou pagamento no Google Ads precisa ser feito por você, na sua conta");
  }
  if (ferramenta === "digitar" || ADS_CONFIRMAR.test(nome) || ADS_CONFIRMAR.test(String(texto || ""))) {
    const pergunta = "Mangaba AI quer executar no Google Ads:\n\n" + ferramenta + " — \"" + (nome || texto || "").slice(0, 80) + "\"\n\nPermitir?";
    const ok = await exec(tab.id, (msg) => window.confirm(msg), [pergunta]).catch(() => false);
    if (ok !== true) throw new Error("cancelado: você não confirmou esta ação no Google Ads");
  }
}

// ---- Verificação de efeito: a ação mudou algo na página? ----
// Foto leve da página (URL, tamanho do texto, nº de elementos, diálogo aberto). Serve para
// dizer ao agente se o clique teve efeito, em vez de seguir como se tivesse dado certo.
function fotoFn() {
  // estado dos controles: expandido/marcado/selecionado/pressionado, valores e checkboxes
  const partes = [...document.querySelectorAll('[aria-expanded],[aria-checked],[aria-selected],[aria-pressed],input,select,textarea')]
    .map((e) => [e.getAttribute("aria-expanded"), e.getAttribute("aria-checked"), e.getAttribute("aria-selected"), e.getAttribute("aria-pressed"), e.value, e.checked ? 1 : 0].join("~"))
    .join("|");
  let h = 0;
  for (let k = 0; k < partes.length; k++) h = (h * 31 + partes.charCodeAt(k)) | 0;
  return {
    url: location.href,
    txt: document.body ? document.body.innerText.length : 0,
    els: document.getElementsByTagName("*").length,
    modal: !!document.querySelector('[role="dialog"]:not([hidden]),dialog[open]'),
    ctl: partes.length + ":" + h,
  };
}
const fotoMudou = (a, b) => !a || !b || a.url !== b.url || a.txt !== b.txt || a.els !== b.els || a.modal !== b.modal || a.ctl !== b.ctl;

// Google Ads e outras páginas pesadas recebem mais tempo para estabilizar.
const limiteDeEspera = (url) => (ehAds(url) ? 10000 : 4000);

// Espera a página parar de mudar (duas fotos iguais seguidas) ou estourar o limite.
async function esperarEstavel(tabId, limiteMs = 4000) {
  const inicio = Date.now();
  let anterior = null, iguais = 0;
  while (Date.now() - inicio < limiteMs) {
    await sleep(300);
    const f = await exec(tabId, fotoFn).catch(() => null);
    if (!f) continue;
    if (anterior && !fotoMudou(anterior, f)) { if (++iguais >= 2) return f; } else iguais = 0;
    anterior = f;
  }
  return anterior;
}

async function getTab(windowId, permitirInterna = false) {
  const query = windowId ? { active: true, windowId } : { active: true, currentWindow: true };
  const [tab] = await chrome.tabs.query(query);
  if (!tab?.id) throw new Error("Página não acessível");
  if (!permitirInterna && /^(chrome|edge|about|chrome-extension):/.test(tab.url || ""))
    throw new Error("esta aba é uma página interna do navegador; use navegar para abrir um site");
  return tab;
}

function exec(tabId, func, args = []) {
  return chrome.scripting
    .executeScript({ target: { tabId }, func, args })
    .then((r) => r[0].result);
}

// ---- funções injetadas na página ----
// Os elementos ficam em window.__mgbEls (referências vivas): funciona com
// Shadow DOM e iframes same-origin, onde seletores por atributo falhariam.
// ---- Print para o agente (olhar) ----
// O print sai em JPEG de até 1280 px de largura, com o número do snapshot desenhado em cada
// elemento visível (o modelo responde "clicar 14" em vez de adivinhar posição) e com os
// campos que contêm "meus dados" cobertos: o valor real nunca chega ao modelo, nem em imagem.
const PRINT_LARGURA_MAX = 1280;
const caixasDaTelaFn = (ocultar) => {
  const vw = innerWidth, vh = innerHeight;
  const visivel = (r) => r.width >= 4 && r.height >= 4 && r.bottom > 0 && r.right > 0 && r.top < vh && r.left < vw;
  const caixa = (r) => ({ x: Math.max(0, r.left), y: Math.max(0, r.top), w: Math.min(r.right, vw) - Math.max(0, r.left), h: Math.min(r.bottom, vh) - Math.max(0, r.top) });
  const els = window.__mgbEls;
  const marcas = [];
  // só numera o que está à vista: elemento coberto (dica, modal por cima) confunde o modelo
  const descoberto = (el, c) => {
    for (const [px, py] of [[c.x + c.w / 2, c.y + c.h / 2], [c.x + 3, c.y + 3], [c.x + c.w - 3, c.y + c.h - 3]]) {
      const topo = document.elementFromPoint(px, py);
      if (topo && (topo === el || el.contains(topo) || topo.contains(el))) return true;
    }
    return false;
  };
  (els || []).forEach((el, i) => {
    if (!el || !el.isConnected) return;
    const r = el.getBoundingClientRect();
    if (!visivel(r)) return;
    const c = caixa(r);
    if (!descoberto(el, c)) return;
    const nome = (el.getAttribute("aria-label") || el.innerText || el.value || el.getAttribute("title") || el.getAttribute("placeholder") || el.tagName.toLowerCase())
      .replace(/\s+/g, " ").trim().slice(0, 30);
    marcas.push({ i, ...c, nome });
  });
  const cobrir = [];
  const valores = (ocultar || []).filter((v) => typeof v === "string" && v.length >= 3);
  if (valores.length) {
    for (const el of document.querySelectorAll("input, textarea, [contenteditable=''], [contenteditable='true']")) {
      const v = el.value ?? el.innerText ?? "";
      if (!valores.some((x) => v.includes(x))) continue;
      const r = el.getBoundingClientRect();
      if (visivel(r)) cobrir.push(caixa(r));
    }
  }
  return { vw, vh, temEls: Array.isArray(els), marcas: marcas.slice(0, 150), cobrir };
};

function base64DeBuffer(buf) {
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

async function capturarTela(tab, { marcas = true, ocultar = [] } = {}) {
  let info = await exec(tab.id, caixasDaTelaFn, [ocultar]).catch(() => null);
  if (marcas && info && (!info.temEls || !info.marcas.length)) {
    // sem snapshot, ou índices velhos (a página trocou de tela): refaz os índices
    await exec(tab.id, snapshotFn).catch(() => null);
    await invalidateSnapshot(tab.id);
    info = await exec(tab.id, caixasDaTelaFn, [ocultar]).catch(() => info);
  }
  // captureVisibleTab exige activeTab (que o painel lateral não concede); o depurador, que a
  // extensão já usa para cliques reais, captura a aba sem isso
  let bruto = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" }).catch(() => null);
  if (!bruto) bruto = "data:image/png;base64," + (await cdp(tab.id, "Page.captureScreenshot", { format: "png" })).data;
  const bmp = await createImageBitmap(await (await fetch(bruto)).blob());
  const vw = info?.vw || bmp.width, vh = info?.vh || bmp.height;
  const escala = Math.min(1, PRINT_LARGURA_MAX / vw);   // pixels do print por pixel da página
  const W = Math.round(vw * escala), H = Math.round(vh * escala);
  const tela = new OffscreenCanvas(W, H);
  const g = tela.getContext("2d");
  g.drawImage(bmp, 0, 0, W, H);
  g.fillStyle = "#000";
  for (const c of info?.cobrir || []) g.fillRect(c.x * escala, c.y * escala, c.w * escala, c.h * escala);
  const lista = marcas ? info?.marcas || [] : [];
  g.font = "bold 13px sans-serif";
  g.textBaseline = "top";
  for (const m of lista) {
    const x = m.x * escala, y = m.y * escala;
    g.strokeStyle = "rgba(240,120,30,.9)"; g.lineWidth = 1.5;
    g.strokeRect(x, y, m.w * escala, m.h * escala);
    const rot = String(m.i), lw = g.measureText(rot).width + 6;
    // número dentro do canto da caixa (fora dela, encostaria no elemento vizinho)
    const ly = m.h * escala >= 18 ? y + 1 : y >= 15 ? y - 15 : y;
    g.fillStyle = "#D95F0E"; g.fillRect(x + 1, ly, lw, 15);
    g.fillStyle = "#fff"; g.fillText(rot, x + 4, ly + 1.5);
  }
  const blob = await tela.convertToBlob({ type: "image/jpeg", quality: 0.72 });
  const imagem = "data:image/jpeg;base64," + base64DeBuffer(await blob.arrayBuffer());
  await chrome.storage.session.set({ ["escalaPrint:" + tab.id]: escala }).catch(() => {});
  // legenda em texto: o modelo casa o número que vê com o nome do elemento (sem ela, número
  // colado no texto de botão pequeno é lido errado)
  const legenda = lista.slice(0, 80).map((m) => `[${m.i}] ${m.nome}`).join(" · ").slice(0, 2500);
  const texto = `print da tela anexado (${W}x${H} px; 1 px do print = ${(1 / escala).toFixed(2)} px da página)` +
    (lista.length ? `; ${lista.length} elementos marcados com o número do snapshot: use clicar com esse i. Legenda: ${legenda}` : "") +
    (info?.cobrir?.length ? `; ${info.cobrir.length} campo(s) com seus dados cobertos de preto` : "") +
    ". Ponto sem número: clicar_xy/arrastar_xy com as coordenadas do print e no_print=true.";
  return { texto, imagem, largura: W, altura: H, escala };
}

// converte coordenadas do último print para pixels da página
async function deCoordenadaDoPrint(tabId, args, ...campos) {
  if (!args.no_print) return args;
  const chave = "escalaPrint:" + tabId;
  const escala = (await chrome.storage.session.get(chave).catch(() => ({})))[chave] || 1;
  const novo = { ...args };
  for (const c of campos) if (novo[c] != null) novo[c] = +novo[c] / escala;
  return novo;
}

const snapshotFn = () => {
  const vis = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const SEL = 'a[href],button,input,select,textarea,canvas[aria-label],[role="button"],[role="link"],[role="textbox"],[contenteditable="true"]';
  const cands = [];
  let varridos = 0;
  // Limites expandidos para sites densos (planilhas, tabelas, formulários grandes)
  const MAX_CANDIDATES = 180;  // 160 → 180
  const MAX_TRAVERSALS = 5000;

  const walk = (root) => {
    if (!root || cands.length >= MAX_CANDIDATES || varridos > MAX_TRAVERSALS) return;
    const jaCandidato = new Set();
    for (const el of root.querySelectorAll(SEL)) {
      if (cands.length >= MAX_CANDIDATES) break;
      if (vis(el)) { cands.push(el); jaCandidato.add(el); }
    }
    for (const el of root.querySelectorAll("*")) {
      if (cands.length >= MAX_CANDIDATES || ++varridos > MAX_TRAVERSALS) break;
      if (el.shadowRoot) walk(el.shadowRoot);
      else if (el.tagName === "IFRAME") { try { walk(el.contentDocument); } catch { /* cross-origin */ } }
      // Heurística extra: divs/spans "clicáveis" sem tag semântica nem role — comum em
      // SPAs React/Vue que usam onClick em vez de <button> (ex.: cards de dashboard).
      // cursor:pointer é o sinal mais forte disponível sem inspecionar listeners JS
      // (impossível via DOM puro). Ignora elementos grandes demais (prováveis containers
      // com clique delegado, não itens específicos) para não virarem "botões" do tamanho da tela.
      else if (!jaCandidato.has(el) && vis(el)) {
        const r = el.getBoundingClientRect();
        const grandeDemais = r.width > innerWidth * 0.9 && r.height > innerHeight * 0.5;
        if (!grandeDemais && getComputedStyle(el).cursor === "pointer") {
          cands.push(el);
          jaCandidato.add(el);
        }
      }
    }
  };
  walk(document);
  const editorDocs = document.querySelector(".kix-appview-editor");
  if (editorDocs && vis(editorDocs)) cands.unshift(editorDocs);
  // PRIORIZA o que está na viewport: após rolar até os comentários, o campo entra na lista dos 80 visíveis
  const VIEWPORT_LIMIT = 80;   // 45 → 80 elementos na viewport
  const OFFSCREEN_LIMIT = 80;  // +80 elementos fora da viewport
  const emTela = (el) => { const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; };
  const els = [];
  for (const el of cands) if (els.length < VIEWPORT_LIMIT && emTela(el)) els.push(el);
  for (const el of cands) if (els.length < VIEWPORT_LIMIT + OFFSCREEN_LIMIT && !emTela(el)) els.push(el);
  window.__mgbEls = els;
  const alt = Math.max(1, document.documentElement.scrollHeight);
  return {
    url: location.href,
    title: document.title,
    rolagem: Math.min(100, Math.round(((scrollY + innerHeight) / alt) * 100)),
    elements: els.map((el, i) => {
      const r = el.getBoundingClientRect();
      return {
        i,
        tag: el.tagName.toLowerCase(),
        tipo: el.type || el.getAttribute("role") || "",
        texto: el === editorDocs
          ? "área de edição do documento (já com cursor: use escrever; para conferir, ler)"
          : (el.innerText || el.value || el.placeholder || el.getAttribute("aria-label") || "")
            .trim().replace(/\s+/g, " ").slice(0, 70),
        href: el.tagName === "A" && el.href ? String(el.href).slice(0, 70) : undefined,
        valor: el.value && el.type !== "password" ? String(el.value).slice(0, 40) : undefined,
        naTela: r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth
      };
    }),
    trecho: (document.body?.innerText || "").replace(/\s+/g, " ").slice(0, 1000)  // 700 → 1000 chars
  };
};
// Mapa detalhado do formulário. Usa o MESMO percurso do snapshot para que os
// índices [i] sejam consistentes entre snapshot/formulario/clicar/preencher.
const formFn = () => {
  const vis = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const SEL = 'a[href],button,input,select,textarea,[role="button"],[role="link"],[role="textbox"],[contenteditable="true"]';
  const cands = [];
  let varridos = 0;
  const walk = (root) => {
    if (!root || cands.length >= 160 || varridos > 5000) return;
    for (const el of root.querySelectorAll(SEL)) {
      if (cands.length >= 160) break;
      if (vis(el)) cands.push(el);
    }
    for (const el of root.querySelectorAll("*")) {
      if (cands.length >= 160 || ++varridos > 5000) break;
      if (el.shadowRoot) walk(el.shadowRoot);
      else if (el.tagName === "IFRAME") { try { walk(el.contentDocument); } catch { /* cross-origin */ } }
    }
  };
  walk(document);
  const emTela = (el) => { const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; };
  const els = [];
  for (const el of cands) if (els.length < 45 && emTela(el)) els.push(el);
  for (const el of cands) if (els.length < 45 && !emTela(el)) els.push(el);
  window.__mgbEls = els;
  const rotulo = (el) => {
    if (el.id) { const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`); if (l) return l.innerText; }
    const p = el.closest("label");
    if (p) return p.innerText;
    return el.getAttribute("aria-label") || el.placeholder || el.name || "";
  };
  const linhas = [];
  els.forEach((el, i) => {
    const t = el.tagName.toLowerCase();
    const ehCampo = t === "input" || t === "select" || t === "textarea" || el.isContentEditable;
    const ehEnvio = (t === "button" && (el.type === "submit" || !el.type)) || (t === "input" && el.type === "submit");
    if (!ehCampo && !ehEnvio) return;
    const nome = (rotulo(el) || el.innerText || "").trim().replace(/\s+/g, " ").slice(0, 60);
    const base = `[${i}] ${t}${el.type ? ":" + el.type : ""} "${nome}"`;
    if (ehEnvio) { linhas.push(`${base} (botão de envio)`); return; }
    if (t === "select") {
      const ops = [...el.options].map((o) => o.text.trim().slice(0, 30)).slice(0, 12).join(" | ");
      linhas.push(`${base} opções: ${ops} (selecionado: "${el.options[el.selectedIndex]?.text?.trim() || ""}")`);
    } else if (el.type === "checkbox" || el.type === "radio") {
      linhas.push(`${base} ${el.checked ? "[x]" : "[ ]"} valor:${String(el.value).slice(0, 20)}`);
    } else if (el.type === "password") {
      linhas.push(`${base} (SENHA — não preencher; o usuário digita)`);
    } else {
      linhas.push(`${base} valor atual: "${String(el.value || "").slice(0, 40)}"${el.required ? " *obrigatório" : ""}`);
    }
  });
  return linhas.length ? linhas.join("\n") : "(nenhum campo de formulário visível nesta página)";
};
const preencherFn = (campos) => {
  const res = [];
  for (const c of campos || []) {
    const el = (window.__mgbEls || [])[c.i];
    if (!el) { res.push(`[${c.i}] não encontrado`); continue; }
    if (el.type === "password") { res.push(`[${c.i}] recusado: campo de senha`); continue; }
    const o = el.style.outline;
    el.style.outline = "3px solid #F0781E";
    setTimeout(() => (el.style.outline = o), 900);
    el.focus();
    if (el.isContentEditable) el.textContent = String(c.texto ?? "");
    else {
      const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const set = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      set ? set.call(el, String(c.texto ?? "")) : (el.value = String(c.texto ?? ""));
    }
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    const valido = el.checkValidity ? el.checkValidity() : true;
    res.push(`[${c.i}] preenchido${valido ? "" : " (o site marcou como INVÁLIDO: " + (el.validationMessage || "").slice(0, 60) + ")"}`);
  }
  return res.join("; ");
};
const selecionarFn = (i, opcao) => {
  const el = (window.__mgbEls || [])[i];
  if (!el || el.tagName !== "SELECT") return "[" + i + "] não é um dropdown (select)";
  const alvo = String(opcao).toLowerCase().trim();
  const idx = [...el.options].findIndex((o) =>
    o.value.toLowerCase() === alvo || o.text.toLowerCase().trim() === alvo || o.text.toLowerCase().includes(alvo));
  if (idx < 0) return `opção "${opcao}" não encontrada em [${i}]`;
  el.selectedIndex = idx;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return `selecionei "${el.options[idx].text.trim()}" em [${i}]`;
};
const marcarFn = (i, valor) => {
  const el = (window.__mgbEls || [])[i];
  if (!el || (el.type !== "checkbox" && el.type !== "radio")) return "[" + i + "] não é checkbox/radio";
  const querer = valor !== false;
  if (el.checked !== querer) el.click(); // click dispara os eventos que frameworks esperam
  return (querer ? "marquei" : "desmarquei") + " [" + i + "]";
};
// Localiza o elemento [i] para uma ação "de verdade": rola até ele e devolve o centro em
// coordenadas da janela principal (somando os iframes), avisando se está coberto ou desabilitado.
// Upload sem caminho de disco: monta um File a partir de base64 e dispara input/change.
// Campos de arquivo costumam ficar escondidos (snapshot não os lista): localiza por índice ou por rótulo.
const uploadFn = (i, rotulo, nome, b64, tipo) => {
  let el = Number.isInteger(i) && window.__mgbEls ? window.__mgbEls[i] : null;
  if (el && !(el.tagName === "INPUT" && el.type === "file")) el = null;
  if (!el) {
    const todos = [...document.querySelectorAll('input[type="file"]')];
    const r = String(rotulo || "").trim().toLowerCase();
    const achados = r ? todos.filter((x) => {
      const lab = x.labels && x.labels[0] ? x.labels[0].textContent : "";
      return [lab, x.getAttribute("aria-label"), x.name, x.id].some((t) => String(t || "").toLowerCase().includes(r));
    }) : todos;
    if (achados.length !== 1) return { ok: false, erro: achados.length ? "rótulo ambíguo: há mais de um campo de arquivo" : "campo de arquivo não encontrado; informe i ou um rótulo" };
    el = achados[0];
  }
  let bin;
  try { bin = atob(b64); } catch { return { ok: false, erro: "conteúdo base64 inválido" }; }
  const bytes = new Uint8Array(bin.length);
  for (let k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k);
  const dt = new DataTransfer();
  dt.items.add(new File([bytes], nome, { type: tipo || "application/octet-stream" }));
  el.files = dt.files;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return { ok: true, nome, tamanho: bytes.length };
};
const alvoFn = (i) => {
  const el = (window.__mgbEls || [])[i];
  if (!el) return { ok: false, erro: "o elemento [" + i + "] não existe; faça snapshot de novo" };
  if (!el.isConnected) return { ok: false, erro: "o elemento [" + i + "] saiu da página (ela mudou); faça snapshot de novo" };
  el.scrollIntoView({ block: "center", inline: "center" });
  const r = el.getBoundingClientRect();
  if (r.width === 0 || r.height === 0) return { ok: false, erro: "o elemento [" + i + "] está invisível" };
  const doc = el.ownerDocument;
  const vw = doc.defaultView;
  // ponto de toque: centro do pedaço visível do elemento
  let x = (Math.max(r.left, 0) + Math.min(r.right, vw.innerWidth)) / 2;
  let y = (Math.max(r.top, 0) + Math.min(r.bottom, vw.innerHeight)) / 2;
  const raiz = el.getRootNode();
  const topo = (raiz.elementFromPoint ? raiz : doc).elementFromPoint(x, y);
  const descrever = (n) => (n.tagName.toLowerCase() + " \"" + (n.innerText || n.getAttribute("aria-label") || "").trim().slice(0, 40) + "\"");
  const coberto = topo && topo !== el && !el.contains(topo) && !topo.contains(el) ? descrever(topo) : null;
  let w = vw;
  while (w && w.frameElement) {
    const fr = w.frameElement.getBoundingClientRect();
    x += fr.left + w.frameElement.clientLeft;
    y += fr.top + w.frameElement.clientTop;
    w = w.parent;
  }
  return { ok: true, x, y, coberto, desabilitado: !!el.disabled || el.getAttribute("aria-disabled") === "true" };
};

// Localiza por papel e nome visível (ex.: papel "button", nome "Pausar"), sem depender do índice.
// Exato antes de parcial; avisa se há mais de um candidato com o mesmo nome exato.
const alvoNomeFn = (papel, nome) => {
  const alvo = String(nome || "").toLowerCase().trim();
  if (!alvo) return { ok: false, erro: "informe o nome visível do elemento" };
  const papelPedido = String(papel || "").toLowerCase().trim();
  const papelDe = (el) => {
    const r = el.getAttribute("role");
    if (r) return r.toLowerCase();
    const t = el.tagName.toLowerCase();
    if (t === "a") return "link";
    if (t === "button") return "button";
    if (t === "select") return "combobox";
    if (t === "textarea") return "textbox";
    if (t === "input") {
      const ty = (el.type || "text").toLowerCase();
      if (ty === "button" || ty === "submit" || ty === "reset") return "button";
      if (ty === "checkbox") return "checkbox";
      if (ty === "radio") return "radio";
      return "textbox";
    }
    return "";
  };
  const nomeDe = (el) => String(el.getAttribute("aria-label") || (el.labels && el.labels[0] && el.labels[0].innerText) || el.value || el.innerText || el.title || "").toLowerCase().trim();
  // Coleta elementos da página, dos shadow roots abertos e dos iframes da mesma origem.
  const SEL = 'a[href],button,input,select,textarea,summary,[role],[contenteditable="true"],[onclick]';
  const coletar = (raiz, docDoEl, saida) => {
    for (const el of raiz.querySelectorAll(SEL)) saida.push({ el, doc: docDoEl });
    for (const el of raiz.querySelectorAll("*")) {
      if (el.shadowRoot) coletar(el.shadowRoot, docDoEl, saida);
      if (el.tagName === "IFRAME") {
        try { if (el.contentDocument) coletar(el.contentDocument, el.contentDocument, saida); } catch { /* outra origem: fica de fora */ }
      }
    }
    return saida;
  };
  const todos = coletar(document, document, []);
  const visivel = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const cand = todos.filter((x) => visivel(x.el) && (!papelPedido || papelDe(x.el) === papelPedido));
  const pick = cand.find((x) => nomeDe(x.el) === alvo) || cand.find((x) => nomeDe(x.el).includes(alvo));
  if (!pick) return { ok: false, erro: "nenhum " + (papelPedido || "elemento") + " com o nome \"" + nome + "\" está visível na página" };
  const el = pick.el;
  const exatos = cand.filter((x) => nomeDe(x.el) === alvo).length;
  el.scrollIntoView({ block: "center", inline: "center" });
  window.__mgbAlvo = el;
  // coordenadas no viewport da aba: soma o deslocamento de cada iframe até o topo
  const r = el.getBoundingClientRect();
  let x = (Math.max(r.left, 0) + Math.min(r.right, el.ownerDocument.defaultView.innerWidth)) / 2;
  let y = (Math.max(r.top, 0) + Math.min(r.bottom, el.ownerDocument.defaultView.innerHeight)) / 2;
  let w = el.ownerDocument.defaultView;
  while (w && w.frameElement) {
    const fr = w.frameElement.getBoundingClientRect();
    x += fr.left + w.frameElement.clientLeft;
    y += fr.top + w.frameElement.clientTop;
    w = w.parent;
  }
  const topo = el.getRootNode().elementFromPoint ? el.getRootNode().elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
  const coberto = topo && topo !== el && !el.contains(topo) && !topo.contains(el) ? topo.tagName.toLowerCase() : null;
  return { ok: true, x, y, coberto, nome: nomeDe(el), ambiguo: exatos > 1, desabilitado: !!el.disabled || el.getAttribute("aria-disabled") === "true" };
};

// Foca o campo [i] e seleciona o conteúdo, para o texto digitado substituir o que havia.
const focoFn = (i, selecionar) => {
  const el = (window.__mgbEls || [])[i];
  if (!el || !el.isConnected) return { ok: false, erro: "o elemento [" + i + "] não está mais na página; faça snapshot de novo" };
  if (el.type === "password") return { ok: false, erro: "recusado: campo de senha — peça que o usuário digite manualmente" };
  el.scrollIntoView({ block: "center" });
  el.focus();
  if (selecionar) {
    if (typeof el.select === "function" && /^(INPUT|TEXTAREA)$/.test(el.tagName)) el.select();
    else if (el.isContentEditable) {
      const sel = el.ownerDocument.getSelection();
      const range = el.ownerDocument.createRange();
      range.selectNodeContents(el);
      sel.removeAllRanges();
      sel.addRange(range);
    }
  }
  return { ok: true };
};

// Valor atual do campo [i], para conferir se a digitação pegou.
const valorFn = (i) => {
  const el = (window.__mgbEls || [])[i];
  if (!el) return null;
  return el.isContentEditable ? el.innerText : String(el.value ?? el.innerText ?? "");
};

// Há um campo editável com foco neste frame? (para escrever em editores como o Google Docs)
const focoEditavelFn = () => {
  if (!document.hasFocus()) return false;
  const a = document.activeElement;
  return !!a && (a.isContentEditable || /^(INPUT|TEXTAREA)$/.test(a.tagName));
};

const clickFn = (i) => {
  const el = (window.__mgbEls || [])[i];
  if (!el) return "elemento [" + i + "] não encontrado (a página mudou? refaça o snapshot agindo de novo)";
  if (!el.isConnected) return "o elemento [" + i + "] saiu da página (ela mudou); faça snapshot de novo";
  el.scrollIntoView({ block: "center" });
  const o = el.style.outline;
  el.style.outline = "3px solid #F0781E";
  setTimeout(() => (el.style.outline = o), 700);
  const r = el.getBoundingClientRect();
  const opts = { bubbles: true, cancelable: true, view: window, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 };
  for (const [Ctor, type] of [[PointerEvent, "pointerdown"], [MouseEvent, "mousedown"], [PointerEvent, "pointerup"], [MouseEvent, "mouseup"]])
    el.dispatchEvent(new Ctor(type, opts));
  el.click();
  return "cliquei em [" + i + "]";
};
// Editores ricos (Google Docs etc.) escrevem num iframe contenteditable que o snapshot
// não enxerga. Roda em TODOS os frames: o que tiver o corpo editável recebe o texto.
const escreverFn = (texto) => {
  const corpo = document.body;
  if (!corpo || !corpo.isContentEditable) return { ok: false };
  const antes = corpo.innerText;
  corpo.focus();
  document.execCommand("insertText", false, texto);
  // só vale se o texto apareceu de fato; sem isto o agente afirmava que escreveu sem escrever
  const depois = corpo.innerText;
  const trecho = texto.trim().slice(0, 25);
  return { ok: depois !== antes && (!trecho || depois.includes(trecho)), frame: location.hostname };
};

const typeFn = (i, texto) => {
  const el = (window.__mgbEls || [])[i];
  if (!el) return "elemento [" + i + "] não encontrado";
  if (el.type === "password") return "recusado: campo de senha — peça que o usuário digite manualmente";
  const o = el.style.outline;
  el.style.outline = "3px solid #F0781E";
  setTimeout(() => (el.style.outline = o), 700);
  el.focus();
  if (el.isContentEditable) {
    const sel = el.ownerDocument.getSelection();
    const range = el.ownerDocument.createRange();
    range.selectNodeContents(el);
    sel.removeAllRanges();
    sel.addRange(range);
    if (!el.ownerDocument.execCommand("insertText", false, texto)) el.textContent = texto;
  } else {
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const set = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    set ? set.call(el, texto) : (el.value = texto);
  }
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return "digitei em [" + i + "]";
};
const keyFn = (i, key) => {
  const el = (window.__mgbEls || [])[i] || document.activeElement;
  const codigos = { Enter: 13, Tab: 9, Escape: 27, Backspace: 8, Delete: 46, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39 };
  const kc = codigos[key] || (key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0);
  for (const type of ["keydown", "keypress", "keyup"]) {
    const ev = new KeyboardEvent(type, { key, code: key, bubbles: true, cancelable: true });
    Object.defineProperty(ev, "keyCode", { get: () => kc });
    Object.defineProperty(ev, "which", { get: () => kc });
    el.dispatchEvent(ev);
  }
  if (key === "Enter") el.closest("form")?.requestSubmit?.();
  return "pressionei " + key;
};
// Rola a janela, ou o painel rolável do elemento [i], ou o maior painel visível da tela.
const scrollFn = (dir, i) => {
  const passo = dir === "cima" ? -600 : 600;
  const rolavel = (e) => e && e.scrollHeight > e.clientHeight + 4 && /(auto|scroll)/.test(getComputedStyle(e).overflowY);
  const se = document.scrollingElement || document.documentElement;
  if (!Number.isInteger(i) && rolavel(se)) { window.scrollBy({ top: passo, behavior: "instant" }); return "rolei a página para " + dir; }
  let alvo = null;
  const el = Number.isInteger(i) ? (window.__mgbEls || [])[i] : null;
  if (el) { let e = el; while (e && !rolavel(e)) e = e.parentElement; alvo = e; }
  if (!alvo) {
    const vh = window.innerHeight, vw = window.innerWidth;
    const cands = [...document.querySelectorAll("*")].filter((e) => {
      if (!rolavel(e)) return false;
      const r = e.getBoundingClientRect();
      return r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw;
    });
    cands.sort((a, b) => b.clientHeight * b.clientWidth - a.clientHeight * a.clientWidth);
    alvo = cands[0] || null;
  }
  if (!alvo) { window.scrollBy({ top: passo, behavior: "instant" }); return "rolei a página para " + dir + " (não achei painel rolável)"; }
  alvo.scrollBy({ top: passo, behavior: "instant" });
  return "rolei o painel " + (alvo.id ? "#" + alvo.id : alvo.tagName.toLowerCase()) + " para " + dir;
};
// rola até o elemento mais específico que contém um texto (ex.: "comentários"),
// preferindo uma ocorrência que ainda NÃO está visível na tela.
const scrollToTextFn = (texto) => {
  const alvo = String(texto).toLowerCase().trim();
  if (!alvo) return "texto vazio";
  const textoDe = (el) => (el.textContent || el.getAttribute?.("aria-label") || "").toLowerCase();
  // só os elementos mais internos que contêm o texto (antes, os ancestores enchiam a lista e
  // a primeira ocorrência — muitas vezes o índice no topo — sempre vencia)
  const achados = [];
  for (const el of document.body.querySelectorAll("*")) {
    if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(el.tagName)) continue;
    if (!textoDe(el).includes(alvo)) continue;
    if ([...el.children].some((ch) => textoDe(ch).includes(alvo))) continue;
    if (!el.getClientRects().length) continue; // invisível
    achados.push(el);
    if (achados.length >= 200) break;
  }
  if (!achados.length) return `texto "${texto}" não encontrado na página`;
  const emNavegacao = (el) => !!el.closest("nav, [role=navigation], #toc, .toc, .vector-toc, aside");
  const cabecalho = (el) => !!el.closest("h1, h2, h3, h4, h5, h6, [role=heading]");
  const exato = (el) => textoDe(el).trim() === alvo;
  const foraDaTela = (el) => { const r = el.getBoundingClientRect(); return r.top < 0 || r.bottom > innerHeight; };
  // preferência: cabeçalho fora de menus > texto exato fora de menus > qualquer um fora de menus > o resto
  const escolhido =
    achados.find((el) => cabecalho(el) && !emNavegacao(el)) ||
    achados.find((el) => exato(el) && !emNavegacao(el)) ||
    achados.find((el) => !emNavegacao(el) && foraDaTela(el)) ||
    achados.find((el) => !emNavegacao(el)) ||
    achados.find(foraDaTela) || achados[0];
  escolhido.scrollIntoView({ block: "center", behavior: "instant" });
  return `rolei até "${texto}"` + (cabecalho(escolhido) ? " (cabeçalho)" : "");
};
const readFn = (offset) => {
  const t = document.body?.innerText || "";
  const o = Math.max(0, offset | 0);
  const parte = t.slice(o, o + 6000);
  return parte + (t.length > o + 6000
    ? `\n[...a página tem ${t.length} caracteres; para continuar use "ler" com offset=${o + 6000}]`
    : "");
};
// passa o mouse sobre um elemento (revela menus suspensos / tooltips que só aparecem no hover)
const hoverFn = (i) => {
  const el = (window.__mgbEls || [])[i];
  if (!el) return "elemento [" + i + "] não encontrado";
  el.scrollIntoView({ block: "center" });
  const r = el.getBoundingClientRect();
  const opts = { bubbles: true, cancelable: true, view: window, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 };
  for (const [Ctor, type] of [[PointerEvent, "pointerover"], [MouseEvent, "mouseover"], [MouseEvent, "mouseenter"], [PointerEvent, "pointermove"], [MouseEvent, "mousemove"]])
    el.dispatchEvent(new Ctor(type, opts));
  return "passei o mouse sobre [" + i + "]";
};
// esvazia um campo de texto (antes de digitar um valor novo)
const clearFn = (i) => {
  const el = (window.__mgbEls || [])[i];
  if (!el) return "elemento [" + i + "] não encontrado";
  if (el.type === "password") return "recusado: campo de senha";
  el.focus();
  if (el.isContentEditable) el.textContent = "";
  else {
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const set = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    set ? set.call(el, "") : (el.value = "");
  }
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return "limpei o campo [" + i + "]";
};
// clica no primeiro elemento clicável cujo texto visível corresponde — robusto quando o índice [N] mudou
const clickTextFn = (texto) => {
  const alvo = String(texto).toLowerCase().trim();
  if (!alvo) return "texto vazio";
  // inclui opções de listas customizadas (combobox, menus, abas) além de botões e links
  const SEL = 'a[href],button,input[type="submit"],input[type="button"],[role="button"],[role="link"],[role="option"],[role="menuitem"],[role="tab"],[role="checkbox"],[role="radio"],[role="switch"],summary,label,[onclick]';
  const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const rot = (el) => (el.innerText || el.value || el.getAttribute("aria-label") || el.title || "").toLowerCase().trim();
  const cand = [...document.querySelectorAll(SEL)].filter(vis);
  let el = cand.find((e) => rot(e) === alvo) || cand.find((e) => rot(e).includes(alvo));
  if (!el) { // fallback: sobe até o ancestral clicável do nó que tem exatamente esse texto
    const no = [...document.querySelectorAll("body *")].find((e) => vis(e) && (e.innerText || "").toLowerCase().trim() === alvo);
    el = no && no.closest(SEL);
  }
  if (!el) return `nenhum elemento clicável com o texto "${texto}"`;
  el.scrollIntoView({ block: "center" });
  const o = el.style.outline; el.style.outline = "3px solid #F0781E"; setTimeout(() => (el.style.outline = o), 700);
  const r = el.getBoundingClientRect();
  const opts = { bubbles: true, cancelable: true, view: window, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 };
  for (const [Ctor, type] of [[PointerEvent, "pointerdown"], [MouseEvent, "mousedown"], [PointerEvent, "pointerup"], [MouseEvent, "mouseup"]])
    el.dispatchEvent(new Ctor(type, opts));
  el.click();
  return `cliquei em "${(el.innerText || el.value || texto).trim().slice(0, 40)}"`;
};
// rola até o fim da página — dispara o carregamento preguiçoso (lazy-load) de feeds/listas
const scrollBottomFn = () => {
  window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
  return "rolei até o fim da página";
};
// lista os links visíveis (texto → URL) — útil p/ escolher um resultado ou navegar
const linksFn = () => {
  const seen = new Set(), out = [];
  for (const a of document.querySelectorAll("a[href]")) {
    const r = a.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    const href = a.href;
    if (!/^https?:/.test(href) || seen.has(href)) continue;
    seen.add(href);
    const txt = (a.innerText || a.getAttribute("aria-label") || "").trim().replace(/\s+/g, " ").slice(0, 60);
    if (txt) out.push(`- ${txt} → ${href.slice(0, 90)}`);
    if (out.length >= 40) break;
  }
  return out.length ? out.join("\n") : "(nenhum link visível)";
};
// checa se um texto já apareceu no corpo da página (para "esperar_por")
const hasTextFn = (texto) => (document.body?.innerText || "").toLowerCase().includes(String(texto).toLowerCase().trim());

async function waitLoad(tabId, ms = 10000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      if ((await chrome.tabs.get(tabId)).status === "complete") return true;
    } catch { return true; }
    await sleep(300);
  }
  return false; // não terminou de carregar no prazo
}

// ---- entrada real (chrome.debugger) ----
// Eventos sintéticos (dispatchEvent) chegam com isTrusted=false: muitos sites e editores
// (Google Docs, chats, React com validação) os ignoram. Pelo protocolo do DevTools o clique e
// a digitação chegam como se fossem do usuário. Fica anexado só enquanto há ações seguidas.
const anexados = new Map(); // tabId -> timer para soltar
const SOLTAR_APOS_MS = 20000;
async function cdp(tabId, metodo, params = {}) {
  if (anexados.has(tabId)) clearTimeout(anexados.get(tabId));
  else await chrome.debugger.attach({ tabId }, "1.3");
  anexados.set(tabId, setTimeout(() => {
    anexados.delete(tabId);
    chrome.debugger.detach({ tabId }).catch(() => {});
  }, SOLTAR_APOS_MS));
  return chrome.debugger.sendCommand({ tabId }, metodo, params);
}
chrome.debugger.onDetach.addListener(({ tabId }) => {
  clearTimeout(anexados.get(tabId));
  anexados.delete(tabId);
});

async function cliqueReal(tabId, x, y, contagem = 1) {
  await cdp(tabId, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  for (let k = 1; k <= contagem; k++) {
    await cdp(tabId, "Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: k });
    await cdp(tabId, "Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: k });
  }
}

// Arrasta do centro do elemento até (dx, dy) pixels de distância, em passos, com o botão apertado.
async function arrastoReal(tabId, x, y, dx, dy) {
  const passos = 10;
  await cdp(tabId, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await cdp(tabId, "Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
  for (let k = 1; k <= passos; k++) {
    await cdp(tabId, "Input.dispatchMouseEvent", { type: "mouseMoved", x: x + (dx * k) / passos, y: y + (dy * k) / passos, button: "left", buttons: 1 });
  }
  await cdp(tabId, "Input.dispatchMouseEvent", { type: "mouseReleased", x: x + dx, y: y + dy, button: "left", clickCount: 1 });
}

const TECLAS_REAIS = {
  Enter: [13, "\r"], Tab: [9], Escape: [27], Backspace: [8], Delete: [46], Space: [32, " "],
  ArrowUp: [38], ArrowDown: [40], ArrowLeft: [37], ArrowRight: [39], PageUp: [33], PageDown: [34], Home: [36], End: [35],
};
async function teclaReal(tabId, tecla) {
  const [codigo, texto] = TECLAS_REAIS[tecla] || [tecla.length === 1 ? tecla.toUpperCase().charCodeAt(0) : 0, tecla.length === 1 ? tecla : undefined];
  const base = { key: tecla === "Space" ? " " : tecla, code: tecla, windowsVirtualKeyCode: codigo, nativeVirtualKeyCode: codigo };
  await cdp(tabId, "Input.dispatchKeyEvent", { type: texto ? "keyDown" : "rawKeyDown", ...base, ...(texto ? { text: texto } : {}) });
  await cdp(tabId, "Input.dispatchKeyEvent", { type: "keyUp", ...base });
}

// Tecla com modificadores (ctrl=2, meta=4), ex.: ir ao fim do documento.
// Atalhos de edição (ctrl/cmd + letra) precisam do comando nativo para funcionar via CDP.
const COMANDOS_EDICAO = { a: "selectAll", c: "copy", x: "cut", v: "paste", z: "undo", y: "redo", b: "toggleBold", i: "toggleItalic", u: "toggleUnderline" };
async function teclaComModificador(tabId, tecla, codigo, modificadores) {
  const base = { key: tecla, code: tecla, windowsVirtualKeyCode: codigo, nativeVirtualKeyCode: codigo, modifiers: modificadores };
  if ((modificadores & 6) && COMANDOS_EDICAO[tecla]) base.commands = [COMANDOS_EDICAO[tecla]];
  await cdp(tabId, "Input.dispatchKeyEvent", { type: "rawKeyDown", ...base });
  await cdp(tabId, "Input.dispatchKeyEvent", { type: "keyUp", ...base });
}

// Sem cursor num editor canvas (Google Docs), clica no documento e vai para o fim do texto.
const editorCanvasFn = () => {
  const e = document.querySelector(".kix-appview-editor");
  if (!e) return null;
  const r = e.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + Math.min(r.height / 2, 220), mac: /Mac/.test(navigator.platform) };
};

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  // contexto da aba que o usuário está vendo, para o agente trabalhar nela
  if (msg.type === "GET_PAGE_CONTEXT") {
    getTab(msg.windowId)
      .then((tab) => sendResponse({ ok: true, page: { title: tab.title || "", url: tab.url || "" } }))
      .catch((e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  if (msg.type !== "AGENT_TOOL") return;
  (async () => {
    try {
      const { tool } = msg;
      let { args = {} } = msg;
      let out;
      if (tool === "esperar") {
        const s = Math.min(10, Math.max(1, +args.segundos || 1));
        await sleep(s * 1000);
        out = `esperei ${s}s`;
      } else if (tool === "nova_aba") {
        const nt = await chrome.tabs.create({ url: args.url, active: true, ...(msg.windowId ? { windowId: msg.windowId } : {}) });
        await sleep(500); await waitLoad(nt.id);
        out = "abri nova aba em " + args.url;
      } else if (tool === "listar_abas") {
        const tabs = await chrome.tabs.query(msg.windowId ? { windowId: msg.windowId } : { currentWindow: true });
        out = tabs.map((t) => `[${t.id}]${t.active ? "*" : ""} ${(t.title || "").slice(0, 50)} — ${(t.url || "").slice(0, 60)}`).join("\n");
      } else if (tool === "trocar_aba") {
        await chrome.tabs.update(+args.id, { active: true });
        await sleep(400);
        out = "fui para a aba [" + args.id + "]";
      } else if (tool === "olhar") {
        const tab = await getTab(msg.windowId);
        out = await capturarTela(tab, { marcas: args.marcas !== false, ocultar: Array.isArray(args.ocultar) ? args.ocultar : [] });
      } else if (tool === "agora") {
        out = "Current date and time: " + new Date().toLocaleString("en-US", { dateStyle: "full", timeStyle: "short" });
      } else if (tool === "fechar_aba") {
        const id = +args.id;
        if (!id) out = "informe o id da aba (use listar_abas primeiro)";
        else { await chrome.tabs.remove(id); out = "fechei a aba [" + id + "]"; }
      } else if (tool === "ler_varias") {
        // lê várias URLs em paralelo (comparar fontes): cada uma abre em aba própria (sem
        // roubar foco), lê o texto, e a aba fecha — nada disso depende da aba ativa.
        const urls = (Array.isArray(args.urls) ? args.urls : []).filter((u) => /^https?:\/\//.test(u)).slice(0, 4);
        if (!urls.length) {
          out = "informe args.urls como lista de 2 a 4 URLs (http/https)";
        } else {
          const resultados = await Promise.all(urls.map(async (url) => {
            let nt;
            try {
              nt = await chrome.tabs.create({ url, active: false });
              await waitLoad(nt.id, 10000);
              const texto = await exec(nt.id, () => (document.body?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 4000));
              return { url, texto };
            } catch (e) {
              return { url, erro: String(e.message || e).slice(0, 120) };
            } finally {
              if (nt?.id) chrome.tabs.remove(nt.id).catch(() => {});
            }
          }));
          out = resultados.map((r, i) =>
            `--- Fonte ${i + 1}: ${r.url} ---\n${r.erro ? `ERRO: ${r.erro}` : r.texto}`
          ).join("\n\n");
        }
      } else {
        const tab = await getTab(msg.windowId, ["navegar", "voltar", "avancar", "recarregar"].includes(tool));
        if (tool === "snapshot") {
          const cached = await getCachedSnapshot(tab.id, tab.url);
          // o cache só vale se a lista de elementos ainda está na página; depois de recarregar,
          // o clique por índice precisa de um snapshot novo
          const listaViva = cached ? await exec(tab.id, () => (window.__mgbEls || []).length > 0).catch(() => false) : false;
          if (cached && listaViva) {
            out = cached;
          } else {
            // estabiliza o DOM (readyState + 2 frames) antes de fotografar — como o browser-use
            await exec(tab.id, () => new Promise((res) => {
              const done = () => requestAnimationFrame(() => requestAnimationFrame(res));
              if (document.readyState === "complete") return done();
              let n = 0;
              const t = setInterval(() => {
                if (document.readyState === "complete" || ++n > 20) { clearInterval(t); done(); }
              }, 50);
            })).catch(() => {});
            out = await exec(tab.id, snapshotFn);
            const sessionId = await getSessionHash(tab.id);
            cacheSnapshot(tab.id, tab.url, sessionId, out);
          }
        }
        else if (tool === "enviar_arquivo") {
          const b64 = String(args.base64 ?? "");
          if (b64.length > 7000000) throw new Error("arquivo grande demais (limite de ~5 MB)");
          const nome = String(args.nome ?? "arquivo.txt").replace(/[\\/\0]/g, "_").slice(0, 120);
          const rot = String(args.rotulo ?? "");
          await guardaAds(tab, "enviar_arquivo", Number.isInteger(args.i) ? await rotuloDe(tab.id, args.i) : rot, nome);
          const r = await exec(tab.id, uploadFn, [Number.isInteger(args.i) ? args.i : null, rot, nome, b64, String(args.tipo ?? "")]);
          if (!r.ok) throw new Error(r.erro);
          out = `enviei o arquivo ${r.nome} (${r.tamanho} bytes) ao campo [${args.i}]`;
          await sleep(600);
        }
        else if (tool === "formulario") out = await exec(tab.id, formFn);
        else if (tool === "preencher") out = await exec(tab.id, preencherFn, [args.campos || []]);
        else if (tool === "selecionar") out = await exec(tab.id, selecionarFn, [args.i, String(args.opcao ?? "")]);
        else if (tool === "marcar") out = await exec(tab.id, marcarFn, [args.i, args.valor]);
        else if (tool === "curtir") { out = await exec(tab.id, clickFn, [args.i]); await sleep(600); }
        else if (tool === "clicar" || tool === "clicar_nome") {
          // pelo nome visível (papel + nome), se informado; senão pelo índice [N]
          let alvo = args.nome ? await exec(tab.id, alvoNomeFn, [String(args.papel || ""), String(args.nome)]).catch(() => null) : null;
          if (!alvo?.ok && args.i !== undefined && args.i !== null) alvo = await exec(tab.id, alvoFn, [args.i]).catch(() => null);
          if (!alvo?.ok && args.i != null && !args.nome) {
            // índice perdido: refaz o mapa da página na hora e devolve o novo ao agente
            const novoMapa = await exec(tab.id, snapshotFn).catch(() => "");
            const sessao = await getSessionHash(tab.id);
            cacheSnapshot(tab.id, tab.url, sessao, novoMapa);
            throw new Error((alvo?.erro || "o elemento mudou") + ". Refiz o mapa da página; use os novos índices:\n" + String(novoMapa).slice(0, 4000));
          }
          if (!alvo?.ok) throw new Error(alvo?.erro || "informe o índice [N] ou o nome visível do elemento");
          // depois de rolar até o alvo, a página pode redesenhar (lista virtual): resolve de novo
          await sleep(250);
          const deNovo = args.nome
            ? await exec(tab.id, alvoNomeFn, [String(args.papel || ""), String(args.nome)]).catch(() => null)
            : await exec(tab.id, alvoFn, [args.i]).catch(() => null);
          if (!deNovo?.ok) throw new Error("o alvo sumiu ao rolar até ele (a página redesenhou): " + (deNovo?.erro || "sem detalhe") + ". Faça snapshot de novo");
          alvo = deNovo;
          await guardaAds(tab, "clicar", alvo.nome || (args.i != null ? await rotuloDe(tab.id, args.i) : ""), args.texto);
          await mostrarSeta(tab.id, alvo.x, alvo.y, "clicando", msg.agente);
          const antes = (await chrome.tabs.get(tab.id)).url;
          const foto0 = await exec(tab.id, fotoFn).catch(() => null);
          let real = true;
          try { await cliqueReal(tab.id, alvo.x, alvo.y, args.duplo ? 2 : 1); }
          catch {
            real = false;
            if (args.i !== undefined && args.i !== null) await exec(tab.id, clickFn, [args.i]);
            else await exec(tab.id, () => { if (window.__mgbAlvo) window.__mgbAlvo.click(); return true; });
          }
          await waitLoad(tab.id, 6000);
          const fim = await esperarEstavel(tab.id, limiteDeEspera(tab.url));
          const depois = (await chrome.tabs.get(tab.id)).url;
          out = "cliquei em " + (args.i !== undefined && args.i !== null ? "[" + args.i + "]" : "\"" + (alvo.nome || args.nome) + "\"") + (args.duplo ? " (duplo clique)" : "") + (real ? "" : " (modo simulado)")
            + (alvo.desabilitado ? " — atenção: o elemento estava desabilitado" : "")
            + (alvo.coberto ? " — atenção: havia outro elemento por cima (" + alvo.coberto + "); confira o resultado" : "")
            + (alvo.ambiguo ? " — atenção: há mais de um elemento com o nome \"" + args.nome + "\"; confira qual foi clicado" : "")
            + (depois !== antes ? " — a página mudou para " + depois : "")
            + (fotoMudou(foto0, fim) ? "" : " — nada visível mudou na página; confira o alvo ou tente outro elemento");
        } else if (tool === "digitar") {
          const texto = String(args.texto ?? "");
          await guardaAds(tab, "digitar", await rotuloDe(tab.id, args.i), texto);
          const alvo = await exec(tab.id, alvoFn, [args.i]).catch(() => null);
          if (alvo?.ok) await mostrarSeta(tab.id, alvo.x, alvo.y, "digitando", msg.agente);
          const foco = await exec(tab.id, focoFn, [args.i, true]);
          if (!foco.ok) throw new Error(foco.erro);
          let real = true;
          try { await cdp(tab.id, "Input.insertText", { text: texto }); } catch { real = false; }
          let valor = await exec(tab.id, valorFn, [args.i]);
          if (!real || !String(valor ?? "").includes(texto.slice(0, 30))) {
            await exec(tab.id, typeFn, [args.i, texto]);
            valor = await exec(tab.id, valorFn, [args.i]);
            real = false;
          }
          const pegou = String(valor ?? "").includes(texto.slice(0, 30));
          if (!pegou) throw new Error("o campo [" + args.i + "] não aceitou o texto; valor atual: \"" + String(valor ?? "").slice(0, 80) + "\"");
          out = "digitei em [" + args.i + "]" + (real ? "" : " (modo simulado)") + "; valor agora: \"" + String(valor).slice(0, 80) + "\"";
        }
        else if (tool === "escrever") {
          const texto = String(args.texto ?? "");
          // com foco num editor (ex.: Google Docs depois de clicar no documento), a digitação
          // real funciona mesmo onde o texto não fica no DOM
          const temFoco = async () => (await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: focoEditavelFn })).some((f) => f.result);
          let focado = await temFoco();
          if (!focado) {
            const editor = await exec(tab.id, editorCanvasFn);
            if (editor) {
              try {
                await cliqueReal(tab.id, editor.x, editor.y);
                await sleep(500);
                // fim do documento: Cmd+↓ no Mac, Ctrl+End nos outros
                if (editor.mac) await teclaComModificador(tab.id, "ArrowDown", 40, 4);
                else await teclaComModificador(tab.id, "End", 35, 2);
                await sleep(300);
                focado = await temFoco();
              } catch { /* sem chrome.debugger */ }
            }
          }
          if (focado) {
            try {
              await cdp(tab.id, "Input.insertText", { text: texto });
              out = "escrevi o texto como digitação real no ponto do cursor; confira com ler ou olhar";
            } catch { /* sem chrome.debugger: cai no modo simulado abaixo */ }
          }
          if (out === undefined) {
            const frames = await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: escreverFn, args: [texto] });
            const feito = frames.map((f) => f.result).find((r) => r && r.ok);
            if (!feito) throw new Error("o editor não aceitou o texto (ou não achei a área de edição); clique dentro do documento e tente de novo. Não escrevi nada.");
            out = "escrevi o texto no documento (modo simulado)";
          }
        }
        else if (tool === "tecla") {
          const tecla = args.tecla || "Enter";
          if (Number.isInteger(args.i)) {
            const foco = await exec(tab.id, focoFn, [args.i, false]);
            if (!foco.ok) throw new Error(foco.erro);
          }
          const partes = tecla.split("+");
          const base = partes.pop();
          const mods = partes.reduce((m, p) => m | ({ alt: 1, ctrl: 2, control: 2, meta: 4, cmd: 4, shift: 8 }[p.toLowerCase()] || 0), 0);
          if (mods) {
            // com modificador: ex. "ctrl+b", "cmd+z" (cmd = meta)
            const cod = base.length === 1 ? base.toUpperCase().charCodeAt(0) : (TECLAS_REAIS[base]?.[0] || 0);
            try { await teclaComModificador(tab.id, base.length === 1 ? base.toLowerCase() : base, cod, mods); out = "pressionei " + tecla; }
            catch (e) { throw new Error("não consegui pressionar " + tecla + ": " + e.message); }
          } else
          try { await teclaReal(tab.id, tecla); out = "pressionei " + tecla; }
          catch { out = await exec(tab.id, keyFn, [args.i, tecla]) + " (modo simulado)"; }
          await sleep(800); await waitLoad(tab.id, 6000);
        } else if (tool === "navegar") {
          // Uma página com alterações não salvas abre o aviso "Sair do site?" e a navegação fica
          // parada esperando o usuário; sem limite de tempo o agente travava aqui para sempre.
          const foi = await Promise.race([
            chrome.tabs.update(tab.id, { url: args.url }).then(() => true, () => true),
            sleep(8000).then(() => false),
          ]);
          await sleep(500);
          const carregou = await waitLoad(tab.id, foi ? 10000 : 2000);
          if (!foi || !carregou) {
            throw new Error("a navegação para " + args.url + " não terminou: a página provavelmente pediu confirmação para sair (alterações não salvas). Salve ou confirme a saída no navegador antes de tentar de novo");
          }
          out = "naveguei para " + args.url;
        } else if (tool === "voltar") {
          const antes = tab.url;
          try { await chrome.tabs.goBack(tab.id); } catch { await exec(tab.id, () => history.back()).catch(() => {}); }
          await sleep(800); await waitLoad(tab.id, 6000);
          const depois = (await chrome.tabs.get(tab.id)).url;
          out = depois !== antes ? "voltei para " + depois : "não há página anterior nesta aba";
        } else if (tool === "rolar") {
          out = await exec(tab.id, scrollFn, [args.dir || "baixo", Number.isInteger(args.i) ? args.i : null]);
          await sleep(350); // deixa listas virtualizadas redesenharem após o scroll
          await invalidateSnapshot(tab.id, tab.url);
        }
        else if (tool === "rolar_ate") {
          out = await exec(tab.id, scrollToTextFn, [String(args.texto ?? "")]);
          await sleep(400);
          await invalidateSnapshot(tab.id, tab.url);
        }
        else if (tool === "rolar_fim") {
          out = await exec(tab.id, scrollBottomFn);
          await sleep(600);
          await invalidateSnapshot(tab.id, tab.url);
        }
        else if (tool === "ler") {
          // Google Docs desenha o texto num canvas: o DOM não tem o conteúdo. A exportação
          // em texto do documento, pedida daqui com a sessão do usuário, traz o que está escrito.
          const doc = /^https:\/\/docs\.google\.com\/document\/d\/([^/?#]+)/.exec(tab.url || "");
          const texto = doc && await fetch(`https://docs.google.com/document/d/${doc[1]}/export?format=txt`, { credentials: "include" })
            .then((r) => (r.ok ? r.text() : null)).catch(() => null);
          out = texto !== null && texto !== undefined && doc
            ? "Conteúdo do documento (Google Docs):\n" + texto.replace(/^\uFEFF/, "").slice(0, 12000)
            : await exec(tab.id, readFn, [args.offset | 0]);
        }
        else if (tool === "links") out = await exec(tab.id, linksFn);
        else if (tool === "hover") {
          const alvo = await exec(tab.id, alvoFn, [args.i]);
          if (!alvo?.ok) throw new Error(alvo?.erro || "elemento não encontrado para hover");
          let real = true;
          try { await cdp(tab.id, "Input.dispatchMouseEvent", { type: "mouseMoved", x: alvo.x, y: alvo.y }); }
          catch { real = false; }
          out = await exec(tab.id, hoverFn, [args.i]);
          out += real ? " (hover real)" : " (modo simulado)";
          await sleep(400);
        }
        else if (tool === "clicar_xy") {
          args = await deCoordenadaDoPrint(tab.id, args, "x", "y");
          const x = Math.round(+args.x), y = Math.round(+args.y);
          if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error("informe x e y (pixels da janela)");
          await mostrarSeta(tab.id, x, y, "clicando", msg.agente);
          await cliqueReal(tab.id, x, y, 1);
          await esperarEstavel(tab.id, limiteDeEspera(tab.url));
          out = "cliquei no ponto " + x + "," + y + " (coordenada; confira com olhar ou snapshot)";
        }
        else if (tool === "arrastar_xy") {
          // arrasto livre entre dois pontos da janela (canvas, desenho): sem índice
          args = await deCoordenadaDoPrint(tab.id, args, "x1", "y1", "x2", "y2");
          const x1 = Math.round(+args.x1), y1 = Math.round(+args.y1), x2 = Math.round(+args.x2), y2 = Math.round(+args.y2);
          if (![x1, y1, x2, y2].every(Number.isFinite)) throw new Error("informe x1, y1, x2, y2 (pixels da janela)");
          await mostrarSeta(tab.id, x1, y1, "arrastando", msg.agente);
          await arrastoReal(tab.id, x1, y1, x2 - x1, y2 - y1);
          await sleep(300);
          out = "arrastei de " + x1 + "," + y1 + " até " + x2 + "," + y2;
        }
        else if (tool === "arrastar") {
          const alvo = await exec(tab.id, alvoFn, [args.i]);
          if (!alvo?.ok) throw new Error(alvo?.erro || "elemento não encontrado para arrastar");
          const dx = Math.round(+args.dx || 0), dy = Math.round(+args.dy || 0);
          if (!dx && !dy) throw new Error("informe dx e/ou dy (pixels) para arrastar");
          await mostrarSeta(tab.id, alvo.x, alvo.y, "arrastando", msg.agente);
          await arrastoReal(tab.id, alvo.x, alvo.y, dx, dy);
          await sleep(300);
          await invalidateSnapshot(tab.id, tab.url);
          out = "arrastei [" + args.i + "] em " + dx + "," + dy + "px";
        }
        else if (tool === "limpar") out = await exec(tab.id, clearFn, [args.i]);
        else if (tool === "clicar_texto") {
          await guardaAds(tab, "clicar_texto", String(args.texto ?? ""), String(args.texto ?? ""));
          const foto0 = await exec(tab.id, fotoFn).catch(() => null);
          out = await exec(tab.id, clickTextFn, [String(args.texto ?? "")]);
          await waitLoad(tab.id, 6000);
          const fim = await esperarEstavel(tab.id, 4000);
          if (typeof out === "string" && !fotoMudou(foto0, fim)) out += " — nada visível mudou na página; confira o alvo ou tente outro texto";
        } else if (tool === "recarregar") {
          await chrome.tabs.reload(tab.id);
          await sleep(500); await waitLoad(tab.id);
          out = "recarreguei a página";
        } else if (tool === "avancar") {
          try { await chrome.tabs.goForward(tab.id); } catch { out = "não há página à frente"; }
          await sleep(500); await waitLoad(tab.id, 6000);
          out = out || "avancei para a próxima página";
        } else if (tool === "esperar_por") {
          const alvo = String(args.texto ?? "");
          const limite = Math.min(15, Math.max(1, +args.segundos || 8));
          const t0 = Date.now(); let achou = false;
          while (Date.now() - t0 < limite * 1000) {
            achou = await exec(tab.id, hasTextFn, [alvo]).catch(() => false);
            if (achou) break;
            await sleep(400);
          }
          out = achou ? `"${alvo}" apareceu na página` : `"${alvo}" não apareceu em ${limite}s (a página pode não ter carregado ou o texto está diferente)`;
        } else if (tool === "detectar_paginacao") {
          out = await exec(tab.id, detectarPaginacaoFn, []);
        } else if (tool === "aguarda_carregamento") {
          out = await exec(tab.id, aguardaCarregamentoFn, []);
        } else if (tool === "snapshot_segmentado") {
          out = await exec(tab.id, segmentaSnapshotFn, []);
        } else throw new Error("ferramenta desconhecida: " + tool);
        // ação que pode mudar a página invalida o mapa guardado: o próximo snapshot é novo
        if (!LEITURA_SEM_EFEITO.has(tool)) await invalidateSnapshot(tab.id, tab.url).catch(() => {});
      }
      sendResponse({ ok: true, out });
    } catch (e) {
      sendResponse({ ok: false, error: String(e) });
    }
  })();
  return true; // resposta assíncrona
});

// ---- SEMANA 2: FERRAMENTAS ADICIONAIS ----

// Detectar paginação: retorna {tipo, total, atual, proximo_elemento}
const detectarPaginacaoFn = () => {
  const visivel = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const texto = (el) => (el.innerText || el.textContent || el.getAttribute("aria-label") || "").trim();
  const PROXIMO = /^(pr[oó]xim[oa]|seguinte|next|avan[cç]ar|mais resultados|[»›→>]|next\s*[»›→>])$/i;
  const MAIS = /^(carregar mais|ver mais|mostrar mais|load more|show more)$/i;
  const links = [...document.querySelectorAll("a, button, [role='button'], [role='link']")].filter(visivel);
  const proximo = document.querySelector('a[rel="next"]')
    || links.find((el) => PROXIMO.test(texto(el)) || /next|pr[oó]xim/i.test(el.getAttribute("aria-label") || ""));
  const mais = links.find((el) => MAIS.test(texto(el)));
  const tipo = proximo ? "paginacao" : mais ? "carregar_mais" : "nenhuma";
  // "Página 1 de 50", "Page 1 of 50", "1 / 50"
  const txt = document.body?.innerText || "";
  const m = txt.match(/(?:p[aá]gina|page)\s+(\d+)\s+(?:de|of)\s+(\d+)/i) || txt.match(/\b(\d+)\s+(?:de|of)\s+(\d+)\s+p[aá]ginas?/i);
  const alvo = proximo || mais;
  return {
    tipo,
    pagina_atual: m ? Number(m[1]) : null,
    total_paginas: m ? Number(m[2]) : null,
    proximo: alvo ? { texto: texto(alvo).slice(0, 40), href: alvo.href || null } : null,
    dica: alvo ? "faça snapshot e clique no elemento com esse texto para avançar" : "não achei controle de próxima página",
  };
};

// Aguardar carregamento: spinner, aria-busy, skeleton
const aguardaCarregamentoFn = async () => {
  const spinners = () => document.querySelectorAll('[class*="load"], [class*="spin"], [aria-busy="true"], .skeleton');

  let tentativas = 0;
  while (spinners().length > 0 && tentativas < 20) {
    await new Promise(r => setTimeout(r, 500));
    tentativas++;
  }

  return tentativas < 20 ? "carregado" : "timeout (spinner pode estar travado)";
};

// Seta visível do que o agente está fazendo: uma seta laranja vai até o elemento, pulsa e
// mostra o nome da ação. Roda na página, dentro de um shadow DOM para não herdar estilos.
// Desligável em storage (setasAtivas). Se a página não aceitar script, a ação segue sem seta.
function setaFn(x, y, rotulo, agente) {
  // uma seta por agente, com cor própria, rastro de cada movimento e um enxame de fantasmas
  const cores = ["#E94A12", "#2563EB", "#16A34A", "#9333EA", "#DB2777", "#0891B2"];
  const chave = String(agente || "principal").replace(/[^a-zA-Z0-9]/g, "") || "principal";
  let codigo = 0;
  for (const ch of chave) codigo = (codigo * 31 + ch.charCodeAt(0)) >>> 0;
  const cor = cores[codigo % cores.length];
  const ID = "__mangaba_seta_" + chave;
  let host = document.getElementById(ID);
  if (!host) {
    host = document.createElement("div");
    host.id = ID;
    host.style.cssText = "position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none;";
    const sombra = host.attachShadow({ mode: "open" }); // open: a função lê host.shadowRoot nas chamadas seguintes
    sombra.innerHTML = `<style>
      .rastros{position:fixed;left:0;top:0;width:100vw;height:100vh;overflow:visible;pointer-events:none}
      .rastro{stroke-linecap:round;animation:apaga 1.8s ease-out forwards}
      @keyframes apaga{0%{opacity:.85}100%{opacity:0}}
      .seta,.fantasma{position:fixed;left:0;top:0;transition:transform .45s cubic-bezier(.2,.8,.2,1),opacity .3s;filter:drop-shadow(0 2px 3px rgba(0,0,0,.4))}
      .fantasma{opacity:0;transform-origin:center}
      .anel{position:fixed;width:34px;height:34px;margin:-17px 0 0 -17px;border-radius:50%;border:3px solid ${cor};opacity:0;pointer-events:none}
      .anel.on{animation:pulso .9s ease-out}
      @keyframes pulso{0%{transform:scale(.4);opacity:1}100%{transform:scale(1.7);opacity:0}}
      .rot{position:fixed;color:#fff;font:600 12px/1.2 system-ui,sans-serif;padding:4px 8px;border-radius:6px;white-space:nowrap;transition:opacity .3s;background:${cor}}
    </style>
    <svg class="rastros"></svg>
    <svg class="seta" width="22" height="26" viewBox="0 0 22 26"><path d="M2 2 L2 21 L7 16.5 L10.5 24 L13.5 22.6 L10 15.2 L17 15.2 Z" fill="${cor}" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg>
    <div class="anel"></div><div class="rot"></div>`;
    document.documentElement.appendChild(host);
  }
  const sombra = host.shadowRoot;
  const seta = sombra.querySelector(".seta"), anel = sombra.querySelector(".anel"), rot = sombra.querySelector(".rot");
  const rastros = sombra.querySelector(".rastros");
  const alvoX = Math.min(Math.max(0, x), window.innerWidth - 4);
  const alvoY = Math.min(Math.max(0, y), window.innerHeight - 4);
  window.__mangabaSetas = window.__mangabaSetas || {};
  const antes = window.__mangabaSetas[chave] || { x: Math.max(0, alvoX - 160), y: Math.max(0, alvoY - 120) };

  // rastro: linha do ponto anterior até o novo, que se apaga sozinha
  const linha = document.createElementNS("http://www.w3.org/2000/svg", "line");
  linha.setAttribute("x1", antes.x + 2); linha.setAttribute("y1", antes.y + 2);
  linha.setAttribute("x2", alvoX); linha.setAttribute("y2", alvoY);
  linha.setAttribute("stroke", cor); linha.setAttribute("stroke-width", "2.5");
  linha.setAttribute("class", "rastro");
  rastros.appendChild(linha);
  setTimeout(() => linha.remove(), 1900);

  // enxame: fantasmas da seta que chegam com atraso e em pontos próximos
  sombra.querySelectorAll(".fantasma").forEach((f) => f.remove());
  const desvios = [[-16, -10], [-24, 6], [-6, -22], [12, -18]];
  desvios.forEach(([dx, dy], i) => {
    const f = seta.cloneNode(true);
    f.setAttribute("class", "fantasma");
    f.style.transition = "none";
    f.style.transform = `translate(${antes.x}px, ${antes.y}px)`;
    sombra.appendChild(f);
    f.getBoundingClientRect();
    f.style.transition = `transform .55s cubic-bezier(.2,.8,.2,1) ${i * 70}ms, opacity .3s ${i * 70}ms`;
    f.style.transform = `translate(${alvoX - 2 + dx}px, ${alvoY - 2 + dy}px)`;
    f.style.opacity = String(0.55 - i * 0.1);
    setTimeout(() => { f.style.opacity = "0"; }, 1500 + i * 70);
    setTimeout(() => f.remove(), 2100 + i * 70);
  });

  seta.style.opacity = "1";
  seta.style.transition = "none";
  seta.style.transform = `translate(${antes.x}px, ${antes.y}px)`;
  seta.getBoundingClientRect();
  seta.style.transition = "transform .45s cubic-bezier(.2,.8,.2,1), opacity .3s";
  seta.style.transform = `translate(${alvoX - 2}px, ${alvoY - 2}px)`;
  window.__mangabaSetas[chave] = { x: alvoX - 2, y: alvoY - 2 };
  anel.style.left = alvoX + "px";
  anel.style.top = alvoY + "px";
  anel.classList.remove("on");
  anel.getBoundingClientRect();
  anel.classList.add("on");
  rot.textContent = (chave === "principal" ? "" : chave + " · ") + rotulo;
  rot.style.opacity = "1";
  rot.style.left = Math.min(alvoX + 20, window.innerWidth - 160) + "px";
  rot.style.top = Math.min(alvoY + 22, window.innerHeight - 30) + "px";
  window.__mangabaSetasTimers = window.__mangabaSetasTimers || {};
  clearTimeout(window.__mangabaSetasTimers[chave]);
  window.__mangabaSetasTimers[chave] = setTimeout(() => { seta.style.opacity = "0"; rot.style.opacity = "0"; }, 2600);
}

async function mostrarSeta(tabId, x, y, rotulo, agente) {
  try {
    const { setasAtivas } = await chrome.storage.local.get({ setasAtivas: true });
    if (setasAtivas === false) return;
    await chrome.scripting.executeScript({ target: { tabId }, func: setaFn, args: [x, y, rotulo, agente || "principal"] });
    await new Promise((r) => setTimeout(r, 450)); // a seta chega antes do clique
  } catch (_) { /* página sem script (chrome://, loja): a ação segue sem seta */ }
}

// Segmentação de snapshot: detectar seções (header, nav, main, sidebar, footer)
const segmentaSnapshotFn = () => {
  const identificaSecao = (el) => {
    const role = el.getAttribute("role");
    const id = el.id?.toLowerCase() || "";
    const cls = el.className?.toLowerCase() || "";

    if (role === "navigation" || id.includes("nav") || cls.includes("navbar") || cls.includes("nav-")) return "nav";
    if (role === "main" || id.includes("main") || id.includes("content") || cls.includes("main-") || cls.includes("content")) return "main";
    if (el.tagName === "ASIDE" || id.includes("sidebar") || cls.includes("sidebar") || cls.includes("aside")) return "sidebar";
    if (el.tagName === "HEADER" || id.includes("header") || cls.includes("header-")) return "header";
    if (el.tagName === "FOOTER" || id.includes("footer") || cls.includes("footer-")) return "footer";

    return null;
  };

  const secoes = {
    header: { elementos: [], texto: "" },
    nav: { elementos: [], texto: "" },
    main: { elementos: [], texto: "" },
    sidebar: { elementos: [], texto: "" },
    footer: { elementos: [], texto: "" },
    outro: { elementos: [], texto: "" }
  };

  // Usar mesma estratégia do snapshot para encontrar elementos
  const SEL = 'a[href],button,input,select,textarea,[role="button"],[role="link"],[role="textbox"],[contenteditable="true"]';
  const cands = [];
  const vis = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  document.querySelectorAll(SEL).forEach((el) => {
    if (vis(el)) cands.push(el);
  });

  // Distribuir elementos por seção
  cands.slice(0, 180).forEach((el, i) => {
    // Encontrar o maior container que identifica a seção
    let container = el;
    let secao = "outro";
    while (container && container !== document.body) {
      const s = identificaSecao(container);
      if (s) { secao = s; break; }
      container = container.parentElement;
    }

    const elem = {
      i,
      tag: el.tagName.toLowerCase(),
      texto: (el.innerText || el.value || el.placeholder || el.getAttribute("aria-label") || "").trim().slice(0, 50),
      secao
    };
    secoes[secao].elementos.push(elem);
  });

  // Coletar texto por seção
  const coleTxt = (sec) => (secoes[sec].texto = document.querySelector('[role="' + (sec === "nav" ? "navigation" : sec) + '"], ' +
    (sec === "header" ? "header" : sec === "footer" ? "footer" : "aside") + ', [class*="' + sec + '"]')
    ?.innerText?.slice(0, 300) || "");

  Object.keys(secoes).forEach(coleTxt);

  return {
    tipo: "segmentado",
    secoes,
    resumo: Object.fromEntries(Object.entries(secoes).map(([k, v]) => [k, v.elementos.length + " elementos"]))
  };
};
