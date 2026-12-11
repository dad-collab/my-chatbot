// Chat — a personal ChatGPT-style interface with bring-your-own-key providers.
//
// What it does:
// - Chat with streaming replies. If the selected provider hits its limit
//   (402/429) or fails, the app automatically tries the next available
//   provider instead of giving up. No provider here is truly unlimited —
//   every free service has limits — so the app rotates between the free
//   providers you have enabled, and your own free Gemini/Groq keys are
//   what make heavy use possible.
// - Web mode: answers use live web search results (Tavily keyless search,
//   with DuckDuckGo Instant Answer and Wikipedia as fallbacks).
// - Image mode: creates images with the Pollinations image API (free, no
//   key) and shows them in the chat.
// - Code: HTML code blocks get a Run button that opens a sandboxed preview.
// - Providers: Pollinations (free, no key — default), Google Gemini (own
//   free key), Groq (own free key). All chat calls are OpenAI-compatible.
// Settings and chats live only in this browser's localStorage. No API key is
// ever written into this file, and a key is sent only to the provider selected.

(function () {
  "use strict";

  // ---------- Provider catalogue (verified endpoints) ----------

  var PROVIDERS = {
    pollinations: {
      label: "Pollinations",
      settingsLabel: "Pollinations (free, no key)",
      baseUrl: "https://text.pollinations.ai/openai",
      needsKey: false,
      keyLink: "",
      keyLinkLabel: "",
      limitsNote:
        "Free, no key needed: one reply at a time, at least 45 seconds between replies, up to 100 replies a day (resets 00:00 UTC). Replies up to 1,500 tokens. Best effort, no uptime guarantee. If it hits its limit, the app automatically tries your other providers."
    },
    gemini: {
      label: "Google Gemini",
      settingsLabel: "Google Gemini (your own free key)",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      needsKey: true,
      keyLink: "https://aistudio.google.com/apikey",
      keyLinkLabel: "Get a free key in Google AI Studio",
      limitsNote:
        "Uses your own free Gemini API key. The key stays in this browser only and is sent only to Google. Free-tier limits are set per model and project — check AI Studio, Rate limits. Flash models are typically a few hundred requests a day, not unlimited."
    },
    groq: {
      label: "Groq",
      settingsLabel: "Groq (your own free key)",
      baseUrl: "https://api.groq.com/openai/v1",
      needsKey: true,
      keyLink: "https://console.groq.com",
      keyLinkLabel: "Get a free key in the Groq console",
      limitsNote:
        "Uses your own free Groq API key. The key stays in this browser only and is sent only to Groq. Free-plan limits are per model (Groq rate limits page, Dec 2026): gpt-oss-120b allows 30 requests a minute, 1,000 a day, 8,000 tokens a minute, 200,000 tokens a day; llama-3.3-70b-versatile allows 30 a minute, 1,000 a day, 12,000 tokens a minute, 100,000 tokens a day. Limits apply per organisation, not per key."
    }
  };

  var PROVIDER_IDS = ["pollinations", "gemini", "groq"];
  var DEFAULT_PROVIDER = "pollinations";
  var DEFAULT_SYSTEM_PROMPT = "You are a helpful assistant.";
  var SETTINGS_KEY = "chat-settings-v2";
  var CHATS_KEY = "chat-history";
  var ACTIVE_CHAT_KEY = "chat-active-id";
  var LAST_POLLINATIONS_KEY = "chat-last-pollinations";
  var LAST_POLL_IMAGE_KEY = "chat-last-pollinations-image";
  var POLLINATIONS_MIN_GAP_MS = 45000;
  var POLLINATIONS_MAX_CHARS = 16000;
  var REQUEST_TIMEOUT_MS = 120000;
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
  var modelInput = $("modelInput");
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
  var setupProviderOptions = $("setupProviderOptions");
  var setupKeyField = $("setupKeyField");
  var setupApiKey = $("setupApiKey");
  var setupError = $("setupError");
  var setupStartBtn = $("setupStartBtn");

  var settingsModal = $("settingsModal");
  var settingProvider = $("settingProvider");
  var providerLimitsNote = $("providerLimitsNote");
  var settingBaseUrl = $("settingBaseUrl");
  var settingApiKeyField = $("settingApiKeyField");
  var settingApiKey = $("settingApiKey");
  var settingKeyLink = $("settingKeyLink");
  var settingModel = $("settingModel");
  var settingTavilyKey = $("settingTavilyKey");
  var settingSystemPrompt = $("settingSystemPrompt");
  var saveSettingsBtn = $("saveSettingsBtn");
  var cancelSettingsBtn = $("cancelSettingsBtn");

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
  // A short, unsaved note shown under the messages (e.g. "Switched to Groq
  // after Pollinations hit its limit", or a web-search warning).
  var transientNote = null;

  try {
    activeChatId = localStorage.getItem(ACTIVE_CHAT_KEY);
  } catch (e) {
    activeChatId = null;
  }

  // ---------- Helpers ----------

  function defaultProviderSettings(id) {
    return { baseUrl: PROVIDERS[id].baseUrl, apiKey: "", model: "" };
  }

  function defaultSettings() {
    var providers = {};
    PROVIDER_IDS.forEach(function (id) {
      providers[id] = defaultProviderSettings(id);
    });
    return {
      provider: DEFAULT_PROVIDER,
      systemPrompt: DEFAULT_SYSTEM_PROMPT,
      tavilyKey: "",
      webMode: false,
      imageMode: false,
      providers: providers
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
      if (parsed.provider && PROVIDERS[parsed.provider]) s.provider = parsed.provider;
      if (parsed.systemPrompt) s.systemPrompt = parsed.systemPrompt;
      if (typeof parsed.tavilyKey === "string") s.tavilyKey = parsed.tavilyKey;
      if (parsed.webMode === true) s.webMode = true;
      if (parsed.imageMode === true) s.imageMode = true;
      if (parsed.providers) {
        PROVIDER_IDS.forEach(function (id) {
          var p = parsed.providers[id];
          if (!p) return;
          if (p.baseUrl) s.providers[id].baseUrl = p.baseUrl.replace(/\/+$/, "");
          if (typeof p.apiKey === "string") s.providers[id].apiKey = p.apiKey;
          if (typeof p.model === "string") s.providers[id].model = p.model;
        });
      }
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
    try {
      localStorage.setItem(CHATS_KEY, JSON.stringify(chats));
    } catch (e) {
      // Storage may be unavailable; the app still works for this session.
    }
  }

  function saveActiveChatId() {
    try {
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
    return PROVIDERS[id] || PROVIDERS[DEFAULT_PROVIDER];
  }

  function providerSettingsById(id) {
    return settings.providers[id] || settings.providers[DEFAULT_PROVIDER];
  }

  function currentProvider() {
    return providerById(settings.provider);
  }

  function currentProviderSettings() {
    return providerSettingsById(settings.provider);
  }

  function setBackendStatus(state, text) {
    backendStatusEl.textContent = "Backend: " + text;
    backendStatusEl.classList.remove("ok", "bad");
    if (state === "ok") backendStatusEl.classList.add("ok");
    if (state === "bad") backendStatusEl.classList.add("bad");
  }

  function updateProviderStatus() {
    var p = currentProvider();
    providerStatusEl.textContent = "Provider: " + p.label + (p.needsKey ? " (your key)" : " (free)");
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
    for (var i = 0; i < chats.length; i++) {
      if (chats[i].id === activeChatId) return chats[i];
    }
    return null;
  }

  function createChat() {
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
    activeChatId = id;
    chatError = null;
    transientNote = null;
    saveActiveChatId();
    renderChatList();
    renderMessages();
    closeSidebarMobile();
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
    chat.messages.forEach(function (msg) {
      if (msg.role === "assistant") hasAssistantReply = true;
      messagesEl.appendChild(buildMessageElement(msg));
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

  function buildMessageElement(msg) {
    var row = document.createElement("div");
    row.className = "message " + msg.role;

    var avatar = document.createElement("div");
    avatar.className = "message-avatar";
    avatar.textContent = msg.role === "user" ? "You" : "AI";
    row.appendChild(avatar);

    var body = document.createElement("div");
    body.className = "message-body";
    if (msg.role === "user") {
      body.textContent = msg.content;
    } else if (msg.image) {
      body.appendChild(buildImageElement(msg));
      if (msg.content) {
        var caption = document.createElement("div");
        caption.innerHTML = renderMarkdown(msg.content);
        addCopyButtons(caption);
        body.appendChild(caption);
      }
    } else {
      body.innerHTML = renderMarkdown(msg.content || "");
      addCopyButtons(body);
    }
    if (msg.role === "assistant" && msg.sources && msg.sources.length > 0) {
      body.appendChild(buildSourcesElement(msg.sources));
    }
    row.appendChild(body);
    return row;
  }

  function buildImageElement(msg) {
    var wrap = document.createElement("div");
    wrap.className = "image-message";
    var status = document.createElement("div");
    status.className = "image-status";
    status.textContent = "Generating image...";
    wrap.appendChild(status);
    var img = document.createElement("img");
    img.className = "generated-image";
    img.alt = msg.imagePrompt || "Generated image";
    img.hidden = true;
    var loaded = false;
    var failTimer = setTimeout(function () {
      if (!loaded) {
        status.textContent =
          "Image failed to load — the free image service may be rate-limited. Wait 45 seconds and try again.";
      }
    }, 120000);
    img.addEventListener("load", function () {
      loaded = true;
      clearTimeout(failTimer);
      status.hidden = true;
      img.hidden = false;
    });
    img.addEventListener("error", function () {
      loaded = true;
      clearTimeout(failTimer);
      status.textContent =
        "Image failed to load — the free image service may be rate-limited. Wait 45 seconds and try again.";
    });
    img.src = msg.image;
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

  function authHeaders(providerCfg) {
    var headers = { "Content-Type": "application/json" };
    if (providerCfg.apiKey) {
      headers["Authorization"] = "Bearer " + providerCfg.apiKey;
    }
    return headers;
  }

  function parseModelIds(data) {
    var ids = [];
    var list = null;
    if (Array.isArray(data)) {
      list = data;
    } else if (data && Array.isArray(data.data)) {
      list = data.data;
    }
    if (!list) return ids;
    list.forEach(function (m) {
      if (!m) return;
      if (typeof m === "string") {
        ids.push(m);
      } else if (m.id) {
        ids.push(m.id);
      } else if (m.name) {
        ids.push(m.name);
      }
    });
    return ids;
  }

  function fetchModels() {
    var cfg = currentProviderSettings();
    var provider = currentProvider();
    updateProviderStatus();
    return fetch(cfg.baseUrl + "/models", { method: "GET", headers: authHeaders(cfg) })
      .then(function (res) {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      })
      .then(function (data) {
        var ids = parseModelIds(data);
        ids.sort();
        populateModelSelect(ids);
        setBackendStatus("ok", "connected (" + provider.label + ")");
        return ids;
      })
      .catch(function () {
        populateModelSelect([]);
        setBackendStatus("bad", "unreachable — check provider and key in Settings");
        return [];
      });
  }

  function populateModelSelect(ids) {
    var cfg = currentProviderSettings();
    modelSelect.innerHTML = "";
    if (ids.length === 0) {
      // Fall back to a manual model-name input.
      modelSelect.hidden = true;
      modelInput.hidden = false;
      modelInput.value = cfg.model || "";
      return;
    }
    modelSelect.hidden = false;
    modelInput.hidden = true;
    ids.forEach(function (id) {
      var opt = document.createElement("option");
      opt.value = id;
      opt.textContent = id;
      modelSelect.appendChild(opt);
    });
    if (cfg.model && ids.indexOf(cfg.model) !== -1) {
      modelSelect.value = cfg.model;
    } else {
      cfg.model = ids[0];
      saveSettings();
      modelSelect.value = ids[0];
    }
  }

  function currentModel(providerId) {
    var cfg = providerSettingsById(providerId || settings.provider);
    if (providerId) {
      // A fallback attempt uses that provider's saved model, never the
      // selected provider's on-screen input.
      return (cfg.model || "").trim();
    }
    if (!modelSelect.hidden && modelSelect.value) return modelSelect.value;
    return (modelInput.value || cfg.model || "").trim();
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
  // no key, rate-limited. A user Tavily key (free, 1,000 credits a month)
  // is used as a Bearer token when one is saved in Settings.
  function tavilySearch(query) {
    var headers = { "Content-Type": "application/json" };
    if (settings.tavilyKey) {
      headers["Authorization"] = "Bearer " + settings.tavilyKey;
    } else {
      headers["X-Tavily-Access-Mode"] = "keyless";
    }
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
      "?width=768&height=768&seed=" +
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
    var waitMs = imageGapWaitMs();
    if (waitMs > 0) {
      showError(
        "The free image service allows one image every 45 seconds. Please wait " +
          Math.ceil(waitMs / 1000) +
          " more seconds."
      );
      return;
    }
    var assistantMsg = { role: "assistant", content: "", image: pollinationsImageUrl(prompt), imagePrompt: prompt };
    chat.messages.push(assistantMsg);
    saveChats();
    renderChatList();
    renderMessages();
    markImageSent();
  }

  // ---------- Chat streaming with automatic provider fallback ----------

  function buildApiMessages(chat, extra) {
    var out = [];
    var system = settings.systemPrompt && settings.systemPrompt.trim()
      ? settings.systemPrompt.trim()
      : "";
    if (extra && extra.webContext) {
      system = (system ? system + "\n\n" : "") + extra.webContext;
    }
    if (system) {
      out.push({ role: "system", content: system });
    }
    chat.messages.forEach(function (m) {
      // Image messages carry no text for the model; skip them in history.
      if (m.image) return;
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

  // The model to use for a provider. For the selected provider the live
  // on-screen input wins (the user may have typed a model name); for a
  // fallback provider only its saved model is used.
  function effectiveModel(id) {
    if (id === settings.provider) return currentModel();
    return currentModel(id);
  }

  // Why a provider cannot be tried right now, or null if it can.
  function providerSkipReason(id, text) {
    var provider = providerById(id);
    var cfg = providerSettingsById(id);
    if (provider.needsKey && !cfg.apiKey) return "no API key saved";
    if (!effectiveModel(id)) return "no model selected";
    if (id === "pollinations") {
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
    var cfg = providerSettingsById(providerId);
    var model = effectiveModel(providerId);
    if (!model) {
      var noModel = new Error("No model selected for " + provider.label + ".");
      noModel.reason = "no model selected";
      return Promise.reject(noModel);
    }
    if (provider.needsKey && !cfg.apiKey) {
      var noKey = new Error("No API key saved for " + provider.label + ".");
      noKey.reason = "no API key saved";
      return Promise.reject(noKey);
    }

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

    if (providerId === "pollinations") markPollinationsSent();

    var payload = {
      model: model,
      messages: buildApiMessages(chat, extra),
      stream: true
    };

    return fetch(cfg.baseUrl + "/chat/completions", {
      method: "POST",
      headers: authHeaders(cfg),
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
          var noStream = new Error("This provider did not return a readable stream.");
          noStream.reason = "no readable stream";
          throw noStream;
        }
        var reader = res.body.getReader();
        var decoder = new TextDecoder();
        var buffer = "";
        var done = false;

        function pump() {
          return reader.read().then(function (result) {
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
                  bodyEl.innerHTML = renderMarkdown(assistantMsg.content);
                  addCopyButtons(bodyEl);
                  scrollToBottom();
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
          bodyEl.classList.remove("streaming-cursor");
          return { outcome: "done" };
        },
        function (err) {
          clearTimeout(timeoutId);
          bodyEl.classList.remove("streaming-cursor");
          if (err && err.name === "AbortError" && !timedOut) {
            // Stopped by the user; keep whatever arrived so far.
            return { outcome: "stopped" };
          }
          if (timedOut) {
            var timeoutErr = new Error("Timed out after 120 seconds.");
            timeoutErr.reason = "timed out after 120 seconds";
            throw timeoutErr;
          }
          if (err && err.message && err.message.indexOf("Failed to fetch") !== -1) {
            var fetchErr = new Error("Could not reach " + provider.label + " at " + cfg.baseUrl + ".");
            fetchErr.reason = "could not reach " + provider.label;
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
      return "API key rejected by " + provider.label;
    }
    return "HTTP " + status + (detail ? ": " + detail : "");
  }

  // Try the selected provider first, then every other usable provider, until
  // one answers. Providers that cannot be tried are listed in the final
  // error instead of silently skipped.
  function runChain(chat, assistantMsg, assistantRow, extra, userText) {
    var ordered = [settings.provider];
    PROVIDER_IDS.forEach(function (id) {
      if (ordered.indexOf(id) === -1) ordered.push(id);
    });

    var failures = [];
    var candidates = [];
    ordered.forEach(function (id) {
      var skip = providerSkipReason(id, userText);
      if (skip) {
        failures.push(providerById(id).label + ": " + skip);
      } else {
        candidates.push(id);
      }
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
    }

    if (candidates.length === 0) {
      var idx = chat.messages.indexOf(assistantMsg);
      if (idx !== -1) chat.messages.splice(idx, 1);
      if (assistantRow.parentNode) assistantRow.parentNode.removeChild(assistantRow);
      showError(
        "No provider is available right now. " +
          failures.join("; ") +
          ". Add your free Gemini or Groq key in Settings to keep going."
      );
      saveChats();
      finish();
      return Promise.resolve();
    }

    var attemptIndex = 0;
    var switchedFrom = null;
    var switchedReason = null;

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
        var idx2 = chat.messages.indexOf(assistantMsg);
        if (idx2 !== -1) chat.messages.splice(idx2, 1);
        if (assistantRow.parentNode) assistantRow.parentNode.removeChild(assistantRow);
        showError("All providers failed. " + failures.join("; ") + ".");
        setBackendStatus("bad", "all providers failed");
        saveChats();
        finish();
        return Promise.resolve();
      }
      var id = candidates[attemptIndex];
      attemptIndex++;
      setBackendStatus("ok", "trying " + providerById(id).label + "...");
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
          if (switchedFrom) {
            transientNote =
              "Answered by " +
              providerById(id).label +
              " — " +
              providerById(switchedFrom).label +
              " failed (" +
              switchedReason +
              ").";
          }
          setBackendStatus("ok", "connected (" + providerById(id).label + ")");
          finish();
        },
        function (err) {
          var reason = (err && err.reason) || (err && err.message) || "request failed";
          failures.push(providerById(id).label + ": " + reason);
          switchedFrom = id;
          switchedReason = reason;
          return next();
        }
      );
    }

    return next();
  }

  function sendMessage(text) {
    var clean = (text || "").trim();
    if (!clean || isStreaming) return;

    chatError = null;
    transientNote = null;

    var chat = getActiveChat();
    if (!chat) chat = createChat();

    chat.messages.push({ role: "user", content: clean });
    autoTitle(chat, clean);
    saveChats();

    if (settings.imageMode) {
      generateImage(chat, clean);
      return;
    }

    var assistantMsg = { role: "assistant", content: "" };
    chat.messages.push(assistantMsg);
    saveChats();

    renderChatList();
    renderMessages();

    var rows = messagesEl.querySelectorAll(".message.assistant");
    var assistantRow = rows[rows.length - 1];

    if (settings.webMode) {
      // Block a second send while the search runs; the chain finishes the job.
      isStreaming = true;
      sendBtn.disabled = true;
      stopBtn.hidden = false;
      transientNote = "Searching the web...";
      renderMessages();
      webSearch(clean).then(function (search) {
        var extra = null;
        if (search.results.length > 0) {
          extra = {
            webContext: buildWebContext(clean, search),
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
        runChain(chat, assistantMsg, assistantRow2, extra, clean);
      });
      return;
    }

    runChain(chat, assistantMsg, assistantRow, null, clean);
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
        "Image mode: one image at a time, at least 45 seconds apart. Free images carry a small Pollinations logo.";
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
    currentProviderSettings().model = modelSelect.value;
    saveSettings();
  });

  modelInput.addEventListener("change", function () {
    currentProviderSettings().model = modelInput.value.trim();
    saveSettings();
  });

  // ---------- First-run setup ----------

  function selectedSetupProvider() {
    var checked = setupProviderOptions.querySelector('input[name="setupProvider"]:checked');
    return checked ? checked.value : DEFAULT_PROVIDER;
  }

  function refreshSetupKeyField() {
    var id = selectedSetupProvider();
    var needsKey = PROVIDERS[id].needsKey;
    setupKeyField.hidden = !needsKey;
    setupError.hidden = true;
    if (needsKey) setupApiKey.focus();
  }

  setupProviderOptions.addEventListener("change", refreshSetupKeyField);

  setupStartBtn.addEventListener("click", function () {
    var id = selectedSetupProvider();
    var key = setupApiKey.value.trim();
    if (PROVIDERS[id].needsKey && !key) {
      setupError.textContent =
        "Paste your free " +
        PROVIDERS[id].label +
        " API key to continue, or choose Pollinations to start without a key.";
      setupError.hidden = false;
      setupApiKey.focus();
      return;
    }
    settings.provider = id;
    if (key) settings.providers[id].apiKey = key;
    saveSettings();
    setupScreen.hidden = true;
    updateProviderStatus();
    fetchModels();
    composerInput.focus();
  });

  // ---------- Settings ----------

  function refreshSettingsProviderFields() {
    var id = settingProvider.value;
    var cfg = settings.providers[id];
    var provider = PROVIDERS[id];
    settingBaseUrl.value = cfg.baseUrl;
    settingApiKeyField.hidden = !provider.needsKey;
    settingApiKey.value = cfg.apiKey || "";
    settingModel.value = cfg.model || "";
    settingTavilyKey.value = settings.tavilyKey || "";
    providerLimitsNote.textContent = provider.limitsNote;
    if (provider.keyLink) {
      settingKeyLink.href = provider.keyLink;
      settingKeyLink.textContent = provider.keyLinkLabel;
      settingKeyLink.style.display = "";
    } else {
      settingKeyLink.style.display = "none";
    }
  }

  settingProvider.addEventListener("change", refreshSettingsProviderFields);

  function openSettings() {
    settingProvider.value = settings.provider;
    settingSystemPrompt.value = settings.systemPrompt;
    refreshSettingsProviderFields();
    settingsModal.hidden = false;
    settingProvider.focus();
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
    var id = settingProvider.value;
    var cfg = settings.providers[id];
    var baseUrl = settingBaseUrl.value.trim().replace(/\/+$/, "") || PROVIDERS[id].baseUrl;
    cfg.baseUrl = baseUrl;
    cfg.apiKey = settingApiKey.value.trim();
    cfg.model = settingModel.value.trim();
    settings.provider = id;
    settings.tavilyKey = settingTavilyKey.value.trim();
    settings.systemPrompt = settingSystemPrompt.value.trim() || DEFAULT_SYSTEM_PROMPT;
    saveSettings();
    closeSettings();
    updateProviderStatus();
    fetchModels();
  });

  // ---------- Init ----------

  // Restore the last open chat if it still exists.
  if (activeChatId && !getActiveChat()) {
    activeChatId = chats.length > 0 ? chats[0].id : null;
    saveActiveChatId();
  }

  renderChatList();
  renderMessages();
  updateProviderStatus();
  refreshModes();

  if (!settingsExist) {
    setupScreen.hidden = false;
    refreshSetupKeyField();
  }
  fetchModels();
})();
