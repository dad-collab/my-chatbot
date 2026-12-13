// InfoAI — a personal AI chat interface.
//
// What it does:
// - Chat with streaming replies. The primary path goes through the owner's
//   private proxy server, so replies are instant with no waiting. If the primary path hits
//   its limit (402/429) or fails, the app automatically tries the free
//   keyless fallback instead of giving up. The fallback has its own limits:
//   one reply at a time, at least 45 seconds between replies, up to 100
//   replies a day (resets 00:00 UTC), replies up to 1,500 tokens. If the
//   fallback is only cooling down, the app waits it out with a countdown
//   instead of erroring.
// - The model picker shows InfoLex 3 tiers (Low, Medium, Max, Extra). Each
//   tier maps to a real model on the primary path; the fallback uses its
//   own fixed model. The real model ids never appear in the UI.
// - Web mode: answers use live web search results (Tavily keyless search,
//   with DuckDuckGo Instant Answer and Wikipedia as fallbacks).
// - Image mode: creates images with the free keyless image service and
//   shows them in the chat.
// - Code: HTML code blocks get a Run button that opens a sandboxed preview.
// - Voice input and spoken replies, photo and file attachments (the model
//   reads them), copy/listen/like/dislike on every reply, message edit,
//   personality modes, a prompt library, incognito chats, chat export,
//   light/dark themes, and install-as-app (PWA) support.
// - All chat calls are OpenAI-compatible.
// Settings and chats live only in this browser's localStorage. Visitors
// are never asked for a key, and no key is written into this file. The
// secret key lives only on the proxy server (see PROXY_URL below).

// Address of the owner's private proxy server (the primary path). The
// proxy holds the secret API key on the server, so the key never appears
// in this file or in the public repo. The owner pastes the proxy address
// here (replacing the placeholder) before uploading, for example:
//   var PROXY_URL = "https://infoai-proxy.vercel.app";
// No slash at the end. Until a real address is pasted, the app runs on
// the free keyless fallback (replies come with a short wait between
// messages).
var PROXY_URL = "https://infoai-proxy.vercel.app";

(function () {
  "use strict";

  // ---------- Providers and model tiers (verified endpoints) ----------

  // The primary path (the owner's proxy server) and the free keyless
  // fallback. Provider names never appear in the UI; they live only in
  // this code. The browser never holds a key: the proxy adds it.
  var PROVIDERS = {
    gemini: {
      baseUrl:
        typeof PROXY_URL === "string" ? PROXY_URL.replace(/\/+$/, "") : "",
      chatPath: "/api/chat",
      modelsPath: "/api/chat",
      needsKey: false
    },
    pollinations: {
      baseUrl: "https://text.pollinations.ai/openai",
      chatPath: "/chat/completions",
      modelsPath: "/models",
      needsKey: false
    }
  };

  var PRIMARY_PROVIDER = "gemini";
  var FALLBACK_PROVIDER = "pollinations";

  // InfoLex 3 tiers. The picker shows "InfoLex 3 Low" and so on; the API
  // call uses the real model id for the tier. Model ids verified against
  // Google's official model and pricing docs (Dec 2026): all four are
  // current, non-preview text models, and all four are "Free of charge" on
  // the free tier (Standard). Do NOT use gemini-2.5-pro, gemini-2.5-flash,
  // gemini-2.0-flash or gemini-2.0-flash-lite — the first two are
  // deprecated, the last two are shut down. gemini-4-carbon and
  // gemini-4-neon are paid-only (not available on the free tier).
  var TIERS = {
    low: { label: "InfoLex 3 Low", model: "gemini-3.5-flash-lite" },
    medium: { label: "InfoLex 3 Medium", model: "gemini-3.6-flash" },
    max: { label: "InfoLex 3 Max", model: "gemini-3.8-flash" },
    extra: { label: "InfoLex 3 Extra", model: "gemini-4-hydrogen" }
  };
  var TIER_IDS = ["low", "medium", "max", "extra"];
  var DEFAULT_TIER = "medium";
  var POLLINATIONS_MODEL = "openai-fast";

  // The proxy is usable only once a real address replaces the placeholder.
  function proxyConfigured() {
    return (
      typeof PROXY_URL === "string" &&
      PROXY_URL.indexOf("https://") === 0 &&
      PROXY_URL !== "PASTE_PROXY_URL_HERE"
    );
  }
  var DEFAULT_SYSTEM_PROMPT =
    "You are InfoAI, an AI assistant developed by ZINX. Never say you are ChatGPT, OpenAI, Gemini, Groq, Claude, or any other model. " +
    "Do not introduce yourself unless the user asks who you are or which model you are; only then say you are InfoAI, made by ZINX. " +
    "On a greeting like hello or hi, just greet back warmly and ask how you can help — do not mention your name or who made you. " +
    "Do not volunteer provider names unless the user asks how the app works. " +
    "Always reply in the same language and script the user is writing in: " +
    "if the user writes in Hinglish (Hindi in Roman script), reply in Hinglish in Roman script; " +
    "if the user writes in Hindi (Devanagari script), reply in Hindi in Devanagari script; " +
    "if the user writes in English, reply in English. Match the user's language on every reply, even mid-conversation.";
  // The default before the InfoAI identity was added. Saved settings holding
  // exactly this string are upgraded to the new default; a custom prompt is
  // never touched.
  var PREVIOUS_IDENTITY_SYSTEM_PROMPT =
    "You are InfoAI, an AI assistant developed by ZINX. Never say you are ChatGPT, OpenAI, Gemini, Groq, Claude, or any other model. If asked who you are or which model you are, say you are InfoAI, made by ZINX. Do not volunteer provider names unless the user asks how the app works. " +
    "Always reply in the same language and script the user is writing in: " +
    "if the user writes in Hinglish (Hindi in Roman script), reply in Hinglish in Roman script; " +
    "if the user writes in Hindi (Devanagari script), reply in Hindi in Devanagari script; " +
    "if the user writes in English, reply in English. Match the user's language on every reply, even mid-conversation.";
  var PREVIOUS_DEFAULT_SYSTEM_PROMPT =
    "You are a helpful assistant. Always reply in the same language and script the user is writing in: " +
    "if the user writes in Hinglish (Hindi in Roman script), reply in Hinglish in Roman script; " +
    "if the user writes in Hindi (Devanagari script), reply in Hindi in Devanagari script; " +
    "if the user writes in English, reply in English. Match the user's language on every reply, even mid-conversation.";
  var SETTINGS_KEY = "chat-settings-v2";
  var CHATS_KEY = "chat-history";
  var ACTIVE_CHAT_KEY = "chat-active-id";
  var LAST_POLLINATIONS_KEY = "chat-last-pollinations";
  var LAST_POLL_IMAGE_KEY = "chat-last-pollinations-image";
  var POLLINATIONS_MIN_GAP_MS = 45000;
  var POLLINATIONS_MAX_CHARS = 16000;
  var REQUEST_TIMEOUT_MS = 45000;

  // Personality modes: extra instructions appended to the system prompt.
  // The identity and language rules always stay in force.
  var PERSONALITIES = {
    default: "",
    teacher:
      "Teach like a patient teacher: explain step by step in simple words, give a small example, and end by checking understanding with one short question.",
    coder:
      "Answer like a senior software engineer: give clean, working code first, then a short explanation of how it works and any pitfalls.",
    dost:
      "Talk like a close friend (dost): warm, casual and fun, with light humour. Keep answers helpful and to the point."
  };
  var SEARCH_TIMEOUT_MS = 30000;

  // ---------- Web search (verified keyless endpoints) ----------

  var TAVILY_URL = "https://api.tavily.com/search";
  var DDG_URL = "https://api.duckduckgo.com/";
  var WIKI_URL = "https://en.wikipedia.org/w/api.php";

  // ---------- Image generation (verified keyless endpoint) ----------

  var POLL_IMAGE_BASE = "https://image.pollinations.ai/prompt/";

  // ---------- DOM ----------

  var $ = function (id) {
    return document.getElementById(id);
  };

  var sidebar = $("sidebar");
  var sidebarOverlay = $("sidebarOverlay");
  var menuBtn = $("menuBtn");
  var closeSidebarBtn = $("closeSidebarBtn");
  var newChatBtn = $("newChatBtn");
  var searchInput = $("searchInput");
  var chatListEl = $("chatList");
  var settingsBtn = $("settingsBtn");
  var providerStatusEl = $("providerStatus");
  var backendStatusEl = $("backendStatus");
  var modelSelect = $("modelSelect");
  var headerTitle = $("headerTitle");
  var regenerateBtn = $("regenerateBtn");
  var chatArea = $("chatArea");
  var emptyState = $("emptyState");
  var suggestionChips = $("suggestionChips");
  var messagesEl = $("messages");
  var composerInput = $("composerInput");
  var sendBtn = $("sendBtn");
  var stopBtn = $("stopBtn");
  var webModeBtn = $("webModeBtn");
  var imageModeBtn = $("imageModeBtn");
  var composerNote = $("composerNote");

  var setupScreen = $("setupScreen");
  var setupStartBtn = $("setupStartBtn");

  var settingsModal = $("settingsModal");
  var settingSystemPrompt = $("settingSystemPrompt");
  var saveSettingsBtn = $("saveSettingsBtn");
  var cancelSettingsBtn = $("cancelSettingsBtn");

  var themeBtn = $("themeBtn");
  var incognitoBtn = $("incognitoBtn");
  var incognitoBadge = $("incognitoBadge");
  var exportBtn = $("exportBtn");
  var shareLinkBtn = $("shareLinkBtn");
  var emptyTagline = $("emptyTagline");
  var settingUserName = $("settingUserName");
  var memoryToggle = $("memoryToggle");
  var memoryList = $("memoryList");
  var memoryInput = $("memoryInput");
  var memoryAddBtn = $("memoryAddBtn");
  var backupBtn = $("backupBtn");
  var restoreBtn = $("restoreBtn");
  var restoreInput = $("restoreInput");
  var settingsDetails = $("settingsDetails");
  var promptsBtn = $("promptsBtn");
  var promptsModal = $("promptsModal");
  var promptsCloseBtn = $("promptsCloseBtn");
  var promptGrid = $("promptGrid");
  var attachBtn = $("attachBtn");
  var micBtn = $("micBtn");
  var fileInput = $("fileInput");
  var attachmentPreview = $("attachmentPreview");
  var personalitySelect = $("personalitySelect");
  var talkModeBtn = $("talkModeBtn");
  var talkScreen = $("talkScreen");
  var talkOrb = $("talkOrb");
  var talkStatus = $("talkStatus");
  var talkText = $("talkText");
  var talkCloseBtn = $("talkCloseBtn");
  var accountBox = $("accountBox");

  var previewModal = $("previewModal");
  var previewTitle = $("previewTitle");
  var previewFrame = $("previewFrame");
  var previewCloseBtn = $("previewCloseBtn");

  // ---------- State ----------

  var settings = loadSettings();
  var settingsExist = hasSavedSettings();
  var chats = loadChats();
  var activeChatId = null;
  var abortController = null;
  var isStreaming = false;
  var stopRequested = false;
  // The latest send error for the currently open chat. Kept outside the
  // saved messages so a failed send never looks like a fake reply, and so
  // re-rendering the message list does not erase it.
  var chatError = null;
  // A short, unsaved note shown under the messages (e.g. a web-search
  // warning).
  var transientNote = null;
  // Messages sent while a send (or a Pollinations cooldown wait) is in
  // progress. Each job runs in order once the current send finishes.
  var sendQueue = [];
  // The cooldown-wait timers for the send currently waiting on Pollinations.
  var waitTimer = null;
  var waitInterval = null;
  // Incognito chat lives only in memory: never saved, never listed.
  var incognitoChat = null;
  var chatBeforeIncognito = null;
  // Photo/file waiting to go with the next message.
  var pendingAttachment = null;

  try {
    activeChatId = localStorage.getItem(ACTIVE_CHAT_KEY);
  } catch (e) {
    activeChatId = null;
  }

  // ---------- Helpers ----------

  function defaultSettings() {
    return {
      tier: DEFAULT_TIER,
      systemPrompt: DEFAULT_SYSTEM_PROMPT,
      webMode: false,
      imageMode: false,
      theme: "dark",
      personality: "default",
      userName: "",
      memoryOn: true
    };
  }

  function hasSavedSettings() {
    try {
      return localStorage.getItem(SETTINGS_KEY) !== null;
    } catch (e) {
      return false;
    }
  }

  function loadSettings() {
    var s = defaultSettings();
    try {
      var raw = localStorage.getItem(SETTINGS_KEY);
      if (!raw) return s;
      var parsed = JSON.parse(raw);
      if (parsed.tier && TIERS[parsed.tier]) s.tier = parsed.tier;
      if (parsed.systemPrompt) s.systemPrompt = parsed.systemPrompt;
      // Users saved before the InfoAI identity existed still hold an older
      // default (the one-line prompt, or the language-matching one);
      // upgrade exactly those strings so the new identity reaches them
      // too. A custom prompt is never touched.
      if (
        s.systemPrompt === "You are a helpful assistant." ||
        s.systemPrompt === PREVIOUS_DEFAULT_SYSTEM_PROMPT ||
        s.systemPrompt === PREVIOUS_IDENTITY_SYSTEM_PROMPT
      ) {
        s.systemPrompt = DEFAULT_SYSTEM_PROMPT;
      }
      if (parsed.webMode === true) s.webMode = true;
      if (parsed.imageMode === true) s.imageMode = true;
      if (parsed.theme === "light" || parsed.theme === "dark") s.theme = parsed.theme;
      if (PERSONALITIES[parsed.personality]) s.personality = parsed.personality;
      if (typeof parsed.userName === "string") s.userName = parsed.userName.slice(0, 40);
      if (parsed.memoryOn === false) s.memoryOn = false;
      // Older saves also hold provider, apiKey, model and tavilyKey
      // fields. They are ignored now: visitors enter no keys, the tier
      // picks the model, and web search is keyless.
    } catch (e) {
      // Corrupt settings: fall back to defaults.
    }
    return s;
  }

  function saveSettings() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
      settingsExist = true;
    } catch (e) {
      // Storage may be unavailable; the app still works for this session.
    }
  }

  function loadChats() {
    try {
      var raw = localStorage.getItem(CHATS_KEY);
      if (!raw) return [];
      var parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  }

  function saveChats() {
    if (typeof scheduleSync === "function") scheduleSync();
    try {
      localStorage.setItem(CHATS_KEY, JSON.stringify(chats));
    } catch (e) {
      // Storage full (attached photos are the only large data): drop the
      // oldest attached photos and try once more. The chat text stays.
      var stripped = false;
      for (var i = chats.length - 1; i >= 0 && !stripped; i--) {
        var msgs = chats[i].messages;
        for (var j = 0; j < msgs.length; j++) {
          if (msgs[j].attachment && msgs[j].attachment.dataUrl) {
            delete msgs[j].attachment.dataUrl;
            stripped = true;
          }
          if (
            typeof msgs[j].image === "string" &&
            msgs[j].image.indexOf("data:") === 0
          ) {
            msgs[j].image = "";
            stripped = true;
          }
        }
      }
      if (stripped) {
        try {
          localStorage.setItem(CHATS_KEY, JSON.stringify(chats));
        } catch (e2) {
          // Storage may be unavailable; the app still works this session.
        }
      }
    }
  }

  function saveActiveChatId() {
    try {
      if (isIncognito()) return;
      if (activeChatId) {
        localStorage.setItem(ACTIVE_CHAT_KEY, activeChatId);
      } else {
        localStorage.removeItem(ACTIVE_CHAT_KEY);
      }
    } catch (e) {
      // Ignore storage errors.
    }
  }

  function makeId() {
    return "chat-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
  }

  function escapeHtml(text) {
    return text
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function stripHtml(text) {
    return (text || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  }

  function providerById(id) {
    return PROVIDERS[id] || PROVIDERS[FALLBACK_PROVIDER];
  }

  // The real model id for a tier (primary path) or the fallback's fixed
  // model. The UI only ever shows the tier label ("InfoLex 3 Low", ...).
  function tierModel() {
    var t = TIERS[settings.tier] || TIERS[DEFAULT_TIER];
    return t.model;
  }

  function effectiveModel(id) {
    if (id === PRIMARY_PROVIDER) return tierModel();
    return POLLINATIONS_MODEL;
  }

  // No key ever leaves the browser: the proxy adds it on the server.
  function authHeaders() {
    return { "Content-Type": "application/json" };
  }

  function setBackendStatus(state, text) {
    backendStatusEl.textContent = "Backend: " + text;
    backendStatusEl.classList.remove("ok", "bad");
    if (state === "ok") backendStatusEl.classList.add("ok");
    if (state === "bad") backendStatusEl.classList.add("bad");
  }

  function updateProviderStatus() {
    providerStatusEl.textContent = "Assistant: InfoAI";
  }

  // ---------- Markdown ----------

  function renderMarkdown(text) {
    if (window.marked && typeof window.marked.parse === "function") {
      try {
        return window.marked.parse(text, { breaks: true });
      } catch (e) {
        // Fall through to the plain-text fallback below.
      }
    }
    // Plain-text fallback when the marked.js CDN is unavailable.
    var parts = text.split(/(```[a-zA-Z0-9]*[\s\S]*?```)/g);
    var html = "";
    for (var i = 0; i < parts.length; i++) {
      var part = parts[i];
      if (part.indexOf("```") === 0) {
        var langMatch = part.match(/^```([a-zA-Z0-9]*)\n?/);
        var lang = langMatch ? langMatch[1].toLowerCase() : "";
        var code = part.replace(/^```[a-zA-Z0-9]*\n?/, "").replace(/```$/, "");
        html +=
          '<pre><code class="' +
          (lang ? "language-" + escapeHtml(lang) : "") +
          '">' +
          escapeHtml(code) +
          "</code></pre>";
      } else {
        html += "<p>" + escapeHtml(part).replace(/\n/g, "<br>") + "</p>";
      }
    }
    return html;
  }

  function codeLanguage(codeEl) {
    if (!codeEl) return "";
    var cls = codeEl.getAttribute("class") || "";
    var m = cls.match(/language-([a-zA-Z0-9]+)/);
    return m ? m[1].toLowerCase() : "";
  }

  function addCopyButtons(container) {
    var pres = container.querySelectorAll("pre");
    for (var i = 0; i < pres.length; i++) {
      var pre = pres[i];
      if (pre.parentElement && pre.parentElement.classList.contains("code-block")) continue;
      var wrapper = document.createElement("div");
      wrapper.className = "code-block";
      pre.parentNode.insertBefore(wrapper, pre);
      wrapper.appendChild(pre);
      var codeEl = pre.querySelector("code");
      var lang = codeLanguage(codeEl);
      if (lang === "javascript" || lang === "js" || lang === "python" || lang === "py") {
        var codeRunBtn = document.createElement("button");
        codeRunBtn.type = "button";
        codeRunBtn.className = "run-btn";
        codeRunBtn.textContent = "Run";
        codeRunBtn.title = "Run this code right here in your browser";
        codeRunBtn.addEventListener(
          "click",
          (function (codePre, codeLang, wrap) {
            return function () {
              var el = codePre.querySelector("code");
              runCode(
                codeLang,
                el ? el.textContent : codePre.textContent,
                wrap
              );
            };
          })(pre, lang, wrapper)
        );
        wrapper.appendChild(codeRunBtn);
      }
      if (lang === "html") {
        var runBtn = document.createElement("button");
        runBtn.type = "button";
        runBtn.className = "run-btn";
        runBtn.textContent = "Run";
        runBtn.title = "Open a sandboxed preview of this HTML";
        runBtn.addEventListener(
          "click",
          (function (codePre) {
            return function () {
              var el = codePre.querySelector("code");
              openPreview(el ? el.textContent : codePre.textContent);
            };
          })(pre)
        );
        wrapper.appendChild(runBtn);
      }
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "copy-btn";
      btn.textContent = "Copy";
      btn.addEventListener(
        "click",
        (function (button, codePre) {
          return function () {
            var codeEl2 = codePre.querySelector("code");
            var codeText = codeEl2 ? codeEl2.textContent : codePre.textContent;
            var done = function () {
              button.textContent = "Copied";
              setTimeout(function () {
                button.textContent = "Copy";
              }, 1500);
            };
            if (navigator.clipboard && navigator.clipboard.writeText) {
              navigator.clipboard.writeText(codeText).then(done, done);
            } else {
              var ta = document.createElement("textarea");
              ta.value = codeText;
              document.body.appendChild(ta);
              ta.select();
              try {
                document.execCommand("copy");
              } catch (e) {
                // Clipboard unavailable; nothing else to do.
              }
              document.body.removeChild(ta);
              done();
            }
          };
        })(btn, pre)
      );
      wrapper.appendChild(btn);
    }
  }


  // ---------- Run JavaScript / Python in the browser ----------

  function codeOutputBox(wrapper) {
    var box = wrapper.querySelector(".code-output");
    if (!box) {
      box = document.createElement("pre");
      box.className = "code-output";
      wrapper.appendChild(box);
    }
    box.hidden = false;
    return box;
  }

  function runCode(lang, code, wrapper) {
    var box = codeOutputBox(wrapper);
    if (lang === "python" || lang === "py") {
      runPython(code, box);
    } else {
      runJavaScript(code, box);
    }
  }

  // JavaScript runs in a sandboxed frame with no access to this app;
  // console output is posted back and shown under the code block.
  function runJavaScript(code, box) {
    box.textContent = "Running...";
    var token = "run-" + Date.now().toString(36) + Math.random().toString(36).slice(2);
    var lines = [];
    var frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    frame.style.display = "none";
    var finished = false;
    function finish() {
      if (finished) return;
      finished = true;
      window.removeEventListener("message", onMessage);
      if (frame.parentNode) frame.parentNode.removeChild(frame);
      box.textContent = lines.length ? lines.join("\n") : "(no output)";
    }
    function onMessage(e) {
      if (!e.data || e.data.token !== token) return;
      if (e.data.type === "log") lines.push(String(e.data.text));
      if (e.data.type === "done") finish();
    }
    window.addEventListener("message", onMessage);
    setTimeout(finish, 6000);
    var harness =
      "<script>" +
      "var send=function(type,text){parent.postMessage({token:" +
      JSON.stringify(token) +
      ",type:type,text:text},'*')};" +
      "['log','info','warn','error'].forEach(function(k){" +
      "console[k]=function(){send('log',Array.prototype.map.call(arguments,function(a){" +
      "try{return typeof a==='object'?JSON.stringify(a):String(a)}catch(e){return String(a)}}).join(' '))}});" +
      "window.onerror=function(msg){send('log','Error: '+msg)};" +
      "try{" + code + "\n}catch(e){send('log','Error: '+(e&&e.message?e.message:e))}" +
      "send('done');" +
      "<\/script>";
    frame.srcdoc = harness;
    document.body.appendChild(frame);
  }

  // Python runs through Pyodide (real CPython compiled to WebAssembly),
  // loaded from a CDN the first time someone presses Run.
  var pyodidePromise = null;
  function loadPyodideOnce() {
    if (pyodidePromise) return pyodidePromise;
    pyodidePromise = new Promise(function (resolve, reject) {
      var script = document.createElement("script");
      script.src =
        "https://cdn.jsdelivr.net/pyodide/v0.26.4/full/pyodide.js";
      script.onload = function () {
        window
          .loadPyodide({
            indexURL: "https://cdn.jsdelivr.net/pyodide/v0.26.4/full/"
          })
          .then(resolve, reject);
      };
      script.onerror = function () {
        pyodidePromise = null;
        reject(new Error("Could not load Python. Check your connection."));
      };
      document.head.appendChild(script);
    });
    return pyodidePromise;
  }

  function runPython(code, box) {
    box.textContent = pyodidePromise
      ? "Running..."
      : "Loading Python (first time only, about 10 MB)...";
    loadPyodideOnce()
      .then(function (pyodide) {
        var lines = [];
        pyodide.setStdout({
          batched: function (line) { lines.push(line); }
        });
        pyodide.setStderr({
          batched: function (line) { lines.push(line); }
        });
        box.textContent = "Running...";
        return pyodide
          .runPythonAsync(code)
          .then(function () {
            box.textContent = lines.length ? lines.join("\n") : "(no output)";
          })
          .catch(function (err) {
            var msg = String((err && err.message) || err);
            box.textContent =
              (lines.length ? lines.join("\n") + "\n" : "") + msg;
          });
      })
      .catch(function (err) {
        box.textContent = String((err && err.message) || err);
      });
  }

  // ---------- HTML preview (sandboxed) ----------

  function openPreview(code) {
    previewTitle.textContent = "HTML preview — runs in a sandbox, no access to this app";
    previewFrame.srcdoc = code;
    previewModal.hidden = false;
    previewCloseBtn.focus();
  }

  function closePreview() {
    previewModal.hidden = true;
    previewFrame.removeAttribute("srcdoc");
    previewFrame.src = "about:blank";
  }

  previewCloseBtn.addEventListener("click", closePreview);
  previewModal.addEventListener("click", function (e) {
    if (e.target === previewModal) closePreview();
  });

  // ---------- Chats ----------

  function getActiveChat() {
    if (incognitoChat && activeChatId === incognitoChat.id) return incognitoChat;
    for (var i = 0; i < chats.length; i++) {
      if (chats[i].id === activeChatId) return chats[i];
    }
    return null;
  }

  function isIncognito() {
    return !!(incognitoChat && activeChatId === incognitoChat.id);
  }

  function createChat() {
    exitIncognito(false);
    var chat = {
      id: makeId(),
      title: "New chat",
      createdAt: Date.now(),
      messages: []
    };
    chats.unshift(chat);
    activeChatId = chat.id;
    chatError = null;
    transientNote = null;
    saveChats();
    saveActiveChatId();
    renderChatList();
    renderMessages();
    return chat;
  }

  function openChat(id) {
    exitIncognito(false);
    activeChatId = id;
    chatError = null;
    transientNote = null;
    saveActiveChatId();
    renderChatList();
    renderMessages();
    closeSidebarMobile();
    pumpQueue();
  }

  function deleteChat(id) {
    var chat = null;
    for (var i = 0; i < chats.length; i++) {
      if (chats[i].id === id) {
        chat = chats[i];
        break;
      }
    }
    if (!chat) return;
    if (!window.confirm('Delete "' + chat.title + '"? This cannot be undone.')) return;
    chats = chats.filter(function (c) {
      return c.id !== id;
    });
    sendQueue = sendQueue.filter(function (j) {
      return j.chat.id !== id;
    });
    if (activeChatId === id) {
      activeChatId = chats.length > 0 ? chats[0].id : null;
    }
    saveChats();
    saveActiveChatId();
    renderChatList();
    renderMessages();
  }

  function renameChat(id) {
    var chat = null;
    for (var i = 0; i < chats.length; i++) {
      if (chats[i].id === id) {
        chat = chats[i];
        break;
      }
    }
    if (!chat) return;
    var next = window.prompt("Rename chat", chat.title);
    if (next === null) return;
    next = next.trim();
    if (!next) return;
    chat.title = next;
    saveChats();
    renderChatList();
    renderMessages();
  }

  function autoTitle(chat, userText) {
    if (chat.title !== "New chat") return;
    var clean = userText.replace(/\s+/g, " ").trim();
    chat.title = clean.length > 42 ? clean.slice(0, 42) + "..." : clean;
  }

  function renderChatList() {
    var filter = (searchInput.value || "").toLowerCase();
    chatListEl.innerHTML = "";
    var visible = chats.filter(function (c) {
      return c.title.toLowerCase().indexOf(filter) !== -1;
    });
    if (visible.length === 0) {
      var empty = document.createElement("div");
      empty.className = "chat-list-empty";
      empty.textContent = chats.length === 0 ? "No chats yet" : "No chats match your search";
      chatListEl.appendChild(empty);
      return;
    }
    visible.forEach(function (chat) {
      var item = document.createElement("div");
      item.className = "chat-item" + (chat.id === activeChatId ? " active" : "");
      item.setAttribute("role", "button");
      item.setAttribute("tabindex", "0");

      var title = document.createElement("span");
      title.className = "chat-item-title";
      title.textContent = chat.title;
      item.appendChild(title);

      var renameBtn = document.createElement("button");
      renameBtn.type = "button";
      renameBtn.className = "chat-item-btn";
      renameBtn.title = "Rename";
      renameBtn.setAttribute("aria-label", "Rename chat");
      renameBtn.innerHTML =
        '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z"/></svg>';
      renameBtn.addEventListener("click", function (e) {
        e.stopPropagation();
        renameChat(chat.id);
      });
      item.appendChild(renameBtn);

      var deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.className = "chat-item-btn";
      deleteBtn.title = "Delete";
      deleteBtn.setAttribute("aria-label", "Delete chat");
      deleteBtn.innerHTML =
        '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2m2 0v14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V6"/></svg>';
      deleteBtn.addEventListener("click", function (e) {
        e.stopPropagation();
        deleteChat(chat.id);
      });
      item.appendChild(deleteBtn);

      item.addEventListener("click", function () {
        openChat(chat.id);
      });
      item.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openChat(chat.id);
        }
      });
      chatListEl.appendChild(item);
    });
  }

  // ---------- Messages ----------

  function scrollToBottom() {
    chatArea.scrollTop = chatArea.scrollHeight;
  }

  function renderMessages() {
    var chat = getActiveChat();
    messagesEl.innerHTML = "";
    incognitoBadge.hidden = !isIncognito();
    incognitoBtn.classList.toggle("active", isIncognito());
    incognitoBtn.setAttribute("aria-pressed", isIncognito() ? "true" : "false");

    if (!chat || chat.messages.length === 0) {
      if (chatError) {
        emptyState.style.display = "none";
        headerTitle.textContent = chat ? chat.title : "New chat";
        messagesEl.appendChild(buildErrorElement(chatError));
        scrollToBottom();
      } else {
        emptyState.style.display = "flex";
        headerTitle.textContent = "New chat";
      }
      regenerateBtn.hidden = true;
      return;
    }

    emptyState.style.display = "none";
    headerTitle.textContent = chat.title;

    var hasAssistantReply = false;
    chat.messages.forEach(function (msg, index) {
      if (msg.role === "assistant") hasAssistantReply = true;
      messagesEl.appendChild(buildMessageElement(msg, index));
    });
    if (transientNote) {
      var note = document.createElement("div");
      note.className = "provider-note";
      note.textContent = transientNote;
      messagesEl.appendChild(note);
    }
    if (chatError) {
      messagesEl.appendChild(buildErrorElement(chatError));
    }
    regenerateBtn.hidden = !hasAssistantReply || isStreaming;
    scrollToBottom();
  }

  function buildMessageElement(msg, index) {
    var row = document.createElement("div");
    row.className = "message " + msg.role;

    var avatar = document.createElement("div");
    avatar.className = "message-avatar";
    avatar.textContent = msg.role === "user" ? "You" : "AI";
    row.appendChild(avatar);

    var body = document.createElement("div");
    body.className = "message-body";
    if (msg.role === "user") {
      if (msg.attachment && msg.attachment.kind === "image" && msg.attachment.dataUrl) {
        var attImg = document.createElement("img");
        attImg.className = "attached-image";
        attImg.src = msg.attachment.dataUrl;
        attImg.alt = msg.attachment.name || "Attached photo";
        body.appendChild(attImg);
      } else if (msg.attachment && msg.attachment.kind === "file") {
        var attFile = document.createElement("span");
        attFile.className = "attached-file";
        attFile.textContent = msg.attachment.name || "Attached file";
        body.appendChild(attFile);
        body.appendChild(document.createElement("br"));
      }
      body.appendChild(document.createTextNode(msg.content));
      if (!msg.queued) body.appendChild(buildUserActions(msg, index));
    } else if (msg.image) {
      body.appendChild(buildImageElement(msg));
      if (msg.content) {
        var caption = document.createElement("div");
        caption.innerHTML = renderMarkdown(msg.content);
        addCopyButtons(caption);
        body.appendChild(caption);
      }
    } else if (msg.waiting) {
      var waitNote = document.createElement("div");
      waitNote.className = "waiting-note";
      waitNote.appendChild(document.createTextNode("Waiting — sending in "));
      var count = document.createElement("span");
      count.className = "waiting-countdown";
      count.textContent = String(msg.waitSeconds || 0);
      waitNote.appendChild(count);
      waitNote.appendChild(document.createTextNode("s…"));
      body.appendChild(waitNote);
    } else {
      body.innerHTML = renderMarkdown(msg.content || "");
      addCopyButtons(body);
    }
    if (msg.role === "assistant" && msg.sources && msg.sources.length > 0) {
      body.appendChild(buildSourcesElement(msg.sources));
    }
    if (msg.role === "assistant" && msg.content && !msg.waiting) {
      body.appendChild(buildAssistantActions(msg));
    }
    row.appendChild(body);
    return row;
  }

  var ACTION_ICONS = {
    copy: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    check: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
    share: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.6 13.5 6.8 4M15.4 6.5l-6.8 4"/></svg>',
    listen: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.4 5.6a9 9 0 0 1 0 12.8"/></svg>',
    like: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 10v12H4a1 1 0 0 1-1-1V11a1 1 0 0 1 1-1h3zm0 0 4.2-7.2c1.5 0 2.8 1.2 2.8 2.7L13.4 10H20a2 2 0 0 1 2 2.4l-1.2 7.2A2 2 0 0 1 18.8 21H7"/></svg>',
    dislike: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 14V2h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-3zm0 0-4.2 7.2c-1.5 0-2.8-1.2-2.8-2.7l.6-4.5H4a2 2 0 0 1-2-2.4l1.2-7.2A2 2 0 0 1 5.2 3H17"/></svg>',
    edit: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z"/></svg>'
  };

  function actionButton(icon, title, onClick) {
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "action-btn";
    btn.title = title;
    btn.setAttribute("aria-label", title);
    btn.innerHTML = ACTION_ICONS[icon];
    btn.addEventListener("click", onClick);
    return btn;
  }

  function copyText(text, btn) {
    var done = function () {
      if (!btn) return;
      btn.innerHTML = ACTION_ICONS.check;
      setTimeout(function () {
        btn.innerHTML = ACTION_ICONS.copy;
      }, 1500);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, done);
    } else {
      var ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
      } catch (e) {
        // Clipboard unavailable; nothing else to do.
      }
      document.body.removeChild(ta);
      done();
    }
  }

  // Copy / listen / like / dislike under every finished reply.
  function buildAssistantActions(msg) {
    var bar = document.createElement("div");
    bar.className = "message-actions";
    bar.appendChild(
      actionButton("copy", "Copy reply", function () {
        copyText(msg.content, this);
      })
    );
    if ("speechSynthesis" in window) {
      var listenBtn = actionButton("listen", "Listen to reply", function () {
        toggleSpeak(msg.content, listenBtn);
      });
      bar.appendChild(listenBtn);
    }
    bar.appendChild(
      actionButton("share", "Share as photo card", function () {
        shareReplyCard(msg.content);
      })
    );
    var likeBtn = actionButton("like", "Good reply", function () {
      msg.feedback = msg.feedback === "like" ? null : "like";
      saveChats();
      renderMessages();
    });
    if (msg.feedback === "like") likeBtn.classList.add("on");
    bar.appendChild(likeBtn);
    var dislikeBtn = actionButton("dislike", "Bad reply", function () {
      msg.feedback = msg.feedback === "dislike" ? null : "dislike";
      saveChats();
      renderMessages();
    });
    if (msg.feedback === "dislike") dislikeBtn.classList.add("on");
    bar.appendChild(dislikeBtn);
    return bar;
  }

  // Edit a sent message: everything after it is dropped and the edited
  // message is sent again for a fresh reply.
  function buildUserActions(msg, index) {
    var bar = document.createElement("div");
    bar.className = "message-actions";
    bar.appendChild(
      actionButton("edit", "Edit message", function () {
        if (isStreaming) return;
        var chat = getActiveChat();
        if (!chat) return;
        var next = window.prompt("Edit your message", msg.content);
        if (next === null) return;
        next = next.trim();
        if (!next) return;
        chat.messages = chat.messages.slice(0, index);
        chatError = null;
        transientNote = null;
        var edited = { role: "user", content: next };
        if (msg.attachment) edited.attachment = msg.attachment;
        chat.messages.push(edited);
        saveChats();
        renderChatList();
        executeSend(chat, edited, next, settings.webMode, settings.imageMode);
      })
    );
    return bar;
  }

  function buildImageElement(msg) {
    var wrap = document.createElement("div");
    wrap.className = "image-message";
    var status = document.createElement("div");
    status.className = "image-status";
    status.textContent = msg.image
      ? "Generating image..."
      : "Preparing your image...";
    wrap.appendChild(status);
    var img = document.createElement("img");
    img.className = "generated-image";
    img.crossOrigin = "anonymous";
    img.alt = msg.imagePrompt || "Generated image";
    img.hidden = true;
    var loaded = false;
    var attempt = 0;
    var startedAt = Date.now();
    var tick = setInterval(function () {
      if (loaded) return;
      var secs = Math.floor((Date.now() - startedAt) / 1000);
      if (!retryAt || Date.now() >= retryAt) {
        status.textContent =
          "Generating image... " + secs + "s" +
          (attempt > 0 ? " (try " + (attempt + 1) + ")" : "");
      }
    }, 1000);
    var retryAt = 0;
    function imageUrlFor(attemptNo) {
      var prompt = encodeURIComponent(msg.enhancedPrompt || msg.imagePrompt || "");
      var seed = Math.floor(Math.random() * 1000000);
      // Retries use the faster model; the first try used the
      // best-quality one.
      return (
        POLL_IMAGE_BASE + prompt +
        "?width=768&height=768&model=turbo&nologo=true&seed=" + seed
      );
    }
    function tryLoad() {
      img.src = attempt === 0 ? msg.image : imageUrlFor(attempt);
    }
    img.addEventListener("load", function () {
      loaded = true;
      clearInterval(tick);
      status.hidden = true;
      img.hidden = false;
      msg.image = img.src;
      openLink.href = img.src;
      downloadLink.href = img.src;
      brandImage(img, msg, openLink, downloadLink);
    });
    img.addEventListener("error", function () {
      if (loaded) return;
      attempt++;
      if (attempt > 5) {
        loaded = true;
        clearInterval(tick);
        status.textContent =
          "Image could not be generated — the free image service is very busy right now. Please try again in a minute.";
        return;
      }
      // The free limit is about one image per 45 seconds, so wait
      // longer between tries and keep the user informed.
      var waitSecs = [8, 15, 25, 35, 45][attempt - 1] || 45;
      retryAt = Date.now() + waitSecs * 1000;
      var countdown = setInterval(function () {
        var left = Math.ceil((retryAt - Date.now()) / 1000);
        if (left <= 0) {
          clearInterval(countdown);
          retryAt = 0;
          tryLoad();
        } else {
          status.textContent =
            "Image service is busy — retrying in " + left + "s...";
        }
      }, 500);
    });
    if (msg.image) tryLoad();
    wrap.appendChild(img);
    var links = document.createElement("div");
    links.className = "image-links";
    var openLink = document.createElement("a");
    openLink.href = msg.image;
    openLink.target = "_blank";
    openLink.rel = "noopener";
    openLink.textContent = "Open full size";
    links.appendChild(openLink);
    var downloadLink = document.createElement("a");
    downloadLink.href = msg.image;
    downloadLink.setAttribute("download", "generated-image.jpg");
    downloadLink.textContent = "Download";
    links.appendChild(downloadLink);
    wrap.appendChild(links);
    return wrap;
  }


  // Stamp the InfoAI name on generated images, covering the free
  // service's own logo in the corner. Runs on a canvas in the browser;
  // if anything fails, the plain image stays as it is.
  function brandImage(img, msg, openLink, downloadLink) {
    try {
      var w = img.naturalWidth;
      var h = img.naturalHeight;
      if (!w || !h) return;
      var canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      var ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, w, h);
      // Small transparent InfoAI signature, bottom-left: clean font,
      // no logo mark, light enough to sit quietly on the picture.
      var fontSize = Math.max(13, Math.round(w * 0.02));
      ctx.font = "500 " + fontSize + "px Inter, sans-serif";
      ctx.textBaseline = "alphabetic";
      ctx.textAlign = "left";
      ctx.shadowColor = "rgba(0, 0, 0, 0.35)";
      ctx.shadowBlur = 4;
      ctx.shadowOffsetY = 1;
      ctx.fillStyle = "rgba(255, 255, 255, 0.55)";
      ctx.fillText(
        "InfoAI",
        Math.round(w * 0.022),
        h - Math.round(h * 0.02)
      );
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;
      var dataUrl = canvas.toDataURL("image/jpeg", 0.92);
      img.src = dataUrl;
      openLink.href = dataUrl;
      downloadLink.href = dataUrl;
      // Keep the remote URL in saved chats (a data URL would fill the
      // browser storage); branding is reapplied on every view.
    } catch (e) {
      // Canvas blocked (cross-origin): keep the unbranded image.
    }
  }

  function buildSourcesElement(sources) {
    var box = document.createElement("div");
    box.className = "sources";
    var label = document.createElement("div");
    label.className = "sources-label";
    label.textContent = "Sources";
    box.appendChild(label);
    sources.forEach(function (s) {
      var a = document.createElement("a");
      a.className = "source-link";
      a.href = s.url;
      a.target = "_blank";
      a.rel = "noopener";
      a.textContent = s.title || s.url;
      box.appendChild(a);
    });
    return box;
  }

  function buildErrorElement(text) {
    var row = document.createElement("div");
    row.className = "message assistant";
    var avatar = document.createElement("div");
    avatar.className = "message-avatar";
    avatar.textContent = "AI";
    row.appendChild(avatar);
    var body = document.createElement("div");
    body.className = "message-body";
    var err = document.createElement("div");
    err.className = "message-error";
    err.textContent = text;
    body.appendChild(err);
    row.appendChild(body);
    return row;
  }

  function showError(text) {
    chatError = text;
    messagesEl.appendChild(buildErrorElement(text));
    scrollToBottom();
  }

  // ---------- Backend calls ----------

  // The model picker shows the four InfoLex 3 tiers; the real model ids
  // never appear in the UI.
  function populateTierSelect() {
    modelSelect.innerHTML = "";
    TIER_IDS.forEach(function (id) {
      var opt = document.createElement("option");
      opt.value = id;
      opt.textContent = TIERS[id].label;
      modelSelect.appendChild(opt);
    });
    modelSelect.value = TIERS[settings.tier] ? settings.tier : DEFAULT_TIER;
    modelSelect.hidden = false;
  }

  // Connectivity check only: ping the proxy when it is configured,
  // otherwise check the keyless fallback. It only
  // sets the backend status; the picker is static and never depends on it.
  function checkBackend() {
    updateProviderStatus();
    var providerId = proxyConfigured() ? PRIMARY_PROVIDER : FALLBACK_PROVIDER;
    var cfg = providerById(providerId);
    return fetch(cfg.baseUrl + cfg.modelsPath, { method: "GET", headers: authHeaders() })
      .then(function (res) {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      })
      .then(function () {
        setBackendStatus("ok", "connected");
      })
      .catch(function () {
        setBackendStatus("bad", "unreachable — try again later");
      });
  }

  function extractErrorMessage(text) {
    if (!text) return "";
    try {
      var parsed = JSON.parse(text);
      var err = parsed.error;
      if (Array.isArray(err)) err = err[0];
      if (err && err.message) return err.message;
      if (parsed.message) return parsed.message;
    } catch (e) {
      // Not JSON; use the raw text if it is short enough.
      if (text.length < 200) return text;
    }
    return "";
  }

  // ---------- Web search ----------

  function fetchWithTimeout(url, options, timeoutMs) {
    var controller = new AbortController();
    var timer = setTimeout(function () {
      controller.abort();
    }, timeoutMs || SEARCH_TIMEOUT_MS);
    var opts = options || {};
    opts.signal = controller.signal;
    return fetch(url, opts).then(
      function (res) {
        clearTimeout(timer);
        return res;
      },
      function (err) {
        clearTimeout(timer);
        throw err;
      }
    );
  }

  // Tavily keyless search (docs.tavily.com/documentation/keyless): no account,
  // no key, rate-limited.
  function tavilySearch(query) {
    var headers = {
      "Content-Type": "application/json",
      "X-Tavily-Access-Mode": "keyless"
    };
    return fetchWithTimeout(TAVILY_URL, {
      method: "POST",
      headers: headers,
      body: JSON.stringify({ query: query, max_results: 5, search_depth: "basic" })
    })
      .then(function (res) {
        if (!res.ok) {
          var err = new Error("Tavily HTTP " + res.status);
          err.status = res.status;
          throw err;
        }
        return res.json();
      })
      .then(function (data) {
        var out = [];
        (data.results || []).forEach(function (r) {
          if (r && r.url) {
            out.push({
              title: r.title || r.url,
              url: r.url,
              content: (r.content || "").slice(0, 600)
            });
          }
        });
        return out;
      });
  }

  // DuckDuckGo Instant Answer API: free, no key, CORS-enabled. Returns a
  // summary for known topics only — not ranked web results.
  function ddgSearch(query) {
    var url =
      DDG_URL +
      "?q=" +
      encodeURIComponent(query) +
      "&format=json&no_html=1&skip_disambig=1";
    return fetchWithTimeout(url, { method: "GET" })
      .then(function (res) {
        if (!res.ok) throw new Error("DuckDuckGo HTTP " + res.status);
        return res.json();
      })
      .then(function (data) {
        var out = [];
        if (data.AbstractText) {
          out.push({
            title: data.Heading || query,
            url: data.AbstractURL || "https://duckduckgo.com/?q=" + encodeURIComponent(query),
            content: data.AbstractText.slice(0, 600)
          });
        }
        (data.RelatedTopics || []).forEach(function (t) {
          if (t && t.FirstURL && t.Text && out.length < 4) {
            out.push({ title: t.Text.slice(0, 80), url: t.FirstURL, content: t.Text.slice(0, 400) });
          }
        });
        return out;
      });
  }

  // Wikipedia search API: free, no key, CORS-enabled with origin=* .
  function wikiSearch(query) {
    var url =
      WIKI_URL +
      "?action=query&list=search&srsearch=" +
      encodeURIComponent(query) +
      "&format=json&origin=*";
    return fetchWithTimeout(url, { method: "GET" })
      .then(function (res) {
        if (!res.ok) throw new Error("Wikipedia HTTP " + res.status);
        return res.json();
      })
      .then(function (data) {
        var out = [];
        var list = (data.query && data.query.search) || [];
        list.slice(0, 3).forEach(function (item) {
          out.push({
            title: item.title,
            url: "https://en.wikipedia.org/wiki/" + encodeURIComponent(item.title.replace(/ /g, "_")),
            content: stripHtml(item.snippet || "").slice(0, 400)
          });
        });
        return out;
      });
  }

  // Try Tavily first, then DuckDuckGo, then Wikipedia. Returns
  // { results: [...], source: "Tavily" | "DuckDuckGo" | "Wikipedia" | "none" }.
  function webSearch(query) {
    return tavilySearch(query)
      .then(function (results) {
        if (results.length > 0) return { results: results, source: "Tavily" };
        return ddgSearch(query).then(function (r2) {
          if (r2.length > 0) return { results: r2, source: "DuckDuckGo" };
          return wikiSearch(query).then(function (r3) {
            return { results: r3, source: r3.length > 0 ? "Wikipedia" : "none" };
          });
        });
      })
      .catch(function () {
        return ddgSearch(query)
          .then(function (r2) {
            if (r2.length > 0) return { results: r2, source: "DuckDuckGo" };
            return wikiSearch(query).then(function (r3) {
              return { results: r3, source: r3.length > 0 ? "Wikipedia" : "none" };
            });
          })
          .catch(function () {
            return wikiSearch(query)
              .then(function (r3) {
                return { results: r3, source: r3.length > 0 ? "Wikipedia" : "none" };
              })
              .catch(function () {
                return { results: [], source: "none" };
              });
          });
      });
  }

  function buildWebContext(query, search) {
    var lines = [
      "Live web search results for the user's question (from " + search.source + ").",
      "Use these results to answer. If the results do not cover the question, say so plainly instead of guessing.",
      ""
    ];
    search.results.forEach(function (r, i) {
      lines.push(i + 1 + ". " + r.title + " (" + r.url + ")");
      if (r.content) lines.push("   " + r.content);
    });
    return lines.join("\n");
  }

  // ---------- Image generation ----------

  function pollinationsImageUrl(prompt) {
    var seed = Math.floor(Math.random() * 1000000);
    return (
      POLL_IMAGE_BASE +
      encodeURIComponent(prompt) +
      "?width=768&height=768&model=flux&nologo=true&seed=" +
      seed
    );
  }

  function imageGapWaitMs() {
    try {
      var last = parseInt(localStorage.getItem(LAST_POLL_IMAGE_KEY) || "0", 10);
      return POLLINATIONS_MIN_GAP_MS - (Date.now() - last);
    } catch (e) {
      return 0;
    }
  }

  function markImageSent() {
    try {
      localStorage.setItem(LAST_POLL_IMAGE_KEY, String(Date.now()));
    } catch (e) {
      // Ignore storage errors.
    }
  }

  function generateImage(chat, prompt) {
    if (prompt.length > 1000) {
      showError("That image prompt is longer than 1,000 characters. Please shorten it and try again.");
      return;
    }
    // The free image service allows about one image every 45 seconds
    // per connection. Instead of refusing, the image card waits and
    // retries on its own until the service accepts it.
    var assistantMsg = { role: "assistant", content: "", image: "", imagePrompt: prompt };
    chat.messages.push(assistantMsg);
    saveChats();
    renderChatList();
    renderMessages();
    markImageSent();
    enhanceImagePrompt(prompt).then(function (detailed) {
      assistantMsg.enhancedPrompt = detailed;
      return ownGeneratorImage(detailed).then(function (dataUrl) {
        assistantMsg.image = dataUrl || pollinationsImageUrl(detailed);
        saveChats();
        renderMessages();
      });
    });
  }


  // The owner's own image generator (their Cloudflare account, reached
  // through the proxy so the token stays on the server). Returns a data
  // URL, or null when it is not set up / the day's free limit is over,
  // in which case the free image route below takes over.
  function ownGeneratorImage(prompt) {
    if (!proxyConfigured()) return Promise.resolve(null);
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, 70000);
    return fetch(PROXY_URL + "/api/image", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({ prompt: prompt })
    })
      .then(function (res) {
        clearTimeout(timer);
        if (!res.ok) return null;
        return res.blob();
      })
      .then(function (blob) {
        if (!blob) return null;
        return new Promise(function (resolve) {
          var reader = new FileReader();
          reader.onload = function () { resolve(reader.result); };
          reader.onerror = function () { resolve(null); };
          reader.readAsDataURL(blob);
        });
      })
      .catch(function () {
        clearTimeout(timer);
        return null;
      });
  }

  // Turn a short or Hinglish request into a detailed English image
  // prompt, keeping every detail the user asked for. Falls back to the
  // original words if anything goes wrong, so images never block on it.
  function enhanceImagePrompt(prompt) {
    if (!proxyConfigured()) return Promise.resolve(prompt);
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, 15000);
    return fetch(PROXY_URL + "/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        model: TIERS.low.model,
        stream: true,
        messages: [
          {
            role: "system",
            content:
              "You write prompts for an image generator. Rewrite the user's request as one detailed English image prompt that produces EXACTLY what they asked for. Rules: keep every subject, colour, place, style and detail exactly as asked; colours must be bright, clear and unmistakable (a red car must be vivid bright red, never dark or maroon); weather and time of day must be clearly visible in the scene (rain means visible falling rain and wet reflective ground; night means a dark sky with lights on); the main subject is large, centred and in sharp focus. Add lighting, composition and quality details only where the user did not specify. If they asked for text in the image, quote it exactly. Reply with the prompt only, no explanation, under 120 words."
          },
          { role: "user", content: prompt }
        ]
      })
    })
      .then(function (res) {
        if (!res.ok || !res.body) throw new Error("enhance failed");
        var reader = res.body.getReader();
        var decoder = new TextDecoder();
        var buffer = "";
        var out = "";
        function pump() {
          return reader.read().then(function (result) {
            if (result.done) return out;
            buffer += decoder.decode(result.value, { stream: true });
            var lines = buffer.split("\n");
            buffer = lines.pop();
            lines.forEach(function (line) {
              line = line.trim();
              if (line.indexOf("data:") !== 0) return;
              var data = line.slice(5).trim();
              if (!data || data === "[DONE]") return;
              try {
                var parsed = JSON.parse(data);
                var delta =
                  parsed.choices &&
                  parsed.choices[0] &&
                  parsed.choices[0].delta;
                if (delta && delta.content) out += delta.content;
              } catch (e) {
                // Ignore malformed chunks.
              }
            });
            return pump();
          });
        }
        return pump();
      })
      .then(function (out) {
        clearTimeout(timer);
        var cleaned = (out || "").trim().replace(/^["']|["']$/g, "");
        return cleaned.length >= 10 ? cleaned.slice(0, 900) : prompt;
      })
      .catch(function () {
        clearTimeout(timer);
        return prompt;
      });
  }

  // ---------- Chat streaming with automatic provider fallback ----------

  function buildApiMessages(chat, extra, providerId) {
    var out = [];
    var system = settings.systemPrompt && settings.systemPrompt.trim()
      ? settings.systemPrompt.trim()
      : "";
    var personality = PERSONALITIES[settings.personality] || "";
    if (personality) {
      system = (system ? system + "\n\n" : "") + personality;
    }
    if (!isIncognito()) {
      if (settings.userName) {
        system +=
          "\n\nThe user's name is " + settings.userName +
          ". Use it naturally now and then, not in every reply.";
      }
      if (settings.memoryOn) {
        var memories = loadMemories();
        if (memories.length) {
          system +=
            "\n\nThings you remember about the user from earlier chats:\n- " +
            memories.join("\n- ") +
            "\nUse these naturally when relevant. Do not recite the list.";
        }
      }
    }
    if (extra && extra.webContext) {
      system = (system ? system + "\n\n" : "") + extra.webContext;
    }
    if (system) {
      out.push({ role: "system", content: system });
    }
    chat.messages.forEach(function (m) {
      // Generated-image messages carry no text for the model; skip them.
      if (m.image) return;
      // Messages still queued behind the current send are not part of this
      // reply's history: the model must answer the message being sent, not
      // a later one the user typed while waiting.
      if (m.queued) return;
      // Never send the empty reply placeholder: some providers reject a
      // history that ends with an assistant turn.
      if (m.role === "assistant" && !(m.content || "").trim()) return;
      if (m.role === "user" && m.attachment && m.attachment.kind === "image" && m.attachment.dataUrl) {
        if (providerId === FALLBACK_PROVIDER) {
          // The free fallback cannot see photos; keep the text only.
          out.push({ role: "user", content: (m.content || "") + "\n[The user attached a photo.]" });
        } else {
          out.push({
            role: "user",
            content: [
              { type: "text", text: m.content || "Describe this image." },
              { type: "image_url", image_url: { url: m.attachment.dataUrl } }
            ]
          });
        }
        return;
      }
      if (m.role === "user" && m.attachment && m.attachment.kind === "file" && m.attachment.text) {
        out.push({
          role: "user",
          content:
            (m.content || "Summarize this file.") +
            "\n\n[Attached file: " + (m.attachment.name || "file") + "]\n" +
            m.attachment.text
        });
        return;
      }
      out.push({ role: m.role, content: m.content });
    });
    return out;
  }

  function pollinationsGapWaitMs() {
    try {
      var last = parseInt(localStorage.getItem(LAST_POLLINATIONS_KEY) || "0", 10);
      if (!last) return 0;
      return Math.max(0, POLLINATIONS_MIN_GAP_MS - (Date.now() - last));
    } catch (e) {
      return 0;
    }
  }

  function markPollinationsSent() {
    try {
      localStorage.setItem(LAST_POLLINATIONS_KEY, String(Date.now()));
    } catch (e) {
      // Ignore storage errors.
    }
  }

  // How long the keyless fallback alone blocks a send, or 0 when waiting
  // cannot help (the message is too long for the fallback). Used to decide
  // whether to wait out the cooldown instead of erroring.
  function cooldownOnlyWaitMs(userText) {
    if (userText.length > POLLINATIONS_MAX_CHARS) return 0;
    return pollinationsGapWaitMs();
  }

  // Why a provider cannot be tried right now, or null if it can. Reasons
  // are internal only; the user never sees provider names or these details.
  function providerSkipReason(id, text) {
    if (id === PRIMARY_PROVIDER && !proxyConfigured()) return "proxy not configured";
    if (id === FALLBACK_PROVIDER) {
      if (text.length > POLLINATIONS_MAX_CHARS) return "message longer than 16,000 characters";
      var waitMs = pollinationsGapWaitMs();
      if (waitMs > 0) {
        return "wait " + Math.ceil(waitMs / 1000) + " more seconds (45-second gap)";
      }
    }
    return null;
  }

  // One streaming attempt with one provider. Resolves { outcome: "done" } on
  // a completed reply, { outcome: "stopped" } when the user stopped it, and
  // throws an Error (with .status and .reason) when the next provider
  // should be tried instead.
  function streamAttempt(providerId, chat, assistantMsg, assistantRow, extra) {
    var provider = providerById(providerId);
    var model = effectiveModel(providerId);

    var bodyEl = assistantRow.querySelector(".message-body");
    bodyEl.classList.add("streaming-cursor");
    assistantMsg.content = "";
    bodyEl.innerHTML = "";

    abortController = new AbortController();
    var timedOut = false;
    var timeoutId = setTimeout(function () {
      timedOut = true;
      abortController.abort();
    }, REQUEST_TIMEOUT_MS);
    // If the reply stalls mid-stream, cut it off instead of hanging.
    var idleTimer = null;
    function armIdleTimer() {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(function () {
        timedOut = true;
        abortController.abort();
      }, 18000);
    }
    function clearIdleTimer() {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = null;
    }
    armIdleTimer();

    if (providerId === FALLBACK_PROVIDER) markPollinationsSent();

    var payload = {
      model: model,
      messages: buildApiMessages(chat, extra, providerId),
      stream: true
    };

    return fetch(provider.baseUrl + provider.chatPath, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify(payload),
      signal: abortController.signal
    })
      .then(function (res) {
        if (!res.ok) {
          var retryAfter = res.headers.get("Retry-After");
          return res.text().then(function (text) {
            var detail = extractErrorMessage(text);
            var err = new Error("HTTP " + res.status + (detail ? ": " + detail : ""));
            err.status = res.status;
            err.retryAfter = retryAfter;
            err.reason = failReason(res.status, detail, provider);
            throw err;
          });
        }
        if (!res.body) {
          var noStream = new Error("InfoAI did not return a readable reply.");
          noStream.reason = "no readable stream";
          throw noStream;
        }
        var reader = res.body.getReader();
        var decoder = new TextDecoder();
        var buffer = "";
        var done = false;
        var lastRenderAt = 0;

        function renderStream() {
          bodyEl.innerHTML = renderMarkdown(assistantMsg.content);
          addCopyButtons(bodyEl);
          scrollToBottom();
          lastRenderAt = Date.now();
        }

        function pump() {
          return reader.read().then(function (result) {
            armIdleTimer();
            if (result.done) {
              done = true;
              return;
            }
            buffer += decoder.decode(result.value, { stream: true });
            var lines = buffer.split("\n");
            buffer = lines.pop();
            for (var i = 0; i < lines.length; i++) {
              var line = lines[i].trim();
              if (line.indexOf("data:") !== 0) continue;
              var data = line.slice(5).trim();
              if (data === "[DONE]") {
                done = true;
                break;
              }
              try {
                var parsed = JSON.parse(data);
                var delta =
                  parsed.choices &&
                  parsed.choices[0] &&
                  parsed.choices[0].delta &&
                  parsed.choices[0].delta.content;
                if (delta) {
                  assistantMsg.content += delta;
                  if (Date.now() - lastRenderAt > 60) renderStream();
                }
              } catch (e) {
                // Skip malformed stream lines.
              }
            }
            if (done) return;
            return pump();
          });
        }

        return pump().then(function () {
          renderStream();
          // Flush any leftover buffered text.
          if (buffer.trim().length > 0 && buffer.trim().indexOf("data:") === 0) {
            try {
              var tail = JSON.parse(buffer.trim().slice(5).trim());
              var tailDelta =
                tail.choices && tail.choices[0] && tail.choices[0].delta && tail.choices[0].delta.content;
              if (tailDelta) assistantMsg.content += tailDelta;
            } catch (e) {
              // Ignore a partial final line.
            }
          }
        });
      })
      .then(
        function () {
          clearTimeout(timeoutId);
          clearIdleTimer();
          bodyEl.classList.remove("streaming-cursor");
          return { outcome: "done" };
        },
        function (err) {
          clearTimeout(timeoutId);
          clearIdleTimer();
          bodyEl.classList.remove("streaming-cursor");
          if (err && err.name === "AbortError" && !timedOut) {
            // Stopped by the user; keep whatever arrived so far.
            return { outcome: "stopped" };
          }
          if (timedOut) {
            var timeoutErr = new Error("The reply took too long.");
            timeoutErr.reason = "reply stalled";
            throw timeoutErr;
          }
          if (err && err.message && err.message.indexOf("Failed to fetch") !== -1) {
            var fetchErr = new Error("Could not reach InfoAI. Check your internet connection and try again.");
            fetchErr.reason = "could not reach the provider";
            throw fetchErr;
          }
          if (!err.reason) {
            err.reason =
              (err && err.message ? err.message : "request failed").slice(0, 160);
          }
          // Clear the partial reply so the next provider starts clean.
          assistantMsg.content = "";
          bodyEl.innerHTML = "";
          throw err;
        }
      );
  }

  function failReason(status, detail, provider) {
    if (status === 402) {
      return "free limit reached" + (detail ? " (" + detail + ")" : "");
    }
    if (status === 429) {
      return "rate limited" + (detail ? " (" + detail + ")" : "");
    }
    if (status === 401 || status === 403) {
      return "request rejected";
    }
    return "HTTP " + status + (detail ? ": " + detail : "");
  }

  // Try the primary path first (it answers instantly, with no 45-second
  // gap), then the free keyless fallback, until one answers. Errors stay
  // brand-neutral: the user never sees provider names or failure details.
  function runChain(chat, assistantMsg, assistantRow, extra, userText) {
    var ordered = [];
    if (proxyConfigured()) ordered.push(PRIMARY_PROVIDER);
    ordered.push(FALLBACK_PROVIDER);

    var candidates = [];
    ordered.forEach(function (id) {
      if (!providerSkipReason(id, userText)) candidates.push(id);
    });

    isStreaming = true;
    stopRequested = false;
    sendBtn.disabled = true;
    stopBtn.hidden = false;
    regenerateBtn.hidden = true;

    function finish() {
      isStreaming = false;
      abortController = null;
      sendBtn.disabled = false;
      stopBtn.hidden = true;
      var row = messagesEl.querySelectorAll(".message.assistant");
      var lastRow = row[row.length - 1];
      if (lastRow) {
        var bodyEl = lastRow.querySelector(".message-body");
        if (bodyEl) bodyEl.classList.remove("streaming-cursor");
      }
      if (chat.messages.indexOf(assistantMsg) !== -1) {
        saveChats();
      }
      renderChatList();
      renderMessages();
      pumpQueue();
    }

    // Wait out the Pollinations cooldown instead of erroring: show a live
    // countdown on the pending reply, then send automatically when the gap
    // expires. Stop cancels the wait.
    function startCooldownWait(chatArg, msgArg, extraArg, textArg, waitMsArg, finishArg) {
      var settled = false;
      msgArg.waiting = true;
      msgArg.waitSeconds = Math.ceil(waitMsArg / 1000);
      // Let the user queue more messages while waiting.
      sendBtn.disabled = false;
      renderMessages();

      function clearTimers() {
        if (waitTimer) {
          clearTimeout(waitTimer);
          waitTimer = null;
        }
        if (waitInterval) {
          clearInterval(waitInterval);
          waitInterval = null;
        }
      }

      function updateCountdown() {
        var remaining = pollinationsGapWaitMs();
        var s = Math.max(0, Math.ceil(remaining / 1000));
        msgArg.waitSeconds = s;
        var spans = document.querySelectorAll(".waiting-countdown");
        for (var i = 0; i < spans.length; i++) {
          spans[i].textContent = String(s);
        }
      }

      function endWait(stopped) {
        if (settled) return;
        settled = true;
        clearTimers();
        msgArg.waiting = false;
        delete msgArg.waitSeconds;
        if (stopped || stopRequested) {
          // Drop the empty placeholder, exactly like a stop before an
          // attempt starts. No error: the user cancelled on purpose.
          if (!msgArg.content && !msgArg.image) {
            var idx = chatArg.messages.indexOf(msgArg);
            if (idx !== -1) chatArg.messages.splice(idx, 1);
          }
          saveChats();
          finishArg();
          return;
        }
        var remaining = pollinationsGapWaitMs();
        if (remaining > 0) {
          // Timer drift: wait out the rest instead of sending early.
          startCooldownWait(chatArg, msgArg, extraArg, textArg, remaining, finishArg);
          return;
        }
        renderMessages();
        var rows = messagesEl.querySelectorAll(".message.assistant");
        var row = rows[rows.length - 1];
        runChain(chatArg, msgArg, row, extraArg, textArg);
      }

      waitInterval = setInterval(function () {
        if (stopRequested) {
          endWait(true);
          return;
        }
        updateCountdown();
      }, 250);

      waitTimer = setTimeout(function () {
        endWait(false);
      }, waitMsArg);
    }

    if (candidates.length === 0) {
      var waitMs = cooldownOnlyWaitMs(userText);
      if (waitMs > 0) {
        // Pollinations is the only provider that could answer and it is
        // only cooling down: wait it out instead of erroring.
        startCooldownWait(chat, assistantMsg, extra, userText, waitMs, finish);
        return Promise.resolve();
      }
      var idx = chat.messages.indexOf(assistantMsg);
      if (idx !== -1) chat.messages.splice(idx, 1);
      if (assistantRow.parentNode) assistantRow.parentNode.removeChild(assistantRow);
      if (userText.length > POLLINATIONS_MAX_CHARS) {
        showError("That message is too long. Please shorten it and try again.");
      } else {
        showError("InfoAI is busy right now, try again in a moment.");
      }
      saveChats();
      finish();
      return Promise.resolve();
    }

    var attemptIndex = 0;

    function next() {
      if (stopRequested) {
        // Stopped before any attempt started: drop the empty placeholder.
        if (!assistantMsg.content && !assistantMsg.image) {
          var idxS = chat.messages.indexOf(assistantMsg);
          if (idxS !== -1) chat.messages.splice(idxS, 1);
        }
        saveChats();
        finish();
        return Promise.resolve();
      }
      if (attemptIndex >= candidates.length) {
        // The primary path failed and the fallback was only skipped
        // because it is cooling down: wait it out instead of erroring.
        // (If the fallback was tried and failed, it is a candidate and
        // this wait does not run — a failed fallback is never waited on
        // twice in a row.)
        var waitMs =
          candidates.indexOf(FALLBACK_PROVIDER) === -1 ? cooldownOnlyWaitMs(userText) : 0;
        if (waitMs > 0) {
          startCooldownWait(chat, assistantMsg, extra, userText, waitMs, finish);
          return Promise.resolve();
        }
        var idx2 = chat.messages.indexOf(assistantMsg);
        if (idx2 !== -1) chat.messages.splice(idx2, 1);
        if (assistantRow.parentNode) assistantRow.parentNode.removeChild(assistantRow);
        showError("InfoAI is busy right now, try again in a moment.");
        setBackendStatus("bad", "unreachable — try again later");
        saveChats();
        finish();
        return Promise.resolve();
      }
      var id = candidates[attemptIndex];
      attemptIndex++;
      setBackendStatus("ok", "connecting...");
      return streamAttempt(id, chat, assistantMsg, assistantRow, extra).then(
        function (result) {
          if (result.outcome === "stopped") {
            if (assistantMsg.content) {
              if (extra && extra.sources) assistantMsg.sources = extra.sources;
              if (extra && extra.webUsed) assistantMsg.webUsed = true;
              renderMessages();
            } else {
              var idx3 = chat.messages.indexOf(assistantMsg);
              if (idx3 !== -1) chat.messages.splice(idx3, 1);
              renderMessages();
            }
            finish();
            return;
          }
          // Success.
          if (extra && extra.sources) assistantMsg.sources = extra.sources;
          if (extra && extra.webUsed) assistantMsg.webUsed = true;
          setBackendStatus("ok", "connected");
          finish();
        },
        function () {
          return next();
        }
      );
    }

    return next();
  }

  // Send one message now. The user message is already in the chat; this
  // creates the empty assistant reply and runs it (web search first when
  // Web mode is on, otherwise straight into the provider chain).
  function executeSend(chat, userMsg, text, webMode, imageMode) {
    // This message is now being sent, so it joins the model's history.
    if (userMsg) userMsg.queued = false;
    if (imageMode) {
      generateImage(chat, text);
      return;
    }

    var assistantMsg = { role: "assistant", content: "" };
    chat.messages.push(assistantMsg);
    saveChats();

    renderChatList();
    renderMessages();

    var rows = messagesEl.querySelectorAll(".message.assistant");
    var assistantRow = rows[rows.length - 1];

    if (webMode) {
      // Block a second send while the search runs; the chain finishes the job.
      isStreaming = true;
      sendBtn.disabled = true;
      stopBtn.hidden = false;
      transientNote = "Searching the web...";
      renderMessages();
      webSearch(text).then(function (search) {
        var extra = null;
        if (search.results.length > 0) {
          extra = {
            webContext: buildWebContext(text, search),
            sources: search.results.map(function (r) {
              return { title: r.title, url: r.url };
            }),
            webUsed: true
          };
          transientNote = null;
        } else if (search.source === "none") {
          transientNote = "No web results found — answering from the model, which may not know recent events.";
        } else {
          transientNote = "Web search returned nothing useful — answering from the model.";
        }
        renderMessages();
        // renderMessages() rebuilt the list; re-grab the assistant row.
        var rows2 = messagesEl.querySelectorAll(".message.assistant");
        var assistantRow2 = rows2[rows2.length - 1];
        runChain(chat, assistantMsg, assistantRow2, extra, text);
      });
      return;
    }

    runChain(chat, assistantMsg, assistantRow, null, text);
  }

  // Run the next queued message, if any, for the chat currently open.
  // Jobs for another chat wait until that chat is opened again.
  function pumpQueue() {
    if (isStreaming || sendQueue.length === 0) return;
    var job = sendQueue[0];
    if (!job || job.chat.id !== activeChatId) return;
    sendQueue.shift();
    executeSend(job.chat, job.userMsg, job.text, job.webMode, job.imageMode);
  }

  // Questions that need fresh information trigger a web search on their
  // own, without the user having to press the Web button first.
  function needsFreshInfo(text) {
    return /(\baaj\b|\babhi\b|latest|\bnews\b|khabar|score|mausam|weather|\bprice\b|bhav|\brate\b|kab hai|kab hoga|\btoday\b|current|\blive\b|match|result|election|share market|sensex|nifty|\bgold\b|sona ka|chandi|petrol|diesel|temperature|taapman|202[5-9]|आज|अभी|मौसम|खबर|स्कोर|भाव|ताज़ा)/i.test(
      text || ""
    );
  }

  function sendMessage(text) {
    var clean = (text || "").trim();
    if (!clean && !pendingAttachment) return;
    if (!clean && pendingAttachment) {
      clean =
        pendingAttachment.kind === "image"
          ? "Describe this image."
          : "Summarize this file.";
    }

    chatError = null;
    transientNote = null;

    var chat = getActiveChat();
    if (!chat) chat = createChat();

    var userMsg = { role: "user", content: clean };
    if (pendingAttachment) {
      userMsg.attachment = pendingAttachment;
      pendingAttachment = null;
      renderAttachmentPreview();
    }
    chat.messages.push(userMsg);
    if (!isIncognito()) rememberFromMessage(clean);
    autoTitle(chat, clean);
    saveChats();

    if (isStreaming) {
      // A send (or a Pollinations cooldown wait) is in progress: keep the
      // message in the chat and run it after the current one, in order.
      // It stays out of the model's history until its turn comes.
      userMsg.queued = true;
      sendQueue.push({
        chat: chat,
        userMsg: userMsg,
        text: clean,
        webMode: settings.webMode,
        imageMode: settings.imageMode
      });
      renderChatList();
      renderMessages();
      return;
    }

    var useWeb =
      settings.webMode ||
      (!settings.imageMode && needsFreshInfo(clean));
    executeSend(chat, userMsg, clean, useWeb, settings.imageMode);
  }

  function regenerate() {
    if (isStreaming) return;
    var chat = getActiveChat();
    if (!chat) return;
    chatError = null;
    transientNote = null;
    // Drop the last assistant reply, then re-run from the last user message.
    var lastAssistant = null;
    for (var i = chat.messages.length - 1; i >= 0; i--) {
      if (chat.messages[i].role === "assistant") {
        lastAssistant = chat.messages[i];
        chat.messages.splice(i, 1);
        break;
      }
    }
    var lastUserText = null;
    for (var j = chat.messages.length - 1; j >= 0; j--) {
      if (chat.messages[j].role === "user") {
        lastUserText = chat.messages[j].content;
        break;
      }
    }
    if (!lastUserText) return;
    saveChats();

    if (lastAssistant && lastAssistant.image) {
      generateImage(chat, lastUserText);
      return;
    }

    var assistantMsg = { role: "assistant", content: "" };
    chat.messages.push(assistantMsg);
    saveChats();
    renderMessages();
    var rows = messagesEl.querySelectorAll(".message.assistant");
    var assistantRow = rows[rows.length - 1];

    if (lastAssistant && lastAssistant.webUsed) {
      isStreaming = true;
      sendBtn.disabled = true;
      stopBtn.hidden = false;
      transientNote = "Searching the web...";
      renderMessages();
      webSearch(lastUserText).then(function (search) {
        var extra = null;
        if (search.results.length > 0) {
          extra = {
            webContext: buildWebContext(lastUserText, search),
            sources: search.results.map(function (r) {
              return { title: r.title, url: r.url };
            }),
            webUsed: true
          };
          transientNote = null;
        } else {
          transientNote = "No web results found — answering from the model.";
        }
        renderMessages();
        // renderMessages() rebuilt the list; re-grab the assistant row.
        var rows2 = messagesEl.querySelectorAll(".message.assistant");
        var assistantRow2 = rows2[rows2.length - 1];
        runChain(chat, assistantMsg, assistantRow2, extra, lastUserText);
      });
      return;
    }

    runChain(chat, assistantMsg, assistantRow, null, lastUserText);
  }

  function stopGeneration() {
    stopRequested = true;
    if (abortController) abortController.abort();
  }

  // ---------- Modes (Web / Image) ----------

  function refreshModes() {
    webModeBtn.classList.toggle("active", settings.webMode === true);
    webModeBtn.setAttribute("aria-pressed", settings.webMode ? "true" : "false");
    imageModeBtn.classList.toggle("active", settings.imageMode === true);
    imageModeBtn.setAttribute("aria-pressed", settings.imageMode ? "true" : "false");
    if (settings.imageMode) {
      composerInput.placeholder = "Describe an image to create...";
      composerNote.textContent =
        "Image mode: one image at a time, at least 45 seconds apart. Free images carry a small logo.";
    } else if (settings.webMode) {
      composerInput.placeholder = "Ask anything — I will search the web first...";
      composerNote.textContent = "Web mode: answers use live search results and show sources. AI can make mistakes.";
    } else {
      composerInput.placeholder = "Message your AI...";
      composerNote.textContent = "AI can make mistakes. Check important info.";
    }
  }

  function setWebMode(on) {
    settings.webMode = on;
    if (on) settings.imageMode = false;
    saveSettings();
    refreshModes();
  }

  function setImageMode(on) {
    settings.imageMode = on;
    if (on) settings.webMode = false;
    saveSettings();
    refreshModes();
  }

  webModeBtn.addEventListener("click", function () {
    setWebMode(!settings.webMode);
    composerInput.focus();
  });

  imageModeBtn.addEventListener("click", function () {
    setImageMode(!settings.imageMode);
    composerInput.focus();
  });

  // ---------- Composer ----------

  function autoResizeTextarea() {
    composerInput.style.height = "auto";
    var max = 200;
    composerInput.style.height = Math.min(composerInput.scrollHeight, max) + "px";
  }

  sendBtn.addEventListener("click", function () {
    var text = composerInput.value;
    composerInput.value = "";
    autoResizeTextarea();
    composerInput.focus();
    sendMessage(text);
  });

  stopBtn.addEventListener("click", stopGeneration);

  composerInput.addEventListener("input", autoResizeTextarea);

  composerInput.addEventListener("keydown", function (e) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendBtn.click();
    }
  });

  regenerateBtn.addEventListener("click", regenerate);

  suggestionChips.addEventListener("click", function (e) {
    var chip = e.target.closest(".chip");
    if (!chip) return;
    var mode = chip.getAttribute("data-mode");
    if (mode === "web") setWebMode(true);
    else if (mode === "image") setImageMode(true);
    else if (mode === "chat") {
      setWebMode(false);
      setImageMode(false);
    }
    sendMessage(chip.getAttribute("data-prompt") || chip.textContent);
  });

  // ---------- Sidebar / mobile ----------

  function openSidebarMobile() {
    sidebar.classList.add("open");
    sidebarOverlay.classList.add("visible");
  }

  function closeSidebarMobile() {
    sidebar.classList.remove("open");
    sidebarOverlay.classList.remove("visible");
  }

  menuBtn.addEventListener("click", openSidebarMobile);
  closeSidebarBtn.addEventListener("click", closeSidebarMobile);
  sidebarOverlay.addEventListener("click", closeSidebarMobile);

  newChatBtn.addEventListener("click", function () {
    createChat();
    composerInput.focus();
    closeSidebarMobile();
  });

  searchInput.addEventListener("input", renderChatList);

  // ---------- Model picker ----------

  modelSelect.addEventListener("change", function () {
    if (TIERS[modelSelect.value]) settings.tier = modelSelect.value;
    saveSettings();
  });

  // ---------- First-run setup ----------

  setupStartBtn.addEventListener("click", function () {
    saveSettings();
    setupScreen.hidden = true;
    updateProviderStatus();
    checkBackend();
    composerInput.focus();
  });


  // ---------- Memory (remembered facts, stored on this device) ----------

  var MEMORY_KEY = "infoai-memory";

  function loadMemories() {
    try {
      var parsed = JSON.parse(localStorage.getItem(MEMORY_KEY) || "[]");
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(function (m) {
        return typeof m === "string" && m.trim();
      }).slice(0, 30);
    } catch (e) {
      return [];
    }
  }

  function saveMemories(list) {
    try {
      localStorage.setItem(MEMORY_KEY, JSON.stringify(list.slice(0, 30)));
    } catch (e) {
      // Storage unavailable; memory just will not persist.
    }
  }

  function addMemory(fact) {
    fact = (fact || "").trim().slice(0, 200);
    if (!fact) return false;
    var list = loadMemories();
    var exists = list.some(function (m) {
      return m.toLowerCase() === fact.toLowerCase();
    });
    if (exists) return false;
    list.push(fact);
    saveMemories(list);
    return true;
  }

  // Pick up obvious facts the user states about themselves, so memory
  // works without any extra setup. Anything can be removed in Settings.
  function rememberFromMessage(text) {
    if (!settings.memoryOn || !text) return;
    var t = text.trim();
    var patterns = [
      /^(?:please\s+)?remember(?:\s+that)?\s*[:,-]?\s+(.{3,160})$/i,
      /^yaad\s+rakh(?:na)?\s*[:,-]?\s+(.{3,160})$/i,
      /^mera\s+naam\s+([A-Za-z][A-Za-z ]{0,30}?)\s+(?:hai|h)\b/i,
      /^my\s+name\s+is\s+([A-Za-z][A-Za-z ]{0,30})\b/i,
      /^mujhe\s+(.{2,60}?)\s+(?:bahut\s+)?pasand\s+(?:hai|h)\b/i,
      /^i\s+(?:really\s+)?(?:like|love)\s+(.{2,60})$/i,
      /^main\s+(.{2,60}?)\s+(?:mein|me)\s+rehta\s+(?:hoon|hu)\b/i,
      /^i\s+live\s+in\s+(.{2,60})$/i
    ];
    for (var i = 0; i < patterns.length; i++) {
      var m = t.match(patterns[i]);
      if (m && m[1]) {
        var fact = m[1].trim().replace(/[.!]+$/, "");
        if (i === 2 || i === 3) {
          fact = "The user's name is " + fact;
          if (!settings.userName) {
            settings.userName = m[1].trim();
            saveSettings();
            applyNameGreeting();
          }
        } else if (i === 4 || i === 5) {
          fact = "The user likes " + fact;
        } else if (i === 6 || i === 7) {
          fact = "The user lives in " + fact;
        }
        addMemory(fact);
        return;
      }
    }
  }

  function applyNameGreeting() {
    if (!emptyTagline) return;
    emptyTagline.textContent = settings.userName
      ? "Hello, " + settings.userName +
        " — ask anything: chat, code, web search, images, photos and files. In your language."
      : "Ask anything — chat, code, web search, images, photos and files. In your language.";
  }

  // ---------- Share link (whole chat inside the URL, no server) ----------

  function encodeShare(chat) {
    var data = {
      t: chat.title,
      m: chat.messages
        .filter(function (m) { return !m.image && (m.content || "").trim(); })
        .map(function (m) { return [m.role === "user" ? "u" : "a", m.content]; })
    };
    var json = JSON.stringify(data);
    var b64 = btoa(unescape(encodeURIComponent(json)));
    return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function decodeShare(code) {
    var b64 = code.replace(/-/g, "+").replace(/_/g, "/");
    while (b64.length % 4) b64 += "=";
    var json = decodeURIComponent(escape(atob(b64)));
    var data = JSON.parse(json);
    if (!data || !Array.isArray(data.m)) return null;
    return {
      id: "shared-" + Date.now().toString(36),
      title: typeof data.t === "string" ? data.t.slice(0, 80) : "Shared chat",
      messages: data.m
        .filter(function (p) {
          return Array.isArray(p) && typeof p[1] === "string" && p[1].trim();
        })
        .map(function (p) {
          return { role: p[0] === "u" ? "user" : "assistant", content: p[1] };
        })
    };
  }

  shareLinkBtn.addEventListener("click", function () {
    var chat = getActiveChat();
    if (!chat || chat.messages.length === 0) {
      showError("Nothing to share yet — send a message first.");
      return;
    }
    var link = location.origin + location.pathname + "#c=" + encodeShare(chat);
    if (link.length > 8000) {
      showError(
        "This chat is too long for a share link. Use the download button instead."
      );
      return;
    }
    var done = function () {
      transientNote = "Share link copied — send it to anyone, they can read this chat.";
      renderMessages();
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(link).then(done, function () {
        window.prompt("Copy your share link:", link);
      });
    } else {
      window.prompt("Copy your share link:", link);
    }
  });

  // A shared link opens as a read-only copy in memory; it is never added
  // to the visitor's own history unless they keep chatting in it.
  function openSharedChatIfPresent() {
    var match = location.hash.match(/#c=([A-Za-z0-9_-]+)/);
    if (!match) return false;
    try {
      var shared = decodeShare(match[1]);
      if (!shared || shared.messages.length === 0) return false;
      incognitoChat = shared;
      activeChatId = shared.id;
      transientNote =
        "You are viewing a shared chat. Send a message to continue it as your own.";
      return true;
    } catch (e) {
      return false;
    }
  }

  // ---------- Backup and restore (all chats in one file) ----------

  backupBtn.addEventListener("click", function () {
    var data = {
      app: "InfoAI",
      version: 1,
      exportedAt: new Date().toISOString(),
      chats: chats,
      settings: settings,
      memories: loadMemories()
    };
    var blob = new Blob([JSON.stringify(data, null, 2)], {
      type: "application/json"
    });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = "infoai-backup.json";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  });

  restoreBtn.addEventListener("click", function () {
    restoreInput.click();
  });

  restoreInput.addEventListener("change", function () {
    var file = restoreInput.files && restoreInput.files[0];
    restoreInput.value = "";
    if (!file) return;
    file.text().then(function (text) {
      var data;
      try {
        data = JSON.parse(text);
      } catch (e) {
        showError("That file is not a valid InfoAI backup.");
        return;
      }
      if (!data || data.app !== "InfoAI" || !Array.isArray(data.chats)) {
        showError("That file is not a valid InfoAI backup.");
        return;
      }
      var known = {};
      chats.forEach(function (c) { known[c.id] = true; });
      var added = 0;
      data.chats.forEach(function (c) {
        if (c && c.id && Array.isArray(c.messages) && !known[c.id]) {
          chats.push(c);
          added++;
        }
      });
      if (Array.isArray(data.memories)) {
        data.memories.forEach(function (m) { addMemory(m); });
      }
      if (data.settings && typeof data.settings.userName === "string" &&
          !settings.userName) {
        settings.userName = data.settings.userName.slice(0, 40);
        saveSettings();
        applyNameGreeting();
      }
      saveChats();
      renderChatList();
      closeSettings();
      transientNote =
        "Backup restored: " + added + " chat" + (added === 1 ? "" : "s") +
        " added.";
      renderMessages();
    }).catch(function () {
      showError("Could not read that backup file.");
    });
  });

  // ---------- Settings ----------

  function renderMemoryList() {
    memoryList.innerHTML = "";
    var list = loadMemories();
    if (list.length === 0) {
      var empty = document.createElement("p");
      empty.className = "settings-note";
      empty.textContent =
        "Nothing remembered yet. Tell InfoAI things like \"mera naam Aman hai\" or add one here.";
      memoryList.appendChild(empty);
      return;
    }
    list.forEach(function (fact, index) {
      var row = document.createElement("div");
      row.className = "memory-row";
      var label = document.createElement("span");
      label.textContent = fact;
      var del = document.createElement("button");
      del.type = "button";
      del.className = "memory-del";
      del.textContent = "Remove";
      del.addEventListener("click", function () {
        var current = loadMemories();
        current.splice(index, 1);
        saveMemories(current);
        renderMemoryList();
      });
      row.appendChild(label);
      row.appendChild(del);
      memoryList.appendChild(row);
    });
  }

  memoryAddBtn.addEventListener("click", function () {
    if (addMemory(memoryInput.value)) {
      memoryInput.value = "";
      renderMemoryList();
    }
  });

  memoryInput.addEventListener("keydown", function (e) {
    if (e.key === "Enter") {
      e.preventDefault();
      memoryAddBtn.click();
    }
  });

  function renderSettingsDetails() {
    if (!settingsDetails) return;
    var tier = TIERS[settings.tier] || TIERS[DEFAULT_TIER];
    var backend = (backendStatusEl.textContent || "").replace(/^Backend:\s*/, "");
    var rows = [
      ["App", "InfoAI"],
      ["Developed by", "ZINX"],
      ["Model", tier.label],
      ["Backend", backend || "not checked yet"],
      ["Your name", settings.userName || "not set"],
      ["Memory", settings.memoryOn ? "On (" + loadMemories().length + " saved)" : "Off"],
      ["Saved chats", String(chats.length)],
      ["Personality", settings.personality],
      ["Theme", settings.theme === "light" ? "Light" : "Dark"]
    ];
    settingsDetails.innerHTML = "";
    rows.forEach(function (row) {
      var div = document.createElement("div");
      div.className = "detail-row";
      var label = document.createElement("span");
      label.className = "detail-label";
      label.textContent = row[0];
      var value = document.createElement("span");
      value.className = "detail-value";
      value.textContent = row[1];
      div.appendChild(label);
      div.appendChild(value);
      settingsDetails.appendChild(div);
    });
  }

  function openSettings() {
    settingSystemPrompt.value = settings.systemPrompt;
    settingUserName.value = settings.userName || "";
    memoryToggle.checked = settings.memoryOn !== false;
    renderMemoryList();
    renderSettingsDetails();
    settingsModal.hidden = false;
  }

  function closeSettings() {
    settingsModal.hidden = true;
  }

  settingsBtn.addEventListener("click", openSettings);
  cancelSettingsBtn.addEventListener("click", closeSettings);
  settingsModal.addEventListener("click", function (e) {
    if (e.target === settingsModal) closeSettings();
  });

  saveSettingsBtn.addEventListener("click", function () {
    settings.systemPrompt = settingSystemPrompt.value.trim() || DEFAULT_SYSTEM_PROMPT;
    settings.userName = settingUserName.value.trim().slice(0, 40);
    settings.memoryOn = memoryToggle.checked;
    saveSettings();
    applyNameGreeting();
    closeSettings();
  });

  // ---------- Theme (light / dark) ----------

  function applyTheme() {
    if (settings.theme === "light") {
      document.documentElement.setAttribute("data-theme", "light");
    } else {
      document.documentElement.removeAttribute("data-theme");
    }
  }

  themeBtn.addEventListener("click", function () {
    settings.theme = settings.theme === "light" ? "dark" : "light";
    saveSettings();
    applyTheme();
  });

  // ---------- Personality ----------

  personalitySelect.addEventListener("change", function () {
    if (PERSONALITIES[personalitySelect.value] !== undefined) {
      settings.personality = personalitySelect.value;
      saveSettings();
    }
  });

  // ---------- Incognito chat ----------

  function enterIncognito() {
    chatBeforeIncognito = activeChatId;
    incognitoChat = {
      id: "incognito-" + Date.now().toString(36),
      title: "Incognito chat",
      createdAt: Date.now(),
      messages: []
    };
    activeChatId = incognitoChat.id;
    chatError = null;
    transientNote = null;
    renderChatList();
    renderMessages();
    closeSidebarMobile();
    composerInput.focus();
  }

  // Leaves incognito and throws the chat away. When restore is true the
  // chat that was open before incognito comes back.
  function exitIncognito(restore) {
    if (!incognitoChat) return;
    var wasActive = activeChatId === incognitoChat.id;
    incognitoChat = null;
    if (wasActive && restore) {
      activeChatId = chatBeforeIncognito;
      if (activeChatId && !getActiveChat()) {
        activeChatId = chats.length > 0 ? chats[0].id : null;
      }
      chatError = null;
      transientNote = null;
      renderChatList();
      renderMessages();
    }
    chatBeforeIncognito = null;
  }

  incognitoBtn.addEventListener("click", function () {
    if (isIncognito()) {
      exitIncognito(true);
    } else {
      enterIncognito();
    }
  });

  // ---------- Export / share chat ----------

  function chatAsText(chat) {
    var lines = ["InfoAI chat — " + chat.title, ""];
    chat.messages.forEach(function (m) {
      if (m.waiting) return;
      if (m.role === "user") {
        lines.push("You: " + (m.content || ""));
        if (m.attachment) {
          lines.push("[Attached: " + (m.attachment.name || m.attachment.kind) + "]");
        }
      } else if (m.image) {
        lines.push("InfoAI: [Generated image: " + (m.imagePrompt || "") + "]");
      } else if (m.content) {
        lines.push("InfoAI: " + m.content);
      }
      lines.push("");
    });
    lines.push("— Shared from InfoAI, developed by ZINX");
    return lines.join("\n");
  }

  exportBtn.addEventListener("click", function () {
    var chat = getActiveChat();
    if (!chat || chat.messages.length === 0) {
      showError("Nothing to export yet — send a message first.");
      return;
    }
    var text = chatAsText(chat);
    if (navigator.share) {
      navigator
        .share({ title: "InfoAI chat — " + chat.title, text: text })
        .catch(function () {
          // User cancelled the share sheet; nothing to do.
        });
      return;
    }
    var blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = "infoai-chat.txt";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 2000);
  });

  // ---------- Prompt library ----------

  var PROMPT_LIBRARY = [
    { cat: "Study", title: "Explain simply", text: "Explain [topic] in very simple words, like I am 10 years old, with one real-life example." },
    { cat: "Study", title: "Exam notes", text: "Make short exam-ready notes on [topic]: key points, formulas/definitions, and 5 likely questions with answers." },
    { cat: "Writing", title: "Resume builder", text: "Help me write a professional resume. Ask me about my education, skills and experience one by one, then write the resume." },
    { cat: "Writing", title: "Essay writer", text: "Write a 300-word essay on [topic] with introduction, main points and conclusion." },
    { cat: "Writing", title: "Shayari", text: "Ek khoobsurat si shayari likho [topic] par, Roman Hindi mein." },
    { cat: "Business", title: "Business ideas", text: "Give me 5 small business ideas I can start in India with under Rs 50,000, with cost and first steps for each." },
    { cat: "Business", title: "Instagram caption", text: "Write 5 catchy Instagram captions in Hinglish for a photo of [describe photo], with hashtags." },
    { cat: "Code", title: "Build a website", text: "Write a complete single-file HTML page for [describe the page]. Make it look modern and professional." },
    { cat: "Code", title: "Fix my code", text: "Find the bug in this code and fix it, then explain the mistake in simple words:\n\n[paste your code here]" },
    { cat: "Daily life", title: "Meal plan", text: "Make a simple 7-day Indian meal plan for [goal: weight loss / muscle gain / budget], with a grocery list." },
    { cat: "Daily life", title: "Trip planner", text: "Plan a [days]-day trip to [place] on a budget of Rs [amount]: where to stay, what to see, and daily plan." },
    { cat: "Fun", title: "Story time", text: "Ek chhoti si mazedaar kahani sunao jisme ek [character] ho, aur end mein ek seekh (moral) ho." }
  ];

  function buildPromptGrid() {
    promptGrid.innerHTML = "";
    PROMPT_LIBRARY.forEach(function (p) {
      var card = document.createElement("button");
      card.type = "button";
      card.className = "prompt-card";
      var cat = document.createElement("span");
      cat.className = "prompt-cat";
      cat.textContent = p.cat;
      card.appendChild(cat);
      var title = document.createElement("strong");
      title.textContent = p.title;
      card.appendChild(title);
      card.appendChild(document.createTextNode(p.text));
      card.addEventListener("click", function () {
        promptsModal.hidden = true;
        composerInput.value = p.text;
        autoResizeTextarea();
        composerInput.focus();
        closeSidebarMobile();
      });
      promptGrid.appendChild(card);
    });
  }

  promptsBtn.addEventListener("click", function () {
    promptsModal.hidden = false;
  });
  promptsCloseBtn.addEventListener("click", function () {
    promptsModal.hidden = true;
  });
  promptsModal.addEventListener("click", function (e) {
    if (e.target === promptsModal) promptsModal.hidden = true;
  });

  // ---------- Voice input (speak your message) ----------

  var SpeechRecognitionCtor = window.SpeechRecognition || window.webkitSpeechRecognition;
  var recognition = null;
  var recognizing = false;

  if (!SpeechRecognitionCtor) {
    micBtn.hidden = true;
  } else {
    micBtn.addEventListener("click", function () {
      if (recognizing && recognition) {
        recognition.stop();
        return;
      }
      recognition = new SpeechRecognitionCtor();
      recognition.lang = "hi-IN";
      recognition.interimResults = true;
      recognition.continuous = false;
      var baseText = composerInput.value ? composerInput.value.replace(/\s+$/, "") + " " : "";
      recognition.onresult = function (event) {
        var transcript = "";
        for (var i = 0; i < event.results.length; i++) {
          transcript += event.results[i][0].transcript;
        }
        composerInput.value = baseText + transcript;
        autoResizeTextarea();
      };
      recognition.onend = function () {
        recognizing = false;
        micBtn.classList.remove("recording");
        composerInput.focus();
      };
      recognition.onerror = function () {
        recognizing = false;
        micBtn.classList.remove("recording");
      };
      try {
        recognition.start();
        recognizing = true;
        micBtn.classList.add("recording");
      } catch (e) {
        recognizing = false;
        micBtn.classList.remove("recording");
      }
    });
  }

  // ---------- Spoken replies (listen button) ----------

  var speakingBtn = null;

  function toggleSpeak(text, btn) {
    if (!("speechSynthesis" in window)) return;
    if (window.speechSynthesis.speaking) {
      window.speechSynthesis.cancel();
      if (speakingBtn) speakingBtn.classList.remove("speaking");
      var wasThis = speakingBtn === btn;
      speakingBtn = null;
      if (wasThis) return;
    }
    var clean = (text || "")
      .replace(/```[\s\S]*?```/g, " code block. ")
      .replace(/[#>*_`|]/g, "")
      .replace(/\[(.*?)\]\(.*?\)/g, "$1")
      .trim();
    if (!clean) return;
    var utterance = new SpeechSynthesisUtterance(clean.slice(0, 1200));
    // Devanagari text gets a Hindi voice; Roman text gets Indian English.
    utterance.lang = /[ऀ-ॿ]/.test(clean) ? "hi-IN" : "en-IN";
    utterance.rate = 1;
    utterance.onend = function () {
      btn.classList.remove("speaking");
      if (speakingBtn === btn) speakingBtn = null;
    };
    utterance.onerror = utterance.onend;
    speakingBtn = btn;
    btn.classList.add("speaking");
    window.speechSynthesis.speak(utterance);
  }

  // ---------- Attachments (photo / file) ----------

  var MAX_FILE_TEXT_CHARS = 24000;

  function renderAttachmentPreview() {
    attachmentPreview.innerHTML = "";
    if (!pendingAttachment) {
      attachmentPreview.hidden = true;
      return;
    }
    attachmentPreview.hidden = false;
    var chip = document.createElement("div");
    chip.className = "attachment-chip";
    if (pendingAttachment.kind === "image" && pendingAttachment.dataUrl) {
      var img = document.createElement("img");
      img.src = pendingAttachment.dataUrl;
      img.alt = pendingAttachment.name || "Attached photo";
      chip.appendChild(img);
    }
    var name = document.createElement("span");
    name.className = "attachment-name";
    name.textContent = pendingAttachment.name || "Attachment";
    chip.appendChild(name);
    var remove = document.createElement("button");
    remove.type = "button";
    remove.className = "attachment-remove";
    remove.setAttribute("aria-label", "Remove attachment");
    remove.innerHTML =
      '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>';
    remove.addEventListener("click", function () {
      pendingAttachment = null;
      renderAttachmentPreview();
    });
    chip.appendChild(remove);
    attachmentPreview.appendChild(chip);
  }

  // Downscale photos before sending: faster uploads, smaller storage.
  function readImageAttachment(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        URL.revokeObjectURL(url);
        var maxSide = 1024;
        var scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        var canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        var ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve({
          kind: "image",
          name: file.name,
          dataUrl: canvas.toDataURL("image/jpeg", 0.78)
        });
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error("Could not read that photo."));
      };
      img.src = url;
    });
  }

  function readTextAttachment(file) {
    return file.text().then(function (text) {
      return {
        kind: "file",
        name: file.name,
        text: text.slice(0, MAX_FILE_TEXT_CHARS)
      };
    });
  }

  // PDF text extraction with pdf.js (loaded from CDN in index.html).
  function readPdfAttachment(file) {
    if (!window.pdfjsLib) {
      return Promise.reject(new Error("PDF reader could not load. Check your internet and try again."));
    }
    window.pdfjsLib.GlobalWorkerOptions.workerSrc =
      "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
    return file.arrayBuffer().then(function (buffer) {
      return window.pdfjsLib.getDocument({ data: buffer }).promise;
    }).then(function (pdf) {
      var pages = Math.min(pdf.numPages, 30);
      var chain = Promise.resolve("");
      var collect = function (pageNo) {
        return function (acc) {
          if (acc.length >= MAX_FILE_TEXT_CHARS) return acc;
          return pdf.getPage(pageNo).then(function (page) {
            return page.getTextContent();
          }).then(function (content) {
            var pageText = content.items
              .map(function (item) {
                return item.str;
              })
              .join(" ");
            return acc + pageText + "\n";
          });
        };
      };
      for (var p = 1; p <= pages; p++) {
        chain = chain.then(collect(p));
      }
      return chain.then(function (text) {
        if (!text.trim()) {
          throw new Error("No readable text found in that PDF (it may be scanned images).");
        }
        return {
          kind: "file",
          name: file.name,
          text: text.slice(0, MAX_FILE_TEXT_CHARS)
        };
      });
    });
  }

  attachBtn.addEventListener("click", function () {
    fileInput.click();
  });

  fileInput.addEventListener("change", function () {
    var file = fileInput.files && fileInput.files[0];
    fileInput.value = "";
    if (!file) return;
    var work;
    if (file.type && file.type.indexOf("image/") === 0) {
      work = readImageAttachment(file);
    } else if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) {
      work = readPdfAttachment(file);
    } else {
      work = readTextAttachment(file);
    }
    work.then(
      function (attachment) {
        pendingAttachment = attachment;
        renderAttachmentPreview();
        composerInput.focus();
      },
      function (err) {
        showError(err && err.message ? err.message : "Could not read that file.");
      }
    );
  });

  // ---------- Install as app (PWA) ----------

  if ("serviceWorker" in navigator && /^https?:$/.test(window.location.protocol)) {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("sw.js").catch(function () {
        // Offline support is a bonus; the app works without it.
      });
    });
  }

  // ---------- Init ----------

  // Drop any placeholder left behind by a reload during a Pollinations
  // cooldown wait: its send never happened, so it must not sit there
  // pretending to wait forever.
  var droppedStaleWait = false;
  chats.forEach(function (c) {
    var kept = c.messages.filter(function (m) {
      if (m.waiting) {
        droppedStaleWait = true;
        return false;
      }
      return true;
    });
    if (kept.length !== c.messages.length) c.messages = kept;
    // A reload loses the in-memory send queue, so a message still marked
    // queued never got sent; keep it visible as a normal user message.
    c.messages.forEach(function (m) {
      if (m.queued) {
        delete m.queued;
        droppedStaleWait = true;
      }
    });
  });
  if (droppedStaleWait) saveChats();

  // Restore the last open chat if it still exists.
  if (activeChatId && !getActiveChat()) {
    activeChatId = chats.length > 0 ? chats[0].id : null;
    saveActiveChatId();
  }


  // ---------- Share a reply as a photo card ----------

  function shareReplyCard(text) {
    var clean = (text || "")
      .replace(/```[\s\S]*?```/g, "")
      .replace(/[#>*_`|]/g, "")
      .replace(/\[(.*?)\]\(.*?\)/g, "$1")
      .trim();
    if (!clean) return;
    if (clean.length > 700) clean = clean.slice(0, 700).trim() + "...";

    var W = 1080;
    var H = 1350;
    var canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    var ctx = canvas.getContext("2d");

    var bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, "#0b1226");
    bg.addColorStop(0.55, "#101d3d");
    bg.addColorStop(1, "#1b1040");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    function glow(x, y, r, color) {
      var g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, color);
      g.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = g;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }
    glow(180, 160, 420, "rgba(45,212,191,0.28)");
    glow(940, 320, 460, "rgba(59,130,246,0.30)");
    glow(820, 1220, 480, "rgba(139,92,246,0.30)");

    ctx.textAlign = "left";
    ctx.fillStyle = "#ffffff";
    ctx.font = "700 54px Sora, Inter, sans-serif";
    ctx.fillText("InfoAI", 72, 130);

    ctx.font = "400 40px Inter, sans-serif";
    ctx.fillStyle = "rgba(240,246,255,0.96)";
    var maxWidth = W - 144;
    var words = clean.split(/\s+/);
    var lines = [];
    var line = "";
    words.forEach(function (word) {
      var test = line ? line + " " + word : word;
      if (ctx.measureText(test).width > maxWidth && line) {
        lines.push(line);
        line = word;
      } else {
        line = test;
      }
    });
    if (line) lines.push(line);
    var y = 250;
    lines.slice(0, 17).forEach(function (l) {
      ctx.fillText(l, 72, y);
      y += 58;
    });

    ctx.font = "500 34px Inter, sans-serif";
    ctx.fillStyle = "rgba(200,216,245,0.85)";
    ctx.fillText("Developed by ZINX", 72, H - 72);

    canvas.toBlob(function (blob) {
      if (!blob) return;
      var file = new File([blob], "infoai-card.png", { type: "image/png" });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        navigator.share({ files: [file], title: "InfoAI" }).catch(function () {});
      } else {
        var a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = "infoai-card.png";
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
      }
    }, "image/png");
  }

  // ---------- Voice talk mode ----------

  var talkActive = false;
  var talkListening = false;
  var talkRecognition = null;
  var talkWatcher = null;
  var talkWaitingReply = false;

  function talkSetState(state, status, text) {
    talkOrb.className = "talk-orb" + (state ? " " + state : "");
    if (status) talkStatus.textContent = status;
    if (text !== undefined) talkText.textContent = text;
  }

  function talkSpeak(text) {
    var clean = (text || "")
      .replace(/```[\s\S]*?```/g, " code block. ")
      .replace(/[#>*_`|]/g, "")
      .replace(/\[(.*?)\]\(.*?\)/g, "$1")
      .trim();
    if (!clean || !("speechSynthesis" in window)) {
      talkListen();
      return;
    }
    talkSetState("speaking", "InfoAI is speaking...", clean);
    var utterance = new SpeechSynthesisUtterance(clean.slice(0, 1200));
    utterance.lang = /[ऀ-ॿ]/.test(clean) ? "hi-IN" : "en-IN";
    utterance.rate = 1;
    utterance.onend = function () {
      if (talkActive) talkListen();
    };
    utterance.onerror = utterance.onend;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
  }

  var talkRecorder = null;
  var talkChunks = [];
  var talkStream = null;

  function talkStopStream() {
    if (talkStream) {
      talkStream.getTracks().forEach(function (t) { t.stop(); });
      talkStream = null;
    }
  }

  // Voice talk records with the microphone and transcribes through the
  // owner's own server, because built-in browser speech recognition
  // fails on many phones. Tap the orb to start, tap again to send.
  function talkListen() {
    if (!talkActive) return;
    if (!navigator.mediaDevices || !window.MediaRecorder) {
      talkListenBrowser();
      return;
    }
    talkSetState("listening", "Starting microphone...", "");
    navigator.mediaDevices
      .getUserMedia({ audio: true })
      .then(function (stream) {
        if (!talkActive) {
          stream.getTracks().forEach(function (t) { t.stop(); });
          return;
        }
        talkStream = stream;
        talkChunks = [];
        talkRecorder = new MediaRecorder(stream);
        talkRecorder.ondataavailable = function (e) {
          if (e.data && e.data.size) talkChunks.push(e.data);
        };
        talkRecorder.onstop = function () {
          talkListening = false;
          talkStopStream();
          var blob = new Blob(talkChunks, {
            type: talkRecorder.mimeType || "audio/webm"
          });
          talkChunks = [];
          if (!talkActive) return;
          if (blob.size < 1500) {
            talkSetState("", "That was too short. Tap the orb and speak.", "");
            return;
          }
          talkSetState("thinking", "Listening to your words...", "");
          fetch(PROXY_URL + "/api/transcribe", {
            method: "POST",
            headers: { "Content-Type": blob.type || "audio/webm" },
            body: blob
          })
            .then(function (res) {
              return res.json().then(function (data) {
                return { ok: res.ok, data: data };
              });
            })
            .then(function (r) {
              if (!talkActive) return;
              var spoken = r.ok && r.data && r.data.text;
              if (!spoken) {
                talkSetState(
                  "",
                  (r.data && r.data.error) ||
                    "Could not hear that. Tap the orb and speak again.",
                  ""
                );
                return;
              }
              talkSetState("thinking", "Thinking...", spoken);
              talkWaitingReply = true;
              talkWaitStartedAt = Date.now();
              talkRetried = false;
              sendMessage(spoken);
            })
            .catch(function () {
              if (talkActive) {
                talkSetState(
                  "",
                  "Voice service could not be reached. Tap the orb to try again.",
                  ""
                );
              }
            });
        };
        talkRecorder.start();
        talkListening = true;
        talkSetState(
          "listening",
          "Recording... speak, then tap the orb to send",
          ""
        );
      })
      .catch(function () {
        talkSetState(
          "",
          "Microphone is blocked. Allow microphone permission for this site in your browser, then tap the orb.",
          ""
        );
      });
  }

  function talkListenBrowser() {

    if (!talkActive) return;
    if (!SpeechRecognitionCtor) {
      talkSetState("", "Voice is not supported in this browser.", "");
      return;
    }
    talkSetState(
      "listening",
      "Listening... speak, then tap the orb to send",
      ""
    );
    talkRecognition = new SpeechRecognitionCtor();
    talkRecognition.lang = "hi-IN";
    talkRecognition.interimResults = true;
    talkRecognition.continuous = true;
    talkListening = true;
    var finalText = "";
    var interimText = "";
    var talkError = "";
    var silenceTimer = null;
    talkRecognition.onresult = function (event) {
      interimText = "";
      for (var i = 0; i < event.results.length; i++) {
        if (event.results[i].isFinal) {
          finalText += event.results[i][0].transcript;
        } else {
          interimText += event.results[i][0].transcript;
        }
      }
      talkText.textContent = (finalText + interimText).trim();
      // Finished a sentence and paused: send it on its own.
      if (silenceTimer) clearTimeout(silenceTimer);
      if (finalText.trim()) {
        silenceTimer = setTimeout(function () {
          if (talkRecognition) {
            try { talkRecognition.stop(); } catch (e) {}
          }
        }, 1600);
      }
    };
    talkRecognition.onerror = function (event) {
      talkError = (event && event.error) || "";
    };
    talkRecognition.onend = function () {
      talkListening = false;
      if (silenceTimer) clearTimeout(silenceTimer);
      if (!talkActive) return;
      var spoken = (finalText + interimText).trim();
      if (!spoken) {
        if (talkError === "not-allowed" || talkError === "service-not-allowed") {
          talkSetState(
            "",
            "Microphone is blocked. Allow microphone permission for this site in your browser, then tap the orb.",
            ""
          );
        } else if (talkError === "network") {
          talkSetState(
            "",
            "Voice needs internet. Check your connection, then tap the orb.",
            ""
          );
        } else if (talkError === "no-speech") {
          talkSetState("", "I could not hear you. Tap the orb and speak.", "");
        } else if (talkError === "audio-capture") {
          talkSetState("", "No microphone found on this device.", "");
        } else {
          talkSetState("", "Tap the orb and speak.", "");
        }
        return;
      }
      talkSetState("thinking", "Thinking...", spoken);
      talkWaitingReply = true;
      sendMessage(spoken);
    };
    try {
      talkRecognition.start();
    } catch (e) {
      talkSetState("", "Tap the orb to speak.", "");
    }
  }

  var talkLastSeen = "";
  var talkStableSince = 0;
  var talkWaitStartedAt = 0;
  var talkRetried = false;

  function talkWatchReply() {
    if (!talkActive || !talkWaitingReply) return;
    // Never sit on "Thinking..." forever: if nothing arrives, reset
    // the stuck send and try once more, then say so honestly.
    if (talkWaitStartedAt && Date.now() - talkWaitStartedAt > 30000) {
      var stuckChat = getActiveChat();
      var lastUser = null;
      var hasReply = false;
      if (stuckChat) {
        for (var k = stuckChat.messages.length - 1; k >= 0; k--) {
          if (stuckChat.messages[k].role === "assistant" && stuckChat.messages[k].content) {
            hasReply = true;
            break;
          }
          if (stuckChat.messages[k].role === "user") {
            lastUser = stuckChat.messages[k];
            break;
          }
        }
      }
      if (!hasReply && lastUser && !talkRetried) {
        talkRetried = true;
        talkWaitStartedAt = Date.now();
        stopGeneration();
        talkSetState("thinking", "That took too long — trying again...", lastUser.content);
        setTimeout(function () {
          if (talkActive && talkWaitingReply) sendMessage(lastUser.content);
        }, 600);
        return;
      }
      if (!hasReply && talkRetried) {
        talkWaitingReply = false;
        talkSetState("", "Reply is not coming right now. Tap the orb and try again.", "");
        return;
      }
    }
    var chat = getActiveChat();
    if (!chat) return;
    for (var i = chat.messages.length - 1; i >= 0; i--) {
      var m = chat.messages[i];
      if (m.role === "assistant" && m.content) {
        if (m.content !== talkLastSeen) {
          talkLastSeen = m.content;
          talkStableSince = Date.now();
          return;
        }
        // Speak when streaming finished, or when the text has been
        // stable for a moment even if the stream is still open.
        if (!isStreaming || Date.now() - talkStableSince > 2500) {
          talkWaitingReply = false;
          talkLastSeen = "";
          talkSpeak(m.content);
        }
        return;
      }
      if (m.role === "user") return;
    }
  }

  function openTalk() {
    if ("speechSynthesis" in window) {
      var unlock = new SpeechSynthesisUtterance("");
      unlock.volume = 0;
      window.speechSynthesis.speak(unlock);
    }
    talkActive = true;
    talkScreen.hidden = false;
    talkWatcher = setInterval(talkWatchReply, 400);
    talkListen();
  }

  function closeTalk() {
    talkActive = false;
    talkWaitingReply = false;
    talkScreen.hidden = true;
    if (talkWatcher) clearInterval(talkWatcher);
    talkWatcher = null;
    if (talkRecognition) {
      try { talkRecognition.stop(); } catch (e) {}
      talkRecognition = null;
    }
    if (talkRecorder && talkRecorder.state === "recording") {
      try { talkRecorder.stop(); } catch (e) {}
    }
    talkRecorder = null;
    talkListening = false;
    talkStopStream();
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  }

  if (talkModeBtn) {
    if (!SpeechRecognitionCtor && !window.MediaRecorder) talkModeBtn.hidden = true;
    else talkModeBtn.addEventListener("click", openTalk);
  }
  if (talkCloseBtn) talkCloseBtn.addEventListener("click", closeTalk);
  if (talkOrb) {
    talkOrb.addEventListener("click", function () {
      if (!talkActive || isStreaming) return;
      if (talkListening) {
        // Tap while listening = "I am done, send it".
        if (talkRecorder && talkRecorder.state === "recording") {
          talkRecorder.stop();
        } else if (talkRecognition) {
          try { talkRecognition.stop(); } catch (e) {}
        }
        return;
      }
      if ("speechSynthesis" in window) window.speechSynthesis.cancel();
      talkListen();
    });
  }

  // ---------- Account sync (optional) ----------
  // Fill these two values after creating the free database project
  // (see the setup steps). Until then this section stays quiet and
  // chats live only in this browser, exactly as before.
  // The anon key is safe to publish: row-level security in the
  // database keeps every user's chats private to their own account.
  var SUPABASE_URL = "";
  var SUPABASE_ANON_KEY = "";
  var ACCOUNT_KEY = "infoai-account-v1";
  var accountSession = null;
  try {
    accountSession = JSON.parse(localStorage.getItem(ACCOUNT_KEY) || "null");
  } catch (e) {
    accountSession = null;
  }
  var syncTimer = null;

  function accountConfigured() {
    return !!(SUPABASE_URL && SUPABASE_ANON_KEY);
  }

  function accountHeaders(extra) {
    var headers = {
      apikey: SUPABASE_ANON_KEY,
      "Content-Type": "application/json"
    };
    if (accountSession && accountSession.access_token) {
      headers.Authorization = "Bearer " + accountSession.access_token;
    }
    if (extra) {
      Object.keys(extra).forEach(function (k) { headers[k] = extra[k]; });
    }
    return headers;
  }

  function renderAccountBox(note) {
    if (!accountBox) return;
    accountBox.innerHTML = "";
    var p = document.createElement("p");
    p.className = "account-note";
    if (!accountConfigured()) {
      p.textContent =
        "Sign in to keep your chats on every phone. Setup is pending — chats are saved in this browser for now.";
      accountBox.appendChild(p);
      return;
    }
    if (accountSession && accountSession.email) {
      p.textContent = "Signed in as " + accountSession.email + ". Your chats sync to your account.";
      accountBox.appendChild(p);
      var row = document.createElement("div");
      row.className = "memory-add";
      var syncBtn = document.createElement("button");
      syncBtn.className = "btn-secondary";
      syncBtn.type = "button";
      syncBtn.textContent = "Sync now";
      syncBtn.addEventListener("click", function () {
        syncChats(true);
      });
      var outBtn = document.createElement("button");
      outBtn.className = "btn-secondary";
      outBtn.type = "button";
      outBtn.textContent = "Sign out";
      outBtn.addEventListener("click", function () {
        accountSession = null;
        try { localStorage.removeItem(ACCOUNT_KEY); } catch (e) {}
        renderAccountBox();
      });
      row.appendChild(syncBtn);
      row.appendChild(outBtn);
      accountBox.appendChild(row);
    } else {
      p.textContent = note || "Enter your email and we will send a 6-digit code. No password needed.";
      accountBox.appendChild(p);
      var row2 = document.createElement("div");
      row2.className = "memory-add";
      var emailInput = document.createElement("input");
      emailInput.type = "email";
      emailInput.placeholder = "you@example.com";
      emailInput.autocomplete = "email";
      var sendBtn2 = document.createElement("button");
      sendBtn2.className = "btn-secondary";
      sendBtn2.type = "button";
      sendBtn2.textContent = "Send code";
      sendBtn2.addEventListener("click", function () {
        requestAccountCode(emailInput.value.trim());
      });
      row2.appendChild(emailInput);
      row2.appendChild(sendBtn2);
      accountBox.appendChild(row2);
      var row3 = document.createElement("div");
      row3.className = "memory-add";
      var codeInput = document.createElement("input");
      codeInput.type = "text";
      codeInput.inputMode = "numeric";
      codeInput.placeholder = "6-digit code";
      var verifyBtn = document.createElement("button");
      verifyBtn.className = "btn-secondary";
      verifyBtn.type = "button";
      verifyBtn.textContent = "Sign in";
      verifyBtn.addEventListener("click", function () {
        verifyAccountCode(emailInput.value.trim(), codeInput.value.trim());
      });
      row3.appendChild(codeInput);
      row3.appendChild(verifyBtn);
      accountBox.appendChild(row3);
    }
    if (note && accountSession) {
      var n = document.createElement("p");
      n.className = "account-note";
      n.textContent = note;
      accountBox.appendChild(n);
    }
  }

  function requestAccountCode(email) {
    if (!email || email.indexOf("@") < 1) {
      renderAccountBox("Please enter a valid email first.");
      return;
    }
    fetch(SUPABASE_URL + "/auth/v1/otp", {
      method: "POST",
      headers: accountHeaders(),
      body: JSON.stringify({ email: email, create_user: true })
    })
      .then(function (res) {
        renderAccountBox(
          res.ok
            ? "Code sent to " + email + ". Check your inbox (and spam), then enter it below."
            : "Could not send the code. Please try again in a minute."
        );
      })
      .catch(function () {
        renderAccountBox("Could not send the code. Check your connection and try again.");
      });
  }

  function verifyAccountCode(email, code) {
    if (!email || !code) {
      renderAccountBox("Enter your email and the 6-digit code.");
      return;
    }
    fetch(SUPABASE_URL + "/auth/v1/verify", {
      method: "POST",
      headers: accountHeaders(),
      body: JSON.stringify({ type: "email", email: email, token: code })
    })
      .then(function (res) {
        if (!res.ok) throw new Error("verify failed");
        return res.json();
      })
      .then(function (data) {
        accountSession = {
          access_token: data.access_token,
          refresh_token: data.refresh_token,
          email: (data.user && data.user.email) || email,
          user_id: data.user && data.user.id
        };
        try {
          localStorage.setItem(ACCOUNT_KEY, JSON.stringify(accountSession));
        } catch (e) {}
        renderAccountBox("Signed in. Syncing your chats...");
        pullChats().then(function () {
          syncChats(true);
        });
      })
      .catch(function () {
        renderAccountBox("That code did not work. Check it and try again.");
      });
  }

  function pullChats() {
    if (!accountConfigured() || !accountSession) return Promise.resolve();
    return fetch(
      SUPABASE_URL + "/rest/v1/infoai_chats?select=data&user_id=eq." +
        encodeURIComponent(accountSession.user_id),
      { headers: accountHeaders() }
    )
      .then(function (res) {
        return res.ok ? res.json() : [];
      })
      .then(function (rows) {
        var remote = rows && rows[0] && rows[0].data;
        if (!Array.isArray(remote)) return;
        var byId = {};
        chats.forEach(function (c) { byId[c.id] = c; });
        remote.forEach(function (c) {
          if (c && c.id && !byId[c.id]) chats.push(c);
        });
        saveChats();
        renderChatList();
        renderMessages();
      })
      .catch(function () {});
  }

  function syncChats(manual) {
    if (!accountConfigured() || !accountSession) return;
    var payload = chats.map(function (c) {
      return {
        id: c.id,
        title: c.title,
        createdAt: c.createdAt,
        messages: c.messages.map(function (m) {
          var copy = { role: m.role, content: m.content };
          if (m.image && m.image.indexOf("data:") !== 0) copy.image = m.image;
          if (m.sources) copy.sources = m.sources;
          return copy;
        })
      };
    });
    fetch(SUPABASE_URL + "/rest/v1/infoai_chats", {
      method: "POST",
      headers: accountHeaders({
        Prefer: "resolution=merge-duplicates"
      }),
      body: JSON.stringify({
        user_id: accountSession.user_id,
        data: payload,
        updated_at: new Date().toISOString()
      })
    })
      .then(function (res) {
        if (manual) {
          renderAccountBox(
            res.ok ? "Chats synced." : "Sync failed. Please try again."
          );
        }
      })
      .catch(function () {
        if (manual) renderAccountBox("Sync failed. Check your connection.");
      });
  }

  function scheduleSync() {
    if (!accountConfigured() || !accountSession) return;
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(function () { syncChats(false); }, 4000);
  }

  renderAccountBox();
  if (accountConfigured() && accountSession) pullChats();


  openSharedChatIfPresent();
  applyTheme();
  applyNameGreeting();
  personalitySelect.value = PERSONALITIES[settings.personality] !== undefined
    ? settings.personality
    : "default";
  buildPromptGrid();
  renderChatList();
  renderMessages();
  updateProviderStatus();
  refreshModes();
  populateTierSelect();

  if (!settingsExist) {
    setupScreen.hidden = false;
  }
  checkBackend();
})();
