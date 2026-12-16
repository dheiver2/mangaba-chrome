// Tema: Grafite (escuro, padrão) e Folha (claro). Carregado primeiro no <head> (sem script inline: MV3).
// Persistência: chrome.storage.local["mangaba-theme"] + espelho em localStorage (leitura síncrona, sem flash).
(function () {
  var KEY = "mangaba-theme";
  var root = document.documentElement;
  function valido(v) { return v === "dark" || v === "light" ? v : null; }
  function lerLocal() { try { return valido(localStorage.getItem(KEY)); } catch (e) { return null; } }
  function aplicar(t) {
    root.setAttribute("data-theme", t);
    var b = document.getElementById("btnTema");
    if (b) {
      var alvo = t === "dark" ? "light" : "dark";
      var txt = alvo === "light" ? "Switch to light theme" : "Switch to dark theme";
      b.title = txt; b.setAttribute("aria-label", txt);
      b.setAttribute("aria-pressed", t === "light" ? "true" : "false");
    }
  }
  function salvar(t) {
    try { localStorage.setItem(KEY, t); } catch (e) {}
    try {
      if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
        var o = {}; o[KEY] = t; chrome.storage.local.set(o);
      }
    } catch (e) {}
  }
  var atual = lerLocal() || "dark";
  aplicar(atual);
  try {
    if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
      chrome.storage.local.get(KEY, function (r) {
        var t = valido(r && r[KEY]);
        if (t && t !== atual) { atual = t; aplicar(t); try { localStorage.setItem(KEY, t); } catch (e) {} }
        else if (!t && lerLocal()) { salvar(atual); }
      });
      if (chrome.storage.onChanged) chrome.storage.onChanged.addListener(function (c, area) {
        if (area === "local" && c[KEY] && valido(c[KEY].newValue) && c[KEY].newValue !== atual) {
          atual = c[KEY].newValue; aplicar(atual); try { localStorage.setItem(KEY, atual); } catch (e) {}
        }
      });
    }
  } catch (e) {}
  document.addEventListener("DOMContentLoaded", function () {
    aplicar(atual);
    var b = document.getElementById("btnTema");
    if (b) b.addEventListener("click", function () {
      atual = atual === "dark" ? "light" : "dark"; aplicar(atual); salvar(atual);
    });
  });
})();
