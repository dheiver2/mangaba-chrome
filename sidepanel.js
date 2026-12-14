// ícones do botão de enviar/parar (SVG, mesmo traço dos ícones do topo)
const ICONE_ENVIAR = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7" stroke="currentColor" stroke-width="2.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICONE_PARAR = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg>';
const $ = (id) => document.getElementById(id);
const chat = $("chat");
const input = $("input");
const btnSend = $("btnSend");
btnSend.innerHTML = ICONE_ENVIAR;
const agentHistory = []; // modo agente {task, resposta}
let conversaAtual = "geral"; // id da conversa aberta no painel (ver db.js)
const novaConversaId = () => "c" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// windowId da janela ONDE ESTA side panel está aberta — enviado em toda mensagem pro
// service worker. Sem isso, chrome.tabs.query({currentWindow:true}) rodando no service
// worker resolve pra última janela com foco do SO, não necessariamente a desta side panel:
// com várias janelas do Chrome abertas, a extensão lia a aba ativa da janela ERRADA
// silenciosamente (sem erro — só "não reconhecia" a página que o usuário via).
let myWindowId = null;
chrome.windows.getCurrent().then((w) => { myWindowId = w.id; }).catch(() => {});

const DEFAULTS = {
  hermesUrl: "https://hermes.mangaba.ia.br", // agente: Hermes; o modelo que raciocina é o Mangaba Router
  dados: "",
  lerPagina: true, // manda o texto da aba aberta junto com o pedido
};
// cfg.key (chave do Router) só existe em memória: vem de chaveLoad() por usuário (acesso.js)
let cfg = { ...DEFAULTS, key: "" };

// grava as preferências no storage.sync sem a chave, que é local e por usuário
function salvarCfgSync() {
  if (!chrome.storage?.sync) return;
  const { key, ...semChave } = cfg;
  chrome.storage.sync.set(semChave);
}

if (chrome.storage?.sync) chrome.storage.sync.get(DEFAULTS, (saved) => {
  cfg = { ...saved, key: cfg.key };
  $("cfgDados").value = cfg.dados || "";
  chrome.storage.local.get({ setasAtivas: true }, (v) => { $("cfgSetas").checked = v.setasAtivas !== false; });
  $("ctxPagina").checked = cfg.lerPagina !== false;
});
$("ctxPagina").onchange = () => {
  cfg.lerPagina = $("ctxPagina").checked;
  salvarCfgSync();
};

const BOAS_VINDAS = "Hi! I'm Mangaba. Ask for a task (e.g. \"summarize this page\", \"comment on the first video\") and I'll control the browser for you.";

// Mostra a conversa aberta (ou as boas-vindas, se estiver vazia) e atualiza a lista.
async function carregarConversa() {
  chat.innerHTML = "";
  const msgs = await getChatHistory(conversaAtual);
  if (!msgs.length) addMsg("assistant").textContent = BOAS_VINDAS;
  for (const msg of msgs) {
    const div = addMsg(msg.role);
    if (msg.role === "assistant") setAssistant(div, msg.content);
    else div.textContent = msg.content;
  }
  renderConversas();
}

async function abrirConversa(id) {
  conversaAtual = id;
  $("conversas").classList.add("hidden");
  await carregarConversa();
}

async function renderConversas() {
  const ul = $("listaConversas");
  ul.innerHTML = "";
  let lista = await listarConversas();
  if (!lista.some((c) => c.id === conversaAtual)) lista = [{ id: conversaAtual, titulo: "New chat" }, ...lista];
  for (const c of lista) {
    const li = document.createElement("li");
    if (c.id === conversaAtual) li.classList.add("ativa");
    const titulo = document.createElement("span");
    titulo.className = "conv-titulo";
    titulo.textContent = c.titulo;
    const apagar = document.createElement("button");
    apagar.className = "conv-apagar";
    apagar.title = apagar.ariaLabel = "Delete conversation";
    apagar.textContent = "×";
    li.append(titulo, apagar);
    li.onclick = () => abrirConversa(c.id);
    apagar.onclick = async (e) => {
      e.stopPropagation();
      if (!confirm("Delete this conversation? This cannot be undone.")) return;
      await apagarConversa(c.id);
      if (c.id === conversaAtual) conversaAtual = novaConversaId();
      await carregarConversa();
    };
    ul.appendChild(li);
  }
}

$("btnConversas").onclick = () => {
  const painel = $("conversas");
  painel.classList.toggle("hidden");
  if (!painel.classList.contains("hidden")) renderConversas();
};
$("btnNovaConversa").onclick = async () => {
  conversaAtual = novaConversaId();
  $("conversas").classList.add("hidden");
  await carregarConversa();
};

// Carregar a conversa mais recente ao iniciar
(async () => {
  try {
    const lista = await listarConversas();
    conversaAtual = lista[0] ? lista[0].id : novaConversaId();
    await carregarConversa();
  } catch { /* histórico vazio no primeiro uso */ }
})();

$("btnSettings").onclick = () => $("settings").classList.toggle("hidden");
$("btnClearHistory").onclick = async () => {
  if (confirm("Are you sure you want to clear ALL history? This cannot be undone.")) {
    await clearHistory();
    conversaAtual = novaConversaId();
    await carregarConversa();
  }
};

// Teclado shortcuts
document.addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey) {
    if (e.key === "m" || e.key === "M") {
      e.preventDefault();
      input.focus();
    } else if (e.key === "Enter" && input.value.trim()) {
      e.preventDefault();
      btnSend.click();
    } else if (e.key === "l" || e.key === "L") {
      e.preventDefault();
      if (confirm("Clear history?")) {
        $("btnClearHistory").click();
      }
    }
  } else if (e.key === "Escape" && agentRun && agentRun.cancel) {
    e.preventDefault();
    agentRun.cancel();
  }
});
$("btnSave").onclick = () => {
  cfg = { ...cfg, dados: $("cfgDados").value.trim() };
  chrome.storage.local.set({ setasAtivas: $("cfgSetas").checked });
  salvarCfgSync();
  $("settings").classList.add("hidden");
  if (account) syncPush(account).catch(() => {});
};

// ---------- renderização Markdown (sem dependências, HTML sempre escapado) ----------
// escapa também aspas: senão uma URL com " quebra o atributo href e injeta handlers (XSS)
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const inline = (s) => s
  .replace(/`([^`\n]+)`/g, "<code>$1</code>")
  .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
  .replace(/(^|\s)\*([^*\n]+)\*(?=\s|[.,;:!?]|$)/g, "$1<i>$2</i>")
  .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');

function md(src) {
  const blocks = [];
  // blocos de código
  src = src.replace(/```(\w*)\n?([\s\S]*?)(```|$)/g, (_, lang, code) => {
    blocks.push(`<pre><code>${esc(code.replace(/\n$/, ""))}</code></pre>`);
    return `\x00${blocks.length - 1}\x00`;
  });
  // TABELAS (GitHub markdown): cabeçalho + linha separadora + corpo
  src = src.replace(/(^|\n)[ \t]*\|(.+)\|[ \t]*\n[ \t]*\|[ \t:|-]+\|[ \t]*\n((?:[ \t]*\|.*\|[ \t]*(?:\n|$))+)/g,
    (_, pre, header, body) => {
      const cels = (row) => row.trim().replace(/^\||\|$/g, "").split("|").map((c) => inline(esc(c.trim())));
      const th = cels(header).map((c) => `<th>${c}</th>`).join("");
      const trs = body.trim().split("\n").filter((r) => r.trim()).map((r) => `<tr>${cels(r).map((c) => `<td>${c}</td>`).join("")}</tr>`).join("");
      blocks.push(`<div class="tblwrap"><table><thead><tr>${th}</tr></thead><tbody>${trs}</tbody></table></div>`);
      return `${pre}\x00${blocks.length - 1}\x00\n`;
    });
  let h = inline(esc(src));
  let out = "", list = null;
  const closeList = () => { if (list) { out += `</${list}>`; list = null; } };
  for (const ln of h.split("\n")) {
    let m;
    if (/^\s*(?:[-*_]\s*){3,}$/.test(ln) && !/[^\s\-*_]/.test(ln)) { closeList(); out += "<hr>"; } // régua ---
    else if ((m = ln.match(/^(#{1,4})\s+(.*)/))) { closeList(); out += `<h4>${m[2]}</h4>`; }
    else if ((m = ln.match(/^\s*[-*•]\s+(.*)/))) { if (list !== "ul") { closeList(); out += "<ul>"; list = "ul"; } out += `<li>${m[1]}</li>`; }
    else if ((m = ln.match(/^\s*\d+[.)]\s+(.*)/))) { if (list !== "ol") { closeList(); out += "<ol>"; list = "ol"; } out += `<li>${m[1]}</li>`; }
    else if (!ln.trim()) closeList();
    else { closeList(); out += `<p>${ln}</p>`; }
  }
  closeList();
  return out.replace(/\x00(\d+)\x00/g, (_, i) => blocks[i]);
}

const TYPING = '<span class="dots"><span></span><span></span><span></span></span>';

function addMsg(cls, text) {
  const div = document.createElement("div");
  div.className = "msg " + cls;
  const finalText = text || "";

  if (cls === "assistant") {
    div.innerHTML = finalText === "…" || finalText === "" ? TYPING : md(finalText);
    const row = document.createElement("div");
    row.className = "arow";
    const av = document.createElement("img");
    av.className = "avatar"; av.src = "icons/mark.png"; av.alt = "";
    const btn = document.createElement("button");
    btn.className = "copybtn"; btn.title = btn.ariaLabel = "Copy"; btn.textContent = "⧉";
    btn.onclick = () => {
      navigator.clipboard.writeText(div.dataset.raw || div.textContent);
      btn.textContent = "✓"; setTimeout(() => (btn.textContent = "⧉"), 1200);
    };
    if (text && text !== "…") div.dataset.raw = text;
    row.append(av, div, btn);
    chat.appendChild(row);
  } else {
    div.textContent = text;
    chat.appendChild(div);
  }
  chat.scrollTop = chat.scrollHeight;

  // Salvar ao histórico (assincronamente, sem bloquear UI)
  if (text && text !== "…") {
    addChatMessage(cls, finalText, conversaAtual).catch(() => {});
  }

  return div;
}

function setAssistant(div, text) {
  div.dataset.raw = text;
  div.innerHTML = md(text);
  chat.scrollTop = chat.scrollHeight;
}


 // {t, data} — lista de /v1/models por 5 min
// reenvia se o service worker MV3 tiver morrido (o próprio reenvio o reacorda)
// chrome.runtime.sendMessage() não tem timeout nativo: se o service worker travar ou
// nunca chamar sendResponse (ex.: exceção não tratada num handler async), a Promise fica
// pendente PRA SEMPRE. Sem isto, um único tool() travado deixava "agentRun" sem nunca
// voltar a null — e como send() só executa uma tarefa nova se "agentRun" for null, toda
// mensagem seguinte do usuário era silenciosamente ignorada (sem status, sem erro, sem
// nada na tela: exatamente o "não tá respondendo" que parecia bug de UI mas era um
// tool() pendurado no fundo).
function sendMessageWithTimeout(msg, ms = 20000) {
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("timeout: service worker did not respond in " + (ms / 1000) + "s")), ms);
  });
  const racers = [chrome.runtime.sendMessage(msg), timeoutPromise];
  // se o usuário clicar ■ (parar) enquanto isto está pendurado, não faz sentido esperar
  // os 20s inteiros — aborta na hora, senão o botão "parar" pareceria não fazer nada.
  const sig = agentRun?.abort?.signal;
  let onAbort;
  if (sig) racers.push(new Promise((_, reject) => { onAbort = () => reject(Object.assign(new Error("parado"), { name: "AbortError" })); sig.addEventListener("abort", onAbort, { once: true }); }));
  // Promise.race não cancela quem perdeu: sem este cleanup, CADA chamada deixa um
  // setTimeout de 20s (e um listener no AbortSignal) pendurado até o fim do prazo mesmo
  // depois de já ter resolvido rápido pelo outro lado — um vazamento pequeno mas que se
  // acumula ao longo de uma tarefa com muitos passos.
  return Promise.race(racers).finally(() => {
    clearTimeout(timer);
    if (sig && onAbort) sig.removeEventListener("abort", onAbort);
  });
}

async function tool(t, args, agente) {
  for (let i = 0; i < 3; i++) {
    try {
      const r = await sendMessageWithTimeout({ type: "AGENT_TOOL", tool: t, args, windowId: myWindowId, agente: agente || "principal" });
      if (r !== undefined) return r;
    } catch (e) {
      // AbortSignal já abortado não dispara o listener de novo numa retentativa (o evento só
      // acontece uma vez) — sem este retorno imediato, a 1ª tentativa cancelava na hora, mas a
      // 2ª e 3ª voltavam a esperar os 20s inteiros do timeout, porque agentRun.abort.signal já
      // estava "aborted" e não reemite o evento. Cancelamento é definitivo: não faz sentido
      // insistir depois que o usuário pediu pra parar.
      if (e.name === "AbortError") return { ok: false, error: "stopped by user" };
      /* canal fechou ou expirou: worker dormiu/travado — tenta de novo */
    }
    await sleep(300);
  }
  return { ok: false, error: "service worker did not respond (reload the extension at chrome://extensions)" };
}

 // hash da imagem → descrição
 // tarefa → agente escolhido (evita chamada repetida ao orquestrador)
// ---- runtime do agente ----
let agentRun = null; // {cancel, waiting}
  // para atualizar status visual em retry

function setStop(on) {
  btnSend.innerHTML = on ? ICONE_PARAR : ICONE_ENVIAR;
  btnSend.title = btnSend.ariaLabel = on ? "Stop task" : "Send";
  btnSend.classList.toggle("stop", on);
}

// Modal de Login/2FA
let loginResolve = null;
let loginTimeout = null;
let modalVisible = false;

function hideLoginModal() {
  if (!modalVisible) return;
  clearTimeout(loginTimeout);
  modalVisible = false;

  const modal = document.getElementById("pauseLogin");
  if (modal) modal.style.display = "none";
  console.log("✅ Modal fechada");

  if (loginResolve) {
    const fn = loginResolve;
    loginResolve = null;
    fn(true);  // Resolve promise
  }
}

// AGRESSIVO: Múltiplas formas de capturar clique no botão OK
function setupLoginButton() {
  const btn = document.getElementById("btnLoginOK");
  if (!btn) {
    console.warn("⚠️ btnLoginOK não encontrado, tentando novamente em 500ms...");
    setTimeout(setupLoginButton, 500);
    return;
  }

  // 1. Listener direto (onclick)
  btn.onclick = hideLoginModal;

  // 2. addEventListener (para garantir)
  btn.addEventListener("click", hideLoginModal, false);

  // 3. Listener para Enter
  btn.addEventListener("keydown", (e) => {
    if (e.key === "Enter") hideLoginModal();
  });

  // Sem handler inline (onclick="..."): a CSP do Manifest V3 bloqueia e ainda anula btn.onclick
  console.log("✅ Login button listeners ativados (3 formas)");
}

// Ativar logo que DOM estiver pronto
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", setupLoginButton);
} else {
  setupLoginButton();  // Já carregou
}

// EXTRA: Tentar novamente periodicamente (fallback se tudo falhar)
setInterval(() => {
  const btn = document.getElementById("btnLoginOK");
  if (btn && !btn.onclick && !btn.__loginSetup) {
    console.log("🔧 Re-adicionando listeners (fallback periódico)");
    setupLoginButton();
    btn.__loginSetup = true;
  }
}, 1000);

// Saudação/agradecimento/despedida PURA (a mensagem inteira, sem mais nada junto) não pede
// nenhuma ação no navegador — mas antes de chegar aqui, o modo agente pagava o custo de MCP
// discovery + snapshot da página + ~2000 tokens de TOOLS_DOC/fluxo só pra concluir isso na
// primeira resposta. Em gateway CPU-only isso já rendeu reclamação real de "oi" levando
// 20s+. Resolvido sem nenhuma chamada ao LLM: regex cobre só a mensagem inteira (não um
// prefixo), então "oi, pesquise sobre X" continua indo pro agente normalmente.
const SOCIAL_SAUDACAO = /^(oi+|ol[áa]+|e a[íi]|opa|eae|hey|hi+|hello|good (morning|afternoon|evening)|bom dia|boa tarde|boa noite)[\s!.,?]*$/i;
const SOCIAL_AGRADECE = /^(thanks?|thank you|thx|obrigad[oa]s?|muito obrigad[oa]|valeu|vlw)[\s!.,?]*$/i;
const SOCIAL_TCHAU = /^(bye|goodbye|see you|tchau|flw|falou|at[ée] (mais|logo|amanh[ãa]))[\s!.,?]*$/i;
const SOCIAL_COMOVAI = /^((oi+|ol[áa]+|e a[íi]|opa|eae)[\s,!]*)?(how are you\??|how's it going\??|tudo bem\??|tudo bom\??|como (voc[êe] )?(est[áa]|vai)\??|beleza\??|blz\??)[\s!.,?]*$/i;
function respostaSocial(q) {
  if (SOCIAL_SAUDACAO.test(q)) return "Hi! How can I help?";
  if (SOCIAL_AGRADECE.test(q)) return "You're welcome! Just ask if you need anything.";
  if (SOCIAL_TCHAU.test(q)) return "See you! 👋";
  if (SOCIAL_COMOVAI.test(q)) return "All good here! How can I help?";
  return null;
}

// aviso de envio: uma vez por instalação do navegador
function avisoEnvioVisto() {
  try { return localStorage.getItem("avisoEnvioVisto") === "1"; } catch (_) { return true; }
}
function marcarAvisoVisto() {
  try { localStorage.setItem("avisoEnvioVisto", "1"); } catch (_) { /* sem armazenamento, o aviso volta */ }
}

async function send() {
  // sem sessão ou sem chave o chat nem aparece; isto cobre atalhos de teclado e corridas
  if (estadoAcesso(account, cfg.key) !== "pronto") { render(); return; }
  const question = input.value.trim();
  if (!question) return;

  // resposta a uma pergunta do agente em andamento
  if (agentRun?.waiting) {
    input.value = ""; input.style.height = "";
    addMsg("user", question);
    const resolve = agentRun.waiting;
    agentRun.waiting = null;
    input.placeholder = "Ask something...";
    resolve(question);
    return;
  }
  if (agentRun) return; // agente ocupado: use ■ para parar

  input.value = ""; input.style.height = "";
  addMsg("user", question);

  const social = respostaSocial(question);
  if (social) { addMsg("assistant", social); agentHistory.push({ task: question, resposta: social }); return; }

  // aviso único, antes da primeira tarefa: o conteúdo da aba vai ao servidor do agente
  if (!avisoEnvioVisto()) {
    addMsg("assistant", "Before your first task: when you request a task, the text and structure of the current tab are sent to the agent server to be processed. You can delete your account and data in Settings. Send the task again to continue.");
    marcarAvisoVisto();
    input.value = question;
    return;
  }

  await runHermes(question);
}

// Token para clientes MCP externos (Claude Code, Codex). O texto aparece uma vez.
$("btnGerarToken").onclick = async () => {
  const inst = await hermesInstalacao();
  const resposta = await fetch(hermesBase() + "/instalacao/mcp-token", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + inst.chave },
    body: JSON.stringify({ escopo: $("mcpEscopo").value }),
  });
  const dados = await resposta.json().catch(() => ({}));
  if (!resposta.ok) { $("mcpSaida").textContent = "could not generate the token: " + (dados.erro || resposta.status); return; }
  const url = hermesBase() + "/mcp";
  $("mcpSaida").textContent =
    "Claude Code:\n" +
    `claude mcp add --transport http mangaba ${url} --header "Authorization: Bearer ${dados.token}"\n\n` +
    "Codex (store the token in an environment variable):\n" +
    `export MANGABA_MCP_TOKEN="${dados.token}"\n` +
    `codex mcp add mangaba --url ${url} --bearer-token-env-var MANGABA_MCP_TOKEN\n\n` +
    `Escopo: ${dados.escopo}. Gerar outro token invalida este.`;
};
$("btnRevogarToken").onclick = async () => {
  const inst = await hermesInstalacao();
  await fetch(hermesBase() + "/instalacao/mcp-token/revogar", {
    method: "POST",
    headers: { Authorization: "Bearer " + inst.chave },
  });
  $("mcpSaida").textContent = "token revoked: external clients lose access.";
};

btnSend.onclick = () => {
  if (agentRun && !agentRun.waiting) { agentRun.cancel = true; agentRun.abort?.abort(); return; }
  send();
};
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
});
// textarea cresce com o conteúdo (até o teto do CSS)
function autoGrow() { input.style.height = "auto"; input.style.height = Math.min(120, input.scrollHeight) + "px"; }
input.addEventListener("input", autoGrow);

// ---- Acesso: conta obrigatória + chave do Mangaba Router (acesso.js) ----
// Sem sessão → tela de entrada; sessão sem chave → tela da chave; as duas → chat.
let account = null;
let modoCriar = false;

function render() {
  const estado = estadoAcesso(account, cfg.key);
  // o canal só existe com acesso completo: sem conta e chave, a ponte não deve agir na aba
  if (estado === "pronto") abrirCanalHermes(); else fecharCanalHermes();
  $("telaEntrada").classList.toggle("hidden", estado !== "entrada");
  $("telaChave").classList.toggle("hidden", estado !== "chave");
  for (const id of ["chat", "rodapeChat", "btnSettings"]) $(id).classList.toggle("hidden", estado !== "pronto");
  if (estado !== "pronto") $("settings").classList.add("hidden");
  const nome = account ? account.user.name || account.user.email : "";
  $("contaStatus").textContent = account ? "Signed in as " + nome + ". History and memory synced with your account." : "";
  if (estado === "entrada") $(modoCriar ? "entNome" : "entEmail").focus();
  else if (estado === "chave") $("chaveInput").focus();
  return estado;
}

function setModoEntrada(criar) {
  modoCriar = criar;
  $("abaEntrar").classList.toggle("ativa", !criar);
  $("abaCriar").classList.toggle("ativa", criar);
  $("rotuloNome").classList.toggle("hidden", !criar);
  $("entSenha").autocomplete = criar ? "new-password" : "current-password";
  $("btnEntrada").textContent = criar ? "Create account" : "Continue";
  $("entErro").textContent = "";
  $(criar ? "entNome" : "entEmail").focus();
}
$("abaEntrar").onclick = () => setModoEntrada(false);
$("abaCriar").onclick = () => setModoEntrada(true);

// Depois do login: carrega a chave do usuário (ou migra a da 2.16.0) e sincroniza.
async function entrouNaConta() {
  const id = account.user.id;
  cfg.key = (await chaveLoad(id)) || (await chaveMigrar(id));
  render();
  try {
    await syncPull(account, { includeSettings: true });
    await syncPush(account);
    $("cfgDados").value = cfg.dados || "";
  chrome.storage.local.get({ setasAtivas: true }, (v) => { $("cfgSetas").checked = v.setasAtivas !== false; });
    $("ctxPagina").checked = cfg.lerPagina !== false;
  } catch { /* sincronização falhou: o uso local continua */ }
}

// Link de redefinição por e-mail (Resend). A mensagem é a mesma exista ou não a conta.
$("btnEsqueci").onclick = async () => {
  const email = $("entEmail").value.trim();
  const erro = $("entErro");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { erro.textContent = "Enter your account email to receive the link."; return; }
  erro.textContent = "Sending…";
  try {
    const r = await accountEsqueci(ACCOUNT_DEFAULT_URL, email);
    erro.textContent = r.mensagem || "If the email is registered, we sent a link to create a new password.";
  } catch (err) {
    erro.textContent = err.message.charAt(0).toUpperCase() + err.message.slice(1) + ".";
  }
};

$("formEntrada").onsubmit = async (e) => {
  e.preventDefault();
  const nome = $("entNome").value.trim();
  const email = $("entEmail").value.trim();
  const senha = $("entSenha").value;
  const erro = $("entErro");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { erro.textContent = "Enter a valid email."; return; }
  if (senha.length < 8) { erro.textContent = "The password must be at least 8 characters."; return; }
  const btn = $("btnEntrada");
  btn.disabled = true;
  btn.textContent = modoCriar ? "Creating account…" : "Signing in…";
  erro.textContent = "";
  try {
    account = modoCriar
      ? await accountSignUp(ACCOUNT_DEFAULT_URL, nome, email, senha)
      : await accountSignIn(ACCOUNT_DEFAULT_URL, email, senha);
    $("entSenha").value = "";
    await entrouNaConta();
  } catch (err) {
    erro.textContent = err.message.charAt(0).toUpperCase() + err.message.slice(1) + ".";
  } finally {
    btn.disabled = false;
    btn.textContent = modoCriar ? "Create account" : "Continue";
  }
};

$("formChave").onsubmit = async (e) => {
  e.preventDefault();
  if (!account) return render();
  const chave = $("chaveInput").value.trim();
  const btn = $("btnValidarChave");
  btn.disabled = true;
  btn.textContent = "Validating…";
  $("chaveErro").textContent = "";
  try {
    const v = await validarChaveRouter(chave);
    if (!v.ok) { $("chaveErro").textContent = v.erro; return; }
    await chaveSave(account.user.id, chave);
    cfg.key = chave;
    $("chaveInput").value = "";
    render();
  } finally {
    btn.disabled = false;
    btn.textContent = "Validate and continue";
  }
};

// Chamado pelo hermes.js quando o Router recusa a chave no meio de uma tarefa.
function chaveRouterRecusada(msg) {
  cfg.key = ""; // a guardada fica até uma nova ser validada
  render();
  $("chaveErro").textContent = "Mangaba Router rejected your key" + (msg ? " (" + msg + ")" : "") + ". Paste a valid key.";
}

$("btnTrocarChave").onclick = () => {
  cfg.key = "";
  render();
};

async function sair() {
  if (agentRun) { agentRun.cancel = true; agentRun.abort?.abort(); }
  await accountSignOut();
  account = null;
  cfg.key = "";
  setModoEntrada(false);
  render();
}
$("btnSair").onclick = sair;
$("btnSairChave").onclick = sair;

$("btnExcluirConta").onclick = async () => {
  if (!account) return render();
  const senha = $("contaSenha").value;
  if (!senha) { $("contaStatus").textContent = "Enter your password to confirm deletion."; return; }
  if (!confirm("Delete the account and all synced data? This cannot be undone.")) return;
  try {
    $("contaStatus").textContent = "Deleting account…";
    const id = account.user.id;
    await accountDelete(account, senha);
    await hermesApagar();
    await chaveRemove(id);
    $("contaSenha").value = "";
    account = null;
    cfg.key = "";
    render();
    $("entErro").textContent = "Account deleted. History in this browser stays here until you clear it.";
  } catch (e) {
    $("contaStatus").textContent = "Error: " + e.message;
  }
};

// Histórico e memória sobem a cada minuto enquanto a conta estiver conectada.
setInterval(() => { if (account) syncPush(account, { recordsOnly: true }).catch(() => {}); }, 60000);

// Boot: confere a sessão salva antes de liberar qualquer tela.
(async () => {
  account = await accountLoad();
  if (account) {
    if ((await confirmarSessao(account)) === "expirada") {
      await accountSignOut();
      account = null;
      $("entErro").textContent = "Your session expired. Sign in again.";
    } else {
      cfg.key = (await chaveLoad(account.user.id)) || (await chaveMigrar(account.user.id));
      syncPull(account).catch(() => {});
    }
  }
  render();
})();
