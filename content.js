// 墨水日記 · Ink Diary — content script
// 在支援的 AI 對話平台（Claude / ChatGPT / Gemini）上蓋一層日記介面，並橋接到底層真正的對話。
(function () {
  "use strict";

  // ── 平台設定（由 platforms/registry.js + 各平台檔在本腳本前載入） ──
  // ── i18n（由 i18n/messages.js + i18n/i18n.js 在本腳本前載入） ──
  // manifest content_scripts.js 載入順序：
  //   platforms/registry.js → platforms/claude.js → platforms/chatgpt.js → platforms/gemini.js → i18n/messages.js → i18n/i18n.js → content.js
  const PLATFORM =
    globalThis.RiddleDiary &&
    typeof globalThis.RiddleDiary.selectPlatform === "function"
      ? globalThis.RiddleDiary.selectPlatform(location.hostname)
      : null;
  // 非已知平台、或平台設定不完整（缺必要選擇器/路徑判斷）→ 不啟用覆蓋層，
  // 避免後續存取缺漏屬性而丟 TypeError 讓 content script 崩潰。
  if (
    !PLATFORM ||
    typeof PLATFORM.selectors !== "object" ||
    PLATFORM.selectors === null ||
    typeof PLATFORM.isOverlayPath !== "function" ||
    typeof PLATFORM.isExistingConversationPath !== "function"
  ) {
    return;
  }

  // 首訊送出後的暫時對話路徑（選用；目前只有 chatgpt.com 的 /c/local-chatgpt%3A<uuid>）。
  function isPendingConversationPath(pathname) {
    return (
      typeof PLATFORM.isPendingConversationPath === "function" &&
      PLATFORM.isPendingConversationPath(pathname)
    );
  }

  // 目前路徑是否屬於某個對話：正式對話路徑，或首訊送出後的暫時路徑。
  function isConversationPath(pathname) {
    return PLATFORM.isExistingConversationPath(pathname) || isPendingConversationPath(pathname);
  }

  // i18n helper（messages.js + i18n.js 注入後掛在 globalThis.RiddleDiary.i18n）
  const _i18n = (globalThis.RiddleDiary && globalThis.RiddleDiary.i18n) || null;
  function t(key) {
    return _i18n && typeof _i18n.getMessage === "function"
      ? _i18n.getMessage(key)
      : key; // fallback：直接顯示 key（測試環境 / i18n 未載入時保底）
  }
  // HTML attribute 跳脫（用於 innerHTML template 的 title="..." 等 attribute 上下文）
  const escAttr = (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/'/g, "&#39;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  // HTML text-content 跳脫（用於 innerHTML template 的 >text< 上下文，防禦性寫法）
  const escText = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  // 只接受同源 https 路徑，防止 javascript:/data: 等 sink（用於 window.location.href 賦值）
  function safeSameOriginPath(raw) {
    try {
      const u = new URL(raw, location.origin);
      if (u.origin === location.origin && u.protocol === "https:") {
        return u.pathname + u.search + u.hash;
      }
    } catch (_e) {
      /* ignore */
    }
    return null;
  }

  // ── 可維護的選擇器 ──────────────────────────────────────────────
  const SELECTORS = PLATFORM.selectors;

  // 取本平台的人設語系表；型別不合（缺欄位／被寫成字串）時回 null。
  // getPersona() 與 PERSONA_PREFIXES 共用這一份型別防禦，避免兩處各寫一次而走鐘。
  function personaLocaleMap() {
    const locales = PLATFORM.personaLocales;
    return locales && typeof locales === "object" ? locales : null;
  }

  // PERSONA：優先使用 personaLocales（雙語物件），沒有則退回 persona 字串。
  // 實際取用時呼叫 getPersona()，使其依當下語言動態選取。
  function getPersona() {
    const locales = personaLocaleMap();
    if (locales) {
      const locale = _i18n && typeof _i18n.getLocale === "function"
        ? _i18n.getLocale()
        : "zh_TW";
      return locales[locale] || locales.zh_TW || PLATFORM.persona || "";
    }
    return PLATFORM.persona || "";
  }

  // 人設前綴的正規化候選清單（本平台所有語系＋後備字串）。
  // 重載既有對話時第一則使用者訊息帶著送出時前置的隱藏人設指令（平台原樣存下），
  // 照實顯示會像使用者親手寫的，破壞「日記」沉浸感，故要剝掉。
  // 必須比對「所有」語系而非當下語系：對話建立後使用者可能已切換語言。
  // 正規化（nbsp→空白、trim）須與 cleanText 的輸出一致——原始尾隨 \n\n 經平台
  // ProseMirror 重新序列化＋innerText 走訪後無法穩定存活，不能拿原始常數直接比對。
  const PERSONA_PREFIXES = (() => {
    const texts = [];
    const locales = personaLocaleMap();
    if (locales) {
      Object.values(locales).forEach((val) => { if (typeof val === "string") texts.push(val); });
    }
    if (typeof PLATFORM.persona === "string") texts.push(PLATFORM.persona);
    const normalized = texts.map((p) => p.replace(/\u00A0/g, " ").trim()).filter(Boolean);
    // 去重（persona 後備字串多半就等於 personaLocales.zh_TW）＋由長到短排序：
    // 若日後某語系人設恰為另一語系人設的前綴，先命中短的會留下殘字，故長者優先比對。
    return Array.from(new Set(normalized)).sort((a, b) => b.length - a.length);
  })();
  function stripPersonaPrefix(text) {
    for (const p of PERSONA_PREFIXES) {
      if (text.startsWith(p)) return text.slice(p.length).trimStart();
    }
    return text;
  }

  let bootComplete = false; // boot() 完成後設為 true；防止 storage.onChanged 在初始化前觸發重渲染
  let state = { enabled: true, persona: true };
  let personaSent = false; // 每次載入只在第一則訊息前置人設
  // 日記現在能不能送訊息：
  //   "idle"    可以，寫了就送。
  //   "loading" 換頁後，目的地的內容還沒鋪好（或平台還在生成上一則）。眼前的輸入框、送出鍵、訊息
  //             可能還是上一個對話的。
  //   "turn"    一則訊息已送出，正在等回覆、寫回覆。
  // 不是 "idle" 時寫的訊息先排進 queued。離開這兩種狀態只有兩條路：settle()（送下一則）、
  // giveBack()（不送了，文字放回輸入框）。停掉計時器卻沒走其中一條，之後寫的就永遠送不出去。
  let phase = "idle";
  const queued = [];
  let composing = false; // 使用者正在用輸入法選字
  // 本回合這一則，還沒看到它真的送出去（按到送出鍵之前）。這時切走、闔上再翻開、或等不到，要還給使用者。
  // text：使用者寫的；full：實際寫進平台的（可能帶人設）；before：送出前就在頁面上的使用者訊息；
  // entered：按過 Enter，或平台的輸入框已經清空，可能送出了。
  let unsent = null;
  let current = null; // 本回合這一則，送出後仍記著，到回合結束為止
  let lastWrite = null; // 上次寫進平台輸入框的：原文（text）與平台整理後的樣子（wrote）
  let overlay = null;
  let fontsInjected = false;
  // 進行中的計時器（換頁時需清除，避免舊對話的回應/輪詢寫進新對話）
  let activeResponseTimer = null; // watchResponse 的輪詢
  let introPoll = null; // startIntro 的訊息輪詢
  let reloadTimer = null; // SPA 換頁後延遲重載
  let urlWatchId = null; // watchUrlChanges 的輪詢（模組作用域，resetState 可清除）
  let openBookTimer = null; // 開書動畫的計時器：防連點重複 startIntro，resetState 一併清
  let trackStreamingTimer = null; // 載入串流中對話的追蹤輪詢（獨立於 activeResponseTimer，避免互清）
  // 眼前各訊息節點屬於哪個對話，用於偵測 SPA 換頁是否已換新：比字串指紋更精準——
  // 即使新舊對話文字完全相同，React 重掛載出的也是全新節點實例，故能「零延遲」分辨。
  // 節點 → { path, text }：這個節點屬於哪個對話路徑、當時的文字（見 rememberNodes / isLeftoverNode）
  let lastRenderedNodes = new Map();
  // 使用者最近一次自己前往的別的對話（點了連結、或按瀏覽器上一頁／下一頁）。網址真的變成它，才算離開目前的對話（見 checkUrl）。
  // 用完不必清：它是既有對話，之後不可能又是首訊轉址的目的地。
  let historyTarget = null;
  // 只增不減，每次 resetState（換頁、闔上、停用）加一：讓非同步的後續步驟認得「自己那一回合已經不算數」，
  // 不再收尾、不送排隊的訊息。已經寫進平台輸入框的那一則不看它（闔上日記時仍要送出），看 unsent。
  let resetSeq = 0;
  let recentMove = null; // 有值＝從空白頁來到新對話頁還不到 15 秒，看不出平台換上新頁的輸入框了沒（見 sendToClaude 的 mine.look）
  let rdTextHolder = null; // cleanText 重複使用的離畫面隱藏容器（避免每次建立/移除）

  // ── [data-i18n] 重新套用機制 ────────────────────────────────────
  // buildOverlay() 建立的 DOM 元素帶有 data-i18n 屬性，記錄需更新的字串鍵。
  // applyI18n() 遍歷所有帶有 data-i18n 的元素，重新套用目前語言的字串。
  function applyI18n() {
    if (overlay) {
      overlay.querySelectorAll("[data-i18n]").forEach(function (el) {
        var key = el.getAttribute("data-i18n");
        var attr = el.getAttribute("data-i18n-attr"); // 特定 attribute（如 aria-label、title、placeholder）
        if (attr) {
          el.setAttribute(attr, t(key));
        } else {
          el.textContent = t(key);
        }
      });
      // 更新 title tooltips（buildOverlay 時以 data-i18n-title 記錄鍵，語言切換時重新套用）
      overlay.querySelectorAll("[data-i18n-title]").forEach(function (el) {
        var key = el.getAttribute("data-i18n-title");
        var val = t(key);
        if (val) el.setAttribute("title", val);
      });
      // placeholder 由 data-i18n-attr="placeholder" 處理（見 buildOverlay 中的 textarea）
    }
    // 翻回按鈕在 overlay 之外，需單獨刷新語言字串
    const rb = document.getElementById("rd-reopen");
    if (rb) {
      const label = t("reopen_hint");
      rb.title = label;
      rb.setAttribute("aria-label", label);
    }
  }

  // ── 語言變更時的 re-render ──────────────────────────────────────
  // storage.onChanged 偵測到 language 變更 → 更新內部 locale → 重新套用 UI 字串。
  // 注意：正在動畫浮現的墨痕（ink()）不回頭改；只更新靜態 DOM 元素（按鈕、提示等）。
  try {
    chrome.storage.onChanged.addListener(function (changes, area) {
      if (area !== "sync") return;
      // ── 既有的 rd_enabled / rd_persona 監聽 ──
      // boot() 未完成前不觸發 UI 動作（避免 initLocale 未 resolve、overlay 未建）；但仍要繼續往下處理
      // 同一批可能捎帶的 rd_persona / language 變更，避免整批被吞掉。
      if (changes.rd_enabled) {
        if (bootComplete && overlay) checkUrl(); // 剛換頁、輪詢還沒輪到：先用切換前的狀態處理掉
        state.enabled = changes.rd_enabled.newValue;
        if (bootComplete) {
          if (state.enabled) {
            if (!overlay) {
              if (onOverlayPath()) buildOverlay();
            } else if (onOverlayPath()) { // 非對話頁則維持隱藏，不蓋住頁面
              overlay.classList.remove("rd-hidden");
              lastUrl = location.href;
              resetState();
              const feed = overlay.querySelector("#rd-feed");
              if (feed) feed.innerHTML = "";
              startIntro();
              watchUrlChanges(); // resetState 清了 urlWatchId，必須重啟才能繼續偵測 SPA 換頁
            }
          } else if (overlay) {
            overlay.classList.add("rd-hidden");
            resetState();
            watchUrlChanges(); // resetState 清了 urlWatchId：停用期間仍要監看路由，翻回按鈕才會跟著顯示/隱藏
          }
          if (!state.enabled) ensureReopenButton(); // 停用時保證按鈕存在
          updateReopenVisibility(); // 依 overlay 狀態顯示/隱藏翻回按鈕
        }
      }
      if (changes.rd_persona) state.persona = changes.rd_persona.newValue;

      // ── 語言偏好變更 ──
      // 需等 boot() 完成（initLocale 已 resolve），否則 setLocale 會被 initLocale 完成時的回呼覆寫。
      if (changes.language && _i18n && bootComplete) {
        var uiLang = "";
        try {
          uiLang =
            typeof chrome.i18n !== "undefined" &&
            typeof chrome.i18n.getUILanguage === "function"
              ? chrome.i18n.getUILanguage()
              : (navigator && navigator.language) || "";
        } catch (e) {
          uiLang = (navigator && navigator.language) || "";
        }
        if (typeof _i18n.setLocale === "function" && typeof _i18n.resolveLocale === "function") {
          _i18n.setLocale(_i18n.resolveLocale(changes.language.newValue, uiLang));
        }
        applyI18n();
        // pen placeholder 需單獨更新（因為它不是 textContent，而是 placeholder 屬性）
        const pen = overlay && overlay.querySelector("#rd-pen");
        if (pen) {
          pen.placeholder = phase === "turn" || queued.length ? t("pen_placeholder_busy") : t("pen_placeholder");
        }
      }
    });
  } catch (e) {
    /* context 失效，略過監聽 */
  }

  // 只在「對話相關」頁面顯示日記，避免蓋住登入頁、設定頁等
  function onOverlayPath() {
    return PLATFORM.isOverlayPath(location.pathname);
  }

  // 兩個字型都打包在擴充內，以 chrome-extension:// URL 注入 @font-face，完全不對外連線，
  // 也繞過各 AI 平台的 CSP `font-src` 限制（白名單多半不含外部 CDN）。
  function injectFonts() {
    if (fontsInjected) return;
    let cn, en;
    try {
      en = chrome.runtime.getURL("fonts/Tangerine-700.ttf");
      cn = chrome.runtime.getURL("fonts/ChenYuluoyan-Thin.ttf");
    } catch (e) {
      return; // context 失效，改用系統字型 fallback
    }
    fontsInjected = true;
    const staleFont = document.getElementById("rd-fontface"); // 擴充重載殘留的舊字型樣式 → 先清
    if (staleFont) staleFont.remove();
    const style = document.createElement("style");
    style.id = "rd-fontface";
    style.textContent =
      "@font-face{font-family:'Diary EN';font-style:normal;font-weight:400 700;font-display:swap;size-adjust:175%;" +
      "src:url('" + en + "') format('truetype');}" +
      "@font-face{font-family:'Chenyu';font-style:normal;font-weight:400;font-display:swap;" +
      "src:url('" + cn + "') format('truetype');}";
    document.documentElement.appendChild(style);
  }

  // ── chrome.* 安全包裝（擴充重載後，舊分頁的 context 會失效） ──────
  function extValid() {
    try {
      return !!(chrome.runtime && chrome.runtime.id);
    } catch (e) {
      return false;
    }
  }
  function safeStorageGet(defaults, cb) {
    try {
      chrome.storage.sync.get(defaults, cb);
    } catch (e) {
      cb(defaults); // context 失效 → 用預設值
    }
  }
  function safeStorageSet(obj) {
    try {
      if (extValid()) chrome.storage.sync.set(obj);
    } catch (e) {
      /* context 失效，略過持久化 */
    }
  }

  // ── 翻回日記按鈕（overlay 隱藏 / 停用時的浮動入口） ─────────────────
  // 刻意 append 到 documentElement（在 overlay 之外），這樣 overlay 被
  // rd-hidden 隱藏時，此按鈕仍可見；overlay 顯示時由 updateReopenVisibility 隱藏。
  let reopenBtn = null; // 本世代建立的翻回按鈕；getElementById 撈得到但此變數為 null＝擴充重載前的殘留
  function ensureReopenButton() {
    if (reopenBtn && reopenBtn.isConnected) return reopenBtn;
    // 擴充重載後殘留的舊按鈕：click handler 綁在已死世代的 closure（extValid()=false、
    // safeStorageSet 靜默 no-op），按了沒反應——比照 #rd-overlay/#rd-fontface 先清再重建。
    const stale = document.getElementById("rd-reopen");
    if (stale) stale.remove();
    let btn = document.createElement("button");
    btn.id = "rd-reopen";
    btn.setAttribute("data-i18n-title", "reopen_hint");
    btn.setAttribute("data-i18n", "reopen_hint");
    btn.setAttribute("data-i18n-attr", "aria-label");
    btn.title = t("reopen_hint");
    btn.setAttribute("aria-label", t("reopen_hint"));
    try {
      btn.style.backgroundImage =
        "url(\"" + chrome.runtime.getURL("icons/icon-48.png") + "\")";
    } catch (_e) {
      /* context 失效：退回無圖背景（純皮革色由 CSS box-shadow 撐起可視性） */
    }
    btn.addEventListener("click", function () {
      state.enabled = true;
      safeStorageSet({ rd_enabled: true });
      if (!overlay) {
        if (onOverlayPath()) buildOverlay();
      } else if (onOverlayPath()) { // 非對話頁不重現（stale 按鈕不得把 overlay 蓋到設定頁上）
        overlay.classList.remove("rd-hidden");
        lastUrl = location.href;
        resetState();
        const feed = overlay.querySelector("#rd-feed");
        if (feed) feed.innerHTML = "";
        startIntro();
        watchUrlChanges();
      }
      updateReopenVisibility();
    });
    document.documentElement.appendChild(btn);
    reopenBtn = btn;
    return btn;
  }
  function updateReopenVisibility() {
    const btn = document.getElementById("rd-reopen");
    if (!btn) return;
    const overlayHidden = !overlay || overlay.classList.contains("rd-hidden");
    const shouldShow = overlayHidden && onOverlayPath();
    btn.classList.toggle("rd-visible", shouldShow);
  }

  // ── 啟動：先初始化語言，再讀其餘設定 ────────────────────────────
  function boot() {
    safeStorageGet({ rd_enabled: true, rd_persona: true }, function (cfg) {
      state.enabled = cfg.rd_enabled;
      state.persona = cfg.rd_persona;
      if (state.enabled && onOverlayPath()) {
        buildOverlay();
      } else if (!state.enabled && onOverlayPath()) {
        // 使用者上次闔上了日記，但仍在支援站台 → 顯示翻回按鈕
        ensureReopenButton();
        updateReopenVisibility();
      }
      // 不論初始路由為何都立刻開始監看 SPA 換頁：否則初次落在非對話頁（如 /settings）時
      // buildOverlay 不會被呼叫、監看永不啟動，導航回對話頁就再也建不起日記。
      watchUrlChanges();
      bootComplete = true; // 初始化完成，允許 storage.onChanged 觸發重渲染
    });
  }

  // 初始化 locale，然後啟動覆蓋層
  if (_i18n && typeof _i18n.initLocale === "function") {
    _i18n.initLocale(function () { boot(); });
  } else {
    boot();
  }

  // 統一清除所有進行中的計時器並重置狀態（換頁／闔上／停用時呼叫，避免背景計時器空轉）
  function resetState() {
    if (activeResponseTimer) { clearInterval(activeResponseTimer); activeResponseTimer = null; }
    if (introPoll) { clearInterval(introPoll); introPoll = null; }
    if (reloadTimer) { clearTimeout(reloadTimer); reloadTimer = null; }
    if (openBookTimer) {
      // 翻書動畫進行中被重置（換網址、闔上）：直接完成翻開、移除書封。只清計時器的話，
      // 書封會停在透明的 rd-open 狀態永遠不移除（仍蓋在最上層吃點擊），開場白也被 startIntro 的書封守門擋下。
      clearTimeout(openBookTimer);
      openBookTimer = null;
      const cover = overlay && overlay.querySelector("#rd-cover");
      if (cover) cover.remove();
    }
    if (trackStreamingTimer) { clearInterval(trackStreamingTimer); trackStreamingTimer = null; }
    if (urlWatchId) { clearInterval(urlWatchId); urlWatchId = null; }
    // 刻意不清 lastRenderedNodes：換對話時 resetState 會先跑，清掉就認不出舊節點。
    resetSeq++;
    giveBack();
  }

  // 可以送下一則了：有排隊的就送
  function settle() {
    if (takeBackUnsent()) return giveBack();
    if (queued.length && composing) { // 送出要借用焦點，會打斷使用者正在選的字：等選完
      const seq = resetSeq;
      setTimeout(() => { checkUrl(); if (seq === resetSeq) settle(); }, 100);
      return;
    }
    phase = "idle";
    current = null; // 回合結束，不再抓著這個對話的節點
    if (queued.length) return startTurn(queued.shift());
    const pen = overlay && overlay.querySelector("#rd-pen");
    if (pen) pen.placeholder = t("pen_placeholder");
  }

  // 切到別的對話、或離開對話頁：還沒送出的都不送了，連已經寫進平台輸入框、還沒按到送出鍵的那一則
  function leave(moved) {
    takeBackUnsent(moved);
    unqueue();
  }

  // 整頁離開（翻開新的一頁、平台自己整頁載入、重新整理）：還沒送出的字只在這一頁的記憶體裡，
  // 搬進 sessionStorage，同一個分頁下次打開日記時放回輸入框
  window.addEventListener("pagehide", () => {
    if (!overlay || !overlay.isConnected) return;
    if (unsent && unsent.look) unsent.look(); // 上次網址監看之後平台才收下的（例如闔上日記後，使用者自己在平台按了送出）
    leave();
    const pen = overlay.querySelector("#rd-pen");
    if (pen.value) sessionStorage.setItem("rd_pen", pen.value);
    pen.value = "";
  });
  window.addEventListener("pageshow", (e) => {
    if (e.persisted && overlay && overlay.isConnected) restorePen(); // 按上一頁，瀏覽器直接還原這一頁
  });

  function restorePen() {
    overlay.querySelector("#rd-pen").value = sessionStorage.getItem("rd_pen") || "";
    sessionStorage.removeItem("rd_pen");
    fitPen();
  }

  function reloadInto(path) {
    sessionStorage.setItem("rd_skipcover", "1");
    window.location.href = path;
  }

  // 回傳有沒有收回。moved：已經切到別的對話了
  function takeBackUnsent(moved) {
    const mine = unsent;
    unsent = null;
    if (!mine || appearedOnPage(mine, moved)) return false;
    current = null; // 已經還了，別再盯（整頁離開後可能按上一頁還原，本回合還在）
    queued.unshift(mine.text);
    if (mine.persona) personaSent = false; // 人設也沒送出去
    return true;
  }

  function squash(text) {
    return text.replace(/\s+/g, "");
  }

  // 平台編輯器已知會做的格式整理：整理後記號就不見了
  const TIDY_RULES = [
    [/^\s*```.*$/gm, ""], // 程式碼圍欄
    [/^\s*([-*_])\1{2,}\s*$/gm, ""], // 分隔線
    [/\[([^\]\n]*)\]\([^)\s]*\)/g, "$1"], // 連結
    [/^\s*(?:>+\s+)*(?:(?:\d+[.)]|[-*+]|#{1,6})\s+)?(?:\[[ x]\]\s+)?/gim, ""], // 引言、清單、標題、待辦
    [/(?<![a-z0-9`])(`+)(?!`)(.{1,200}?)(?<!`)\1(?![a-z0-9`])/gi, "$2"], // 程式碼。裡面可以只有記號：`*`
    [/(?<![a-z0-9])(\*{1,3}|_{1,3}|~~)([*_~`]{0,3}[^\s*_~`].{0,200}?)(?<=\S)\1(?![a-z0-9])/gi, "$2"], // 粗體、斜體、刪除線。裡面要有字：「***」不是斜體的「*」。限長：找不到收尾時不會每次都掃完整行
  ];
  // 會換成排版符號的，一律換回原本的寫法再比
  const TYPOGRAPHY = {
    "→": "->", "←": "<-", "⇒": "=>", "…": "...", "—": "--", "×": "*", "≠": "!=", "±": "+/-",
    "“": '"', "”": '"', "‘": "'", "’": "'", "«": "<<", "»": ">>",
  };

  // 平台輸入框裡的（去掉空白後）是不是使用者寫的那句。平台可能整理過格式（每一種可能做、可能沒做，
  // 所以各種組合都比）；其他符號都算內容，「1+2」和「1-2」不是同一句
  function sameText(inBox, text) {
    if (!inBox) return false;
    const plain = (s) => squash(s).replace(/[→←⇒…—×≠±“”‘’«»]/g, (c) => TYPOGRAPHY[c]);
    // 去掉重複的：大多數規則改不到任何字，不去重的話，很長的一行每次要多花好幾倍時間
    const forms = TIDY_RULES.reduce((all, [find, to]) => [...new Set(all.concat(all.map((s) => s.replace(find, to))))], [text]);
    return forms.some((form) => plain(form) === plain(inBox));
  }

  // 沒看到按下送出鍵、但可能已經送出的（見 entered）：訊息已經在頁面上就是送出了。平台顯示時也可能整理過格式；
  // 已經切到別的對話的不能這樣比，那裡的訊息可能剛好只差格式
  function appearedOnPage(mine, moved) {
    return mine.entered && newUserMessages(mine).some((node) => {
      const shown = cleanText(node);
      if (squash(shown).endsWith(squash(mine.full))) return true;
      if (moved || (mine.convo && mine.convo !== location.pathname)) return false;
      const written = stripPersonaPrefix(shown);
      // 帶著人設送的，頁面上的也要有：沒有的是別的對話裡剛好一樣的一句
      return (!mine.persona || written !== shown) && sameText(squash(written), mine.text);
    });
  }

  function newUserMessages({ before }) {
    return Array.from(document.querySelectorAll(SELECTORS.userMsg)).filter((node) => !before.has(node));
  }

  // 等不到、或不該再送了
  function giveBack() {
    phase = "idle";
    current = null;
    unqueue();
  }

  // 還在排隊的訊息不送了。畫面上還沒有那一行：放回輸入框，不讓文字無聲消失
  function unqueue() {
    const pen = overlay && overlay.querySelector("#rd-pen");
    if (pen && queued.length) {
      pen.value = queued.concat(pen.value || []).join("\n");
      fitPen();
    }
    queued.length = 0;
    if (pen) pen.placeholder = t("pen_placeholder");
  }

  // 擴充更新後沒重新整理的分頁：不知道換頁了沒、也收不到回覆，等著送的訊息還給使用者
  function warnStaleTab() {
    takeBackUnsent();
    giveBack();
    ink(t("stale_tab"), "rd-diary");
  }

  // 輸入框高度跟著內容走。日記隱藏時量不到（scrollHeight 是 0），重新顯示後由 startIntro 補算。
  function fitPen() {
    const pen = overlay.querySelector("#rd-pen");
    pen.style.height = "auto";
    const border = pen.offsetHeight - pen.clientHeight; // scrollHeight 不含框線，少算就會一直有捲軸
    if (pen.scrollHeight) pen.style.height = Math.min(pen.scrollHeight + border, 120) + "px";
  }

  // 記下頁面上的訊息節點屬於哪個對話，換頁後 startIntro 才認得「網址已換、DOM 還沒換」。
  // keepPath：節點已經記過、文字也沒變，就保留原本的路徑（眼前可能還是更早那個對話的節點）。
  function rememberNodes(nodes, keepPath) {
    const prev = lastRenderedNodes;
    lastRenderedNodes = new Map();
    nodes.forEach((node) => {
      const known = keepPath && prev.get(node);
      const text = node.textContent;
      lastRenderedNodes.set(node, {
        path: known && known.text === text ? known.path : pageKey(location),
        text,
      });
    });
  }

  // 網址沒變時呼叫：眼前的節點就是這個對話的（還沒換掉的舊節點保留原本的路徑）。
  // 每次都整批重記，已經不在頁面上的節點不會一直被留著。
  // 非對話頁（/settings…）上也要記：前一個對話的節點可能還留在頁面上，去到下一個對話時仍要認得。
  function trackVisibleNodes() {
    rememberNodes(messageNodes(), true);
  }

  // 剛出現、還沒記過的節點，是 path 那個對話的
  function rememberNewNodes(path) {
    messageNodes().forEach((node) => {
      if (!lastRenderedNodes.has(node)) lastRenderedNodes.set(node, { path, text: node.textContent });
    });
  }

  // 別的對話留下來的節點。平台沿用節點只換文字的，rememberNodes 已改記成目前路徑，不算。
  function isLeftoverNode(node) {
    const known = lastRenderedNodes.get(node);
    return !!known && known.path !== pageKey(location);
  }

  // 監看 SPA 換頁：各 AI 對話平台在側邊欄切換對話多半不會重整頁面，
  // content script 在隔離世界攔不到頁面的 history.pushState，故以輪詢 location.href 偵測。
  let lastUrl = location.href;
  function watchUrlChanges() {
    // 清除舊的輪詢再重新啟動，避免多重呼叫造成並行輪詢
    if (urlWatchId) { clearInterval(urlWatchId); urlWatchId = null; }
    urlWatchId = setInterval(checkUrl, 700);
    trackVisibleNodes(); // 不等第一次輪詢：剛開頁就切走也要認得舊節點
  }

  // 瀏覽器上一頁／下一頁到某個對話，是使用者自己前往的；平台自動轉址走 pushState，不會有這個事件。
  // isTrusted：有些網站的路由程式會自己發假的 popstate，不算。
  // 用 capture，趕在平台換掉畫面之前：這時網址已經換了，眼前的訊息還是上一頁的。
  window.addEventListener("popstate", (e) => {
    if (!e.isTrusted) return;
    if (isConversationPath(location.pathname)) historyTarget = location.pathname;
    if (location.href !== lastUrl) rememberNewNodes(pageKey(new URL(lastUrl)));
  }, true);

  // 點了通往別的對話的連結（平台側邊欄，或日記的歷史面板代點）也是。只記目標、不在這裡重置：
  // 平台不一定真的換頁，等網址變成目標，才由 checkUrl 放棄進行中的回合並重鋪。
  // 日記開著時，焦點不該留在被蓋住的平台輸入框（例如平台送出後自己拿走），
  // 否則使用者接著寫的字會打進看不見的地方，下一次送出時被蓋掉
  document.addEventListener("focusin", () => {
    setTimeout(() => {
      const active = document.activeElement;
      if (overlay && !overlay.classList.contains("rd-hidden") && active && active.closest(SELECTORS.editor)) {
        // 書封還蓋著時看不到日記輸入框裡的草稿，焦點給書封（按 Enter 就是翻開）
        (overlay.querySelector("#rd-cover") || overlay.querySelector("#rd-pen")).focus();
      }
    }, 0);
  });

  document.addEventListener("click", (e) => {
    checkUrl(); // 上次網址監看之後才出現的節點也補記（開新對話的可能是按鈕，不是連結）
    const link = e.target.closest && e.target.closest("a[href]");
    if (!link || !isConversationPath(link.pathname) || link.pathname === location.pathname) return; // 點目前這個不算，別蓋掉剛點過的目標
    historyTarget = link.pathname;
  }, true);

  // 還沒開始聊的新對話頁（不含 GPT、專案頁）
  function isNewPage(pathname) {
    return pathname === "/" || pathname === PLATFORM.newChatPath;
  }

  // 節點記在哪一頁名下。無痕／臨時對話整段都停在新對話頁、只差參數，所以新對話頁要連參數一起記
  function pageKey({ pathname, search }) {
    return isNewPage(pathname) ? pathname + search : pathname;
  }

  // 除了每 700ms 輪詢一次，寫新訊息、按送出鍵、回合收尾之前也要先呼叫：
  // 不然使用者剛切走、輪詢還沒輪到的空檔裡，會把訊息送進別的對話，或把剛寫的訊息弄丟。
  function checkUrl() {
    if (!extValid()) { clearInterval(urlWatchId); urlWatchId = null; return; } // 擴充重載後舊分頁 context 失效 → 停掉輪詢
    if (location.href === lastUrl) {
      trackVisibleNodes();
      if (unsent && unsent.look) unsent.look(); // 闔上日記後只剩這裡還會看平台收下了沒
      return;
    }
    const oldUrl = lastUrl;
    lastUrl = location.href; // 隨時更新；隱藏時切換對話的重載改由「重新啟用」時主動處理
    // 送出第一則訊息後，平台會把新對話從 / 或 /new 或 /app 重導到既有對話路徑。
    // 有些平台中途會經過暫時路徑（chatgpt.com 實測：/ → /c/local-chatgpt%3A<uuid> → /c/<id>），
    // 由平台檔以選用的 isPendingConversationPath 宣告：來源是暫時路徑時視同「尚未成為對話」，
    // 目的地是暫時路徑時也視同「進入對話」，兩段跳轉都屬同一回合。
    let wasNonConvo = true;
    let oldPath = null;
    let oldSearch = "";
    let oldKey = null;
    try {
      ({ pathname: oldPath, search: oldSearch } = new URL(oldUrl));
      oldKey = pageKey({ pathname: oldPath, search: oldSearch });
      wasNonConvo = isPendingConversationPath(oldPath) || !PLATFORM.isExistingConversationPath(oldPath);
    } catch (e) { /* oldUrl 異常時保守視為非對話頁 */ }
    const intoConvo = isConversationPath(location.pathname);
    // 使用者自己前往的不是轉址：照一般換頁處理，放棄本回合與排隊的訊息。
    const pickedFromHistory = location.pathname === historyTarget;
    const becameConvo = wasNonConvo && intoConvo && !pickedFromHistory;
    if (becameConvo) {
      // 同一個對話只是換了網址：記過的節點跟著改路徑，之後才不會被當成別的對話留下的。
      // 日記闔著、停用或還沒建立時也要改（在平台上聊了第一則才翻回）。
      lastRenderedNodes.forEach((known) => {
        // 平台可能先改過新對話頁的參數，第一則訊息記在更早那個網址名下
        if (known.path === oldKey || isNewPage(known.path.split("?")[0])) known.path = pageKey(location);
      });
      trackVisibleNodes(); // 剛出現、還沒記過的（第一則和它的回覆）也是這個對話的
    } else if (isNewPage(location.pathname)) {
      rememberNewNodes(oldKey); // 來到新對話頁，這裡不會有訊息：沒記過的節點都是上一頁留下的
      clearTimeout(recentMove);
      // 上一頁有訊息的話，startIntro 會等它們消失才送，那時已經換好了
      recentMove = lastRenderedNodes.size ? null : setTimeout(() => { recentMove = null; }, 15000);
    }
    // 既有對話只改參數、或平台自己改新對話頁的路徑（例如 / → /new）不算切走，排隊的訊息留著。
    // 新對話頁之間只要參數不同就算切走：無痕／臨時對話整段都停在新對話頁，只差參數
    const newToNew = isNewPage(oldPath) && isNewPage(location.pathname);
    const samePlace = newToNew ? location.search === oldSearch : location.pathname === oldPath;
    // 不是使用者點的可能是平台轉址（GPT、專案頁送出第一則後），那裡的訊息就是這一句；寫在既有對話裡的，歸還時會自己比網址
    if (!samePlace && !becameConvo) leave(pickedFromHistory);
    // 初次落在非 overlay 路由時 overlay 尚未建立；導航進 overlay 路由就在此補建
    // （監看已於 boot() 無條件開跑），與 boot() 的分支語意一致。
    if (!overlay) {
      if (state.enabled && onOverlayPath()) {
        buildOverlay();
      } else if (!state.enabled && onOverlayPath()) {
        ensureReopenButton();
        updateReopenVisibility();
      }
      return;
    }
    // 導航到非 overlay 頁（/settings、/login…）→ 隱藏日記，別蓋住頁面
    if (!onOverlayPath()) {
      if (!overlay.classList.contains("rd-hidden")) {
        overlay.classList.add("rd-hidden");
        resetState(); // 清背景計時器（urlWatchId 一併被清）→ 立刻重啟監看
        watchUrlChanges();
      }
      updateReopenVisibility();
      return;
    }
    if (overlay.classList.contains("rd-hidden")) {
      // 使用者主動闔上（enabled=false）→ 保持隱藏，重載交由「翻回」按鈕處理
      if (!state.enabled) {
        personaSent = false; // 闔上期間換到新對話，翻回後的第一則也要前置人設（既有對話另有判斷擋住）
        updateReopenVisibility(); // 闔上狀態下換頁：翻回按鈕跟著路由顯示/隱藏
        return;
      }
      // 先前離開對話頁被自動隱藏（仍 enabled）→ 回到對話頁重新顯示；
      // 不 return：往下走統一重置＋startIntro 重新鋪內容
      overlay.classList.remove("rd-hidden");
      updateReopenVisibility();
    }
    // 轉址時若正在一個回合裡（第一則訊息的動畫/輪詢進行中），不要重置與清空畫面，
    // 否則第一則回應的墨水書寫動畫會被打斷、凍成不再更新的靜態快照。
    if (becameConvo && phase === "turn") return; // 維持同一回合：動畫與 watchResponse 繼續，lastUrl 已更新故不會重觸
    // 換對話了 → 先明確停掉目前這支 interval（防止 resetState 被呼叫後 ID 已被清空
    // 但 setInterval 回呼仍持續觸發的競態），再統一重置並重新啟動監聽。
    clearInterval(urlWatchId);
    urlWatchId = null;
    const kept = phase === "loading" && samePlace ? queued.splice(0) : [];
    resetState();
    queued.push(...kept);
    phase = "loading";
    personaSent = false; // 新對話要重新前置人設
    overlay.classList.remove("rd-hist-open");
    const feed = overlay.querySelector("#rd-feed");
    if (feed) feed.innerHTML = "";
    const seq = resetSeq;
    reloadTimer = setTimeout(() => {
      checkUrl(); // 這段時間又換了頁、網址監看還沒輪到：交給它重來
      if (seq === resetSeq) startIntro();
    }, 500); // 給 AI 平台換上新對話內容的時間
    watchUrlChanges(); // 重新啟動 URL 監聽，確保 SPA 後續換頁仍可偵測
  }

  // 讓非 <button> 的可點元素也能用鍵盤（Enter / Space）操作
  function onActivate(el, fn) {
    el.addEventListener("click", fn);
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " " || e.key === "Spacebar") {
        e.preventDefault();
        fn(e);
      }
    });
  }

  // ── 介面 ────────────────────────────────────────────────────────
  function buildOverlay() {
    if (overlay) return;
    // 擴充重載後，舊 content script 的 context 死了但它建立的節點還在頁面上；
    // 新腳本的 overlay 變數為 null，若不先清掉舊節點會重複疊一層、事件重複綁定。
    const stale = document.getElementById("rd-overlay");
    if (stale) stale.remove();
    injectFonts();
    overlay = document.createElement("div");
    overlay.id = "rd-overlay";
    // 使用 data-i18n 屬性標記需要翻譯的元素，applyI18n() 會遍歷套用。
    // data-i18n-attr 指定要更新的 attribute（預設更新 textContent）。
    overlay.innerHTML = `
      <div id="rd-book">
        <div id="rd-bookmark" role="button" tabindex="0"
          data-i18n="bookmark_aria" data-i18n-attr="aria-label"
          data-i18n-title="bookmark_aria"
          title="${escAttr(t("bookmark_aria"))}">
          <span data-i18n="bookmark_label">${escText(t("bookmark_label"))}</span>
        </div>

        <aside id="rd-history">
          <div class="rd-hist-head">
            <span data-i18n="history_head">${escText(t("history_head"))}</span>
            <button id="rd-hist-close" data-i18n-title="history_close" title="${escAttr(t("history_close"))}">
              <span data-i18n="history_close">${escText(t("history_close"))}</span>
            </button>
          </div>
          <button id="rd-new" data-i18n-title="open_new_page" title="${escAttr(t("open_new_page"))}">
            <span data-i18n="open_new_page">${escText(t("open_new_page"))}</span>
          </button>
          <div class="rd-hist-list"></div>
        </aside>

        <div class="rd-corner">
          <button id="rd-peek" data-i18n-title="peek_button" title="${escAttr(t("peek_button"))}">
            <span data-i18n="peek_button">${escText(t("peek_button"))}</span>
          </button>
          <button id="rd-close" data-i18n-title="close_button" title="${escAttr(t("close_button"))}">
            <span data-i18n="close_button">${escText(t("close_button"))}</span>
          </button>
        </div>

        <div id="rd-feed"></div>
        <textarea id="rd-pen" rows="1"
          placeholder="${escAttr(t("pen_placeholder"))}"
          data-i18n="pen_placeholder" data-i18n-attr="placeholder"></textarea>
        <div id="rd-caption" data-i18n="caption">${escText(t("caption"))}</div>

        <div id="rd-cover" role="button" tabindex="0"
          data-i18n="cover_hint" data-i18n-attr="aria-label"
          aria-label="${escAttr(t("cover_hint"))}">
          <div class="rd-cover-frame">
            <div class="rd-cover-title" data-i18n="cover_title">${escText(t("cover_title"))}</div>
            <div class="rd-cover-rule"></div>
            <div class="rd-cover-sub" data-i18n="cover_sub">${escText(t("cover_sub"))}</div>
            <div class="rd-cover-hint" data-i18n="cover_hint">${escText(t("cover_hint"))}</div>
          </div>
        </div>
      </div>`;
    document.documentElement.appendChild(overlay);

    // 輸入：Enter 送出、Shift+Enter 換行、自動長高
    const pen = overlay.querySelector("#rd-pen");
    pen.addEventListener("keydown", (e) => {
      // 忽略「正在輸入法組字中」的 Enter（注音/拼音選字），避免送出後選字結果又被補回框內
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        submit();
      }
    });
    composing = false;
    pen.addEventListener("compositionstart", () => { composing = true; });
    pen.addEventListener("compositionend", () => { composing = false; });
    pen.addEventListener("input", fitPen);
    restorePen();

    overlay.querySelector("#rd-close").addEventListener("click", () => {
      state.enabled = false; // 同步更新（storage 事件是非同步的）：闔上期間網址監看靠它判斷要保持隱藏
      overlay.classList.add("rd-hidden"); // 直接隱藏，不依賴 storage 事件
      resetState(); // 清掉背景計時器，避免隱藏後還在空轉
      watchUrlChanges(); // resetState 清了 urlWatchId：闔上期間仍要監看路由，翻回按鈕才會跟著顯示/隱藏
      safeStorageSet({ rd_enabled: false }); // 盡力持久化（context 失效時略過）
      ensureReopenButton();
      updateReopenVisibility(); // 顯示翻回日記浮動按鈕
    });

    // 「窺視」：按住可看底層對話頁，放開即恢復。用 opacity:0 + pointer-events:none 隱藏，
    // 不用 visibility:hidden——它會讓聚焦中的按鈕 blur，鍵盤按住時立刻觸發下方 blur 還原而閃爍。
    // pointer-events:none 後按鈕本身收不到 pointerup，放開事件改掛在 window。
    const peek = overlay.querySelector("#rd-peek");
    const peekShow = () => {
      overlay.style.opacity = "0";
      overlay.style.pointerEvents = "none";
    };
    const peekRestore = () => {
      overlay.style.opacity = "";
      overlay.style.pointerEvents = "";
      // 三個監聽互斥（只會觸發其一），用 once 會殘留另外兩個 → 手動全部移除，避免事件監聽洩漏
      window.removeEventListener("pointerup", peekRestore);
      window.removeEventListener("pointercancel", peekRestore);
      window.removeEventListener("blur", peekRestore);
    };
    peek.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return; // 只允許滑鼠左鍵／觸控；右鍵會跳出選單干擾 pointerup 還原，導致永久隱藏
      e.preventDefault();
      peekShow();
      window.addEventListener("pointerup", peekRestore);
      window.addEventListener("pointercancel", peekRestore);
      // 視窗失焦（切分頁/alt-tab，或在視窗外放開滑鼠）時 pointerup 可能不在 window 觸發 → 一併還原，避免永久隱藏
      window.addEventListener("blur", peekRestore);
    });
    // 鍵盤／螢幕閱讀器：按住 Space/Enter 看一眼，放開或失焦即恢復
    peek.addEventListener("keydown", (e) => {
      if (e.key === " " || e.key === "Enter") {
        e.preventDefault(); // 避免 Space 捲動頁面、Enter 觸發 click
        peekShow();
      }
    });
    peek.addEventListener("keyup", (e) => {
      if (e.key === " " || e.key === "Enter") peekRestore();
    });
    peek.addEventListener("blur", peekRestore); // 按住時 Tab 離開仍能恢復

    // 書籤 ↔ 歷史面板
    const bookmark = overlay.querySelector("#rd-bookmark");
    onActivate(bookmark, () => toggleHistory());
    overlay.querySelector("#rd-hist-close").addEventListener("click", () => toggleHistory(false));
    overlay.querySelector("#rd-new").addEventListener("click", () => {
      // 驗證 platform 提供的 newChatPath 為同源 https 相對路徑，防 javascript:/data: sink
      const safe = safeSameOriginPath(PLATFORM.newChatPath || "/new") || "/new";
      reloadInto(safe);
    });

    // 啟動書封：點擊翻開；若剛從歷史切換進來則略過書封
    const cover = overlay.querySelector("#rd-cover");
    if (sessionStorage.getItem("rd_skipcover")) {
      sessionStorage.removeItem("rd_skipcover");
      cover.remove();
      startIntro();
    } else {
      onActivate(cover, openBook);
    }

    watchUrlChanges(); // 開始監看 SPA 換頁
  }

  // ── 啟動書封動畫 ────────────────────────────────────────────────
  function openBook() {
    if (openBookTimer) return; // 動畫進行中：忽略連點，避免重複計時器與重複 startIntro
    const cover = overlay.querySelector("#rd-cover");
    if (!cover) return startIntro();
    cover.classList.add("rd-open");
    openBookTimer = setTimeout(() => {
      openBookTimer = null;
      cover.remove();
      startIntro();
    }, 900);
  }

  function startIntro() {
    fitPen();
    // 書封還沒翻開：開場交給 openBook（它會先移除書封再呼叫這裡）。否則換頁監看、
    // 翻回按鈕等路徑會先在書封底下寫一次開場白，翻開後再寫一次 → 重複兩行。
    if (overlay.querySelector("#rd-cover")) return;
    const pen = overlay.querySelector("#rd-pen");
    if (introPoll) { clearInterval(introPoll); introPoll = null; } // 避免並行輪詢
    phase = "loading";
    pen.focus(); // 平台可能早就把焦點放在自己的輸入框，等開場白寫完才拿回來會漏掉先打的字
    // 在既有對話頁 → 等訊息載入後，把整段對話鋪進日記；否則顯示開場白
    const inConvo = PLATFORM.isExistingConversationPath(location.pathname);
    if (!inConvo) {
      showIntroLine(pen);
      if (!messageNodes().some(isLeftoverNode) && !document.querySelector(SELECTORS.stopBtn)) return settle();
    }
    let tries = 0;
    const MAX_TRIES = 50; // 約 15 秒（300ms × 50）：對話頁必有歷史訊息，放寬以容忍慢速網路
    introPoll = setInterval(() => {
      if (!extValid()) { // 孤立腳本停止輪詢
        clearInterval(introPoll);
        introPoll = null;
        return warnStaleTab();
      }
      const seq = resetSeq;
      checkUrl(); // 剛換頁、網址監看還沒輪到：交給它重來，別把舊畫面當成新對話鋪上去
      if (seq !== resetSeq) return;
      tries++;
      const nodes = messageNodes();
      // SPA 換對話時，頁面 DOM 可能還殘留上一段對話的訊息；
      // 若當前任一節點仍是別的對話留下來的，代表 DOM 尚未換新，繼續等（逾時才放行）。
      // 新對話頁上還在生成（剛送出第一則就闔上再翻開）也要等，這時按不到送出鍵。
      const hasLeftovers = nodes.some(isLeftoverNode);
      const isStale = hasLeftovers || (!inConvo && !!document.querySelector(SELECTORS.stopBtn));
      if (isStale && tries < MAX_TRIES) return;
      if (inConvo && !nodes.length && tries <= MAX_TRIES) return;
      // 等到逾時，畫面上還有別頁的訊息、或什麼都沒有：眼前的輸入框可能還是上一個對話的。
      // 排隊的字還給使用者，不替使用者送。只是還在生成就照送，這裡都是這一頁自己的
      const notReady = hasLeftovers || (inConvo && !nodes.length);
      if (notReady && queued.length && composing) return; // 改寫輸入框會打斷使用者正在選的字：等選完
      clearInterval(introPoll);
      introPoll = null;
      if (notReady) unqueue();
      if (inConvo && nodes.length) {
        renderExisting(nodes);
        if (pen) pen.focus();
        trackIfStreaming(); // 若載入時對話仍在串流，追蹤到完成後重新整段渲染
        if (trackStreamingTimer) return; // 那時才算鋪好
      } else if (!inConvo) {
        // 等到逾時還在的，就是這一頁自己的（無痕對話聊過後平台改了參數）；不改記的話每次翻開都要再等
        rememberNodes(nodes, false);
      } else {
        // 對話頁必有歷史訊息，逾時仍空 = 載入失敗，顯示錯誤而非「空白新日記」開場白
        // （後者會誤導，且歷史訊息真的載入後也無法再鋪進來）。
        ink(t("load_fail"), "rd-diary");
      }
      settle(); // 目的地鋪好了
    }, 300);
  }

  function showIntroLine(pen) {
    ink(t("intro_line"), "rd-diary", () => pen && pen.focus());
  }

  // 把既有對話的訊息「立即」鋪進日記（不逐字動畫）。用 DocumentFragment 一次掛上，避免逐行重排。
  function renderExisting(nodes) {
    const feed = overlay.querySelector("#rd-feed");
    feed.innerHTML = "";
    const frag = document.createDocumentFragment();
    outermost(nodes).forEach((node) => { // 去巢狀，避免容器＋子元素重複渲染
      const isUser = node.matches(SELECTORS.userMsg);
      let text = cleanText(node);
      if (isUser) text = stripPersonaPrefix(text);
      if (!text) return;
      const line = document.createElement("div");
      line.className = "rd-line " + (isUser ? "rd-me" : "rd-diary");
      line.textContent = text;
      frag.appendChild(line);
    });
    feed.appendChild(frag);
    feed.scrollTop = feed.scrollHeight;
    // 供下次 SPA 換頁時比對 DOM 是否已換新
    rememberNodes(nodes, false);
  }

  // 若載入既有對話時平台仍在串流，追蹤到串流結束後「重新整段渲染」（取得最終乾淨內文、避免重複）。
  // 用獨立的 trackStreamingTimer（不與 watchResponse 共用 activeResponseTimer），避免兩者互相覆蓋／誤清；
  // 換頁/闔上時 resetState() 同樣會一併清掉。
  function trackIfStreaming() {
    if (trackStreamingTimer) { clearInterval(trackStreamingTimer); trackStreamingTimer = null; } // 重入保護
    if (!document.querySelector(SELECTORS.stopBtn)) return; // 沒在串流就不用追
    let stable = 0;
    let last = "";
    // 記住本追蹤所屬對話的路徑：若在 watchUrlChanges（700ms 輪詢）察覺換頁前使用者已切走，
    // 這裡（400ms 輪詢）可能搶先讀到新對話的 live DOM 並誤把它當本回合結果 renderExisting。
    // 故每拍先比對路徑，不同就跳過，交由換頁處理流程取消本追蹤、重鋪新對話。
    // 不在這裡取消：700ms 內又切回來的話換頁處理不會察覺，就沒有人來收尾了。
    const trackedPath = location.pathname;
    trackStreamingTimer = setInterval(() => {
      if (!extValid()) {
        clearInterval(trackStreamingTimer);
        trackStreamingTimer = null;
        return warnStaleTab();
      }
      if (location.pathname !== trackedPath) return;
      const streaming = !!document.querySelector(SELECTORS.stopBtn);
      const cur = latestResponseText();
      if (cur !== last) { last = cur; stable = 0; } else stable++;
      if (!streaming && stable >= 3) {
        clearInterval(trackStreamingTimer);
        trackStreamingTimer = null;
        renderExisting(messageNodes());
        settle();
      }
    }, 400);
  }

  // ── 歷史篇章（書籤翻頁） ────────────────────────────────────────
  // 歷史標題長度門檻（勿改成字面量散落各處）：
  // HISTORY_TITLE_MAX 為實際顯示上限（超過截斷加「…」）；
  // HISTORY_TITLE_SCAN_MAX 為丟進 DUP_TITLE_RE 前的安全上限，用以擋掉災難性回溯。
  // 兩者必須維持 SCAN_MAX >= MAX，否則去重會在顯示長度之內就被截掉。
  const HISTORY_TITLE_MAX = 40;
  const HISTORY_TITLE_SCAN_MAX = 200;
  // 依「UTF-16 編碼單元」截斷，但不切碎代理對（surrogate pair）：
  // String.prototype.slice 以編碼單元計算，剛好切在 emoji／罕用漢字（U+10000 以上）中間時
  // 會留下孤兒 high surrogate，變成無效字元——渲染出 U+FFFD、也會干擾後續 regex 比對。
  // 尾字若落在 high surrogate（U+D800–U+DBFF）就再退一格，代價 O(1)。
  // 不用 Array.from(...).slice(...)：那會先把整串展開成陣列，超長標題（本就是這裡要防的
  // 攻擊面）等於多付一次 O(n) 記憶體，與長度上限的初衷相斥。
  function sliceKeepingSurrogates(str, max) {
    if (str.length <= max) return str;
    const cut = str.slice(0, max);
    const lastCode = cut.charCodeAt(cut.length - 1);
    return lastCode >= 0xd800 && lastCode <= 0xdbff ? cut.slice(0, -1) : cut;
  }
  // 「整段重複兩次」（可見文字 + 無障礙複本）的偵測：兩半之間必須有空白（\s+）才算，
  // 用 \s* 會把「哈哈哈哈」誤切成「哈哈」。
  const DUP_TITLE_RE = /^(.{2,}?)\s+\1$/;

  function toggleHistory(force) {
    const open = force === undefined ? !overlay.classList.contains("rd-hist-open") : force;
    overlay.classList.toggle("rd-hist-open", open);
    if (open) loadHistory();
  }

  function loadHistory() {
    const list = overlay.querySelector(".rd-hist-list");
    list.innerHTML = "";
    const seen = new Set();
    let count = 0;
    // 優先從側邊欄／導覽列找對話連結；找不到再退而求其次全頁搜尋
    let anchors = document.querySelectorAll(SELECTORS.historyItem);
    if (!anchors.length && SELECTORS.historyItemFallback) {
      anchors = document.querySelectorAll(SELECTORS.historyItemFallback);
    }
    anchors.forEach((a) => {
      const href = a.getAttribute("href");
      if (!href || seen.has(href)) return;
      // 標題：優先 title 屬性；否則 clone 後剝掉 hover 選單按鈕/SVG/無障礙複本再取文字，
      // 避免抓到「我的對話 重新命名 刪除 分享」之類的雜訊
      let title = (a.getAttribute("title") || "").replace(/\s+/g, " ").trim();
      if (!title) {
        const c = a.cloneNode(true);
        c.querySelectorAll(SELECTORS.noise + ", svg").forEach((el) => el.remove());
        title = (c.innerText || c.textContent || "").replace(/\s+/g, " ").trim();
      }
      if (!title) return;
      // 先設長度上限再跑去重：DUP_TITLE_RE 帶反向參照＋惰性量詞，對超長且無合法切點的
      // 頁面來源標題會發生災難性回溯（近似二次方；實測 15 萬字 ~470ms、30 萬字 ~1.9s）而卡住主執行緒。
      // 標題本就會截到 HISTORY_TITLE_MAX 字，故此處先設安全上限不影響正常顯示。
      title = sliceKeepingSurrogates(title, HISTORY_TITLE_SCAN_MAX);
      // 後備：剝除後若仍出現「整段重複兩次」（可見 + 無障礙複本）才砍半（判定見 DUP_TITLE_RE）
      const dup = title.match(DUP_TITLE_RE);
      if (dup) title = dup[1].trim();
      if (title.length > HISTORY_TITLE_MAX) title = sliceKeepingSurrogates(title, HISTORY_TITLE_MAX) + "…";
      seen.add(href);
      const item = document.createElement("button");
      item.className = "rd-hist-item";
      item.textContent = title;
      item.title = title;
      item.addEventListener("click", () => {
        toggleHistory(false); // 收起面板
        // 優先 SPA 軟導航：點擊側邊欄原本的連結，避免整頁重載；
        // watchUrlChanges 會偵測到 URL 改變並把新對話重新鋪進日記。
        // 點擊當下「重新」從 DOM 找最新的同 href 錨點（側邊欄可能已重渲染，舊 a 參照會失效）
        let live = null;
        try {
          live =
            document.querySelector('a[href="' + CSS.escape(href) + '"]') ||
            (a.isConnected ? a : null);
        } catch (_e) {
          live = a.isConnected ? a : null;
        }
        if (live) {
          live.click(); // SPA 軟導航（目標由上面的 click 監聽記下）
        } else {
          // 找不到可用錨點 → 退回 hard reload；驗證 href 為同源絕對路徑，
          // 防止 host 頁面若曾嵌 javascript:/data: 連結被誤導。
          const safe = safeSameOriginPath(href);
          if (safe) reloadInto(safe);
        }
      });
      list.appendChild(item);
      count++;
    });
    if (count === 0) {
      const empty = document.createElement("div");
      empty.className = "rd-hist-empty";
      empty.textContent = t("history_empty");
      list.replaceChildren(empty);
    }
  }

  // ── 墨水浮現動畫 ────────────────────────────────────────────────
  function ink(text, cls, done) {
    const feed = overlay.querySelector("#rd-feed");
    const line = document.createElement("div");
    line.className = "rd-line " + cls;
    for (const ch of text) {
      const s = document.createElement("span");
      s.textContent = ch;
      line.appendChild(s);
    }
    feed.appendChild(line);
    const spans = line.querySelectorAll("span");
    const step = cls === "rd-me" ? 26 : 65;
    // 長文分批浮現：每 tick 顯示 batch 個字，把總 tick 數壓在 ~120 以內，
    // 避免超長回覆產生數千個 setTimeout／重排造成卡頓（短文 batch=1，視覺不變）。
    const batch = Math.max(1, Math.ceil(spans.length / 120));
    let i = 0;
    (function reveal() {
      if (!line.isConnected) return; // 節點已被移除（如換頁清空 feed）→ 停止，避免孤兒計時器
      if (i < spans.length) {
        for (let n = 0; n < batch && i < spans.length; n++, i++) {
          spans[i].style.opacity = 1;
        }
        feed.scrollTop = feed.scrollHeight;
        setTimeout(reveal, step);
      } else {
        // 動畫結束後把上百個帶 transition 的 span 合併回純文字，釋放 DOM／記憶體，
        // 避免長對話累積數千個節點造成捲動與後續渲染卡頓（已淡入完成，視覺不變）。
        setTimeout(() => { if (line.isConnected) line.textContent = text; }, 500);
        if (done) setTimeout(done, 400);
      }
    })();
    return line;
  }

  // 從節點集合濾掉「被集合內其他節點包含」的內層節點。
  // 因為 SELECTORS.response 的多個選擇器可能同時命中容器與其子元素（querySelectorAll
  // 只會去除「完全相同」的節點，不會去除巢狀），不過濾會造成同一則訊息被算兩次／渲染兩次。
  function outermost(nodeList) {
    const arr = Array.from(nodeList);
    const set = new Set(arr); // 祖先回溯：O(N×深度) 取代兩兩 contains 檢查
    return arr.filter((n) => {
      let p = n.parentNode;
      while (p) {
        if (set.has(p)) return false; // 有祖先也在集合內 → 是內層節點，濾掉
        p = p.parentNode;
      }
      return true;
    });
  }

  // 頁面上目前所有訊息節點（雙方的，未去巢狀）
  function messageNodes() {
    return Array.from(document.querySelectorAll(SELECTORS.userMsg + "," + SELECTORS.response));
  }

  // 取得目前所有「助理回覆」節點（已去巢狀）。
  function responseNodes() {
    return outermost(document.querySelectorAll(SELECTORS.response));
  }

  // cleanText 結果快取：streaming 期間每秒被呼叫多次、renderExisting 逐節點呼叫，
  // 以節點實例＋當下 textContent 為鍵，內容沒變就不重跑 clone/reflow。
  const cleanTextCache = new WeakMap();
  // 擷取節點的乾淨內文：剔除無障礙標籤、按鈕、思考區塊
  function cleanText(node) {
    if (!node) return "";
    const srcNow = node.textContent || "";
    const hit = cleanTextCache.get(node);
    if (hit && hit.src === srcNow) return hit.out;
    const clone = node.cloneNode(true);
    clone.querySelectorAll(SELECTORS.noise).forEach((el) => el.remove());
    if (!rdTextHolder || !rdTextHolder.isConnected) {
      // 不沿用頁面上殘留的同 id 節點：它可能是舊版留下的 visibility:hidden 樣式（見下）。
      const stale = document.getElementById("rd-text-holder");
      if (stale) stale.remove();
      rdTextHolder = document.createElement("div");
      rdTextHolder.id = "rd-text-holder";
      rdTextHolder.setAttribute("aria-hidden", "true");
      // 不可用 visibility:hidden：innerText 依規範會略過 visibility 非 visible 的文字，
      // Chrome 159 實測整段回覆取出空字串（三站日記都顯示不出回覆）。改用移出畫面＋透明。
      rdTextHolder.style.cssText =
        "position:absolute;left:-99999px;top:0;width:640px;opacity:0;pointer-events:none;white-space:pre-wrap;";
      document.documentElement.appendChild(rdTextHolder);
    }
    rdTextHolder.replaceChildren(clone);
    // 剛插入的 content-visibility:auto 節點還沒被判定可見，innerText 會整塊略過。只改 auto；
    // hidden 是平台刻意藏起來的，不動。
    // 先全部讀完再一次改：邊讀邊改會讓瀏覽器每個節點重算一次樣式，長回覆會卡住頁面。
    [clone, ...clone.querySelectorAll("*")]
      .filter((el) => getComputedStyle(el).contentVisibility === "auto")
      .forEach((el) => { el.style.contentVisibility = "visible"; });
    let text = (clone.innerText || "").replace(/\u00A0/g, " ").trim();
    rdTextHolder.replaceChildren();
    // 平台給螢幕閱讀器的標籤（「You said:」）。後面沒有冒號或換行的是正文
    text = text.replace(/^(?:(?:Claude|ChatGPT|Gemini|Assistant|Model)\s+(?:responded|said)|You\s+said)[^\S\n]*(?::|\n|$)\s*/i, "");
    cleanTextCache.set(node, { src: srcNow, out: text });
    return text;
  }
  function latestResponseText() {
    const nodes = responseNodes();
    return cleanText(nodes[nodes.length - 1]);
  }

  // ── 送出 + 接收 ─────────────────────────────────────────────────
  function submit() {
    if (overlay.querySelector("#rd-cover")) return; // 書封還蓋著（例如用 Tab 鍵走到輸入框）：看不見的草稿不送
    composing = false; // 走到這裡一定不在選字。選字中輸入框被改寫的話，瀏覽器不會送 compositionend
    const pen = overlay.querySelector("#rd-pen");
    const raw = pen.value;
    const text = raw.trim();
    pen.value = ""; // 先拿走這一則：checkUrl 可能把排隊的文字放回輸入框，那些要留著
    checkUrl(); // 剛切到別的對話：先放棄舊回合，這則才會送進眼前的對話，而不是跟著舊佇列被清掉
    const hidden = overlay.classList.contains("rd-hidden"); // 剛離開對話頁、日記已收起
    const noEditor = !document.querySelector(SELECTORS.editor);
    if (text && (hidden || noEditor)) {
      // 不送，使用者辛苦打的字還給輸入框
      pen.value += (pen.value && "\n") + raw;
      fitPen();
      if (!hidden) ink(t("no_editor"), "rd-diary");
      return;
    }
    fitPen();
    if (!text) return;
    if (phase !== "idle") {
      queued.push(text);
      pen.placeholder = t("pen_placeholder_busy");
      return;
    }
    startTurn(text);
  }

  function startTurn(text) {
    if (!extValid()) { // 認不出換頁、可能送進別的對話，也收不到回覆：不送
      queued.unshift(text);
      return warnStaleTab();
    }
    phase = "turn";
    const pen = overlay.querySelector("#rd-pen");
    if (pen) pen.placeholder = t("pen_placeholder_busy");
    const line = ink(text, "rd-me");
    let toSend = text;
    // 人設只在「新對話」的第一則前置（owner 2026-12-23 裁決 B）：既有對話裡已帶過人設，
    // 重新整理或換對話後再前置，只會在原平台的對話裡累積重複的人設段落。
    const inExistingConvo = isConversationPath(location.pathname);
    const withPersona = state.persona && !personaSent && !inExistingConvo;
    if (withPersona) toSend = getPersona() + text;
    const baseline = responseNodes().length;
    const prev = latestResponseText();
    const before = new Set(document.querySelectorAll(SELECTORS.userMsg));
    // convo：寫在哪個對話。換過頁的，網址監看不一定看得到（擴充失效、馬上重新整理），歸還前要自己比。
    // 專案、GPT 裡的對話從網址認不出來，看有沒有訊息。之後還會轉址的（新對話頁、暫時路徑）不記
    const settled = !isNewPage(location.pathname) && !isPendingConversationPath(location.pathname);
    const convo = settled && (inExistingConvo || before.size) ? location.pathname : null;
    current = unsent = { text, full: toSend, convo, persona: withPersona, before, entered: false };
    if (sendToClaude(toSend)) {
      // 寫入成功才算帶過人設：送出失敗後重送仍要前置，否則對話建立後（裁決 B）就再也補不上。
      if (withPersona) personaSent = true;
      watchResponse(baseline, prev);
    } else {
      line.remove(); // 送出失敗：連同排隊的都放回輸入框，不讓它只留在一換頁就清掉的畫面上
      takeBackUnsent();
      giveBack();
    }
  }

  function sendToClaude(text) {
    // TODO(T4-E): Gemini uses Quill; execCommand("insertText") may or may not work.
    // LIVE VERIFY before releasing Gemini support.
    if (PLATFORM.writeStrategy === "quill" && typeof console !== "undefined") {
      console.warn("[Ink Diary] Gemini uses Quill; write may fail. TODO(T4-E)");
    }
    const ed = document.querySelector(SELECTORS.editor);
    if (!ed) {
      ink(t("no_editor"), "rd-diary");
      // 狀態與佇列一律交給呼叫端 startTurn 同步處理，避免失敗 callback 晚一步，
      // 把新一輪的狀態清掉。
      return false;
    }
    ed.focus();
    const was = squash(ed.textContent);
    // 上次沒送出的同一句還留在輸入框：再寫一次，本來就會和寫之前一樣
    const again = !!lastWrite && lastWrite.text === text && lastWrite.wrote === was;
    let inserted = false;
    try {
      // 用 Selection API 精確選取「編輯器內部」的內容再覆寫，避免 execCommand("selectAll")
      // 在 ed 尚未成為 activeElement 時誤選整頁、被 insertText 取代而造成畫面崩潰。
      const sel = window.getSelection();
      if (sel) { // getSelection 在極端情境（失焦、特殊 context）可能回 null，防禦性檢查
        const range = document.createRange();
        range.selectNodeContents(ed);
        sel.removeAllRanges();
        sel.addRange(range);
        inserted = document.execCommand("insertText", false, text);
      }
    } catch (e) {
      inserted = false;
    }
    if (!inserted) {
      // execCommand 失敗時不派發合成 beforeinput：ProseMirror 類編輯器靠 DOM 變動觀察器
      // 取得輸入，合成事件不會觸發瀏覽器的預設插入，文字其實寫不進去，只會拖到
      // watchResponse 逾時才解鎖。直接提示並回傳 false，由呼叫端立即放棄本回合。
      ink(t("insert_fail"), "rd-diary");
      return false;
    }
    let attempts = 0;
    const mine = unsent;
    // 寫進去之後的樣子，按送出鍵前用來認出內容被平台換掉了沒。編輯器可能隨即整理格式
    // （例如「1. 」轉成清單），所以整理完再記一次
    let wrote = squash(ed.textContent);
    Promise.resolve().then(() => {
      wrote = squash(ed.textContent);
      if (wrote !== was) lastWrite = { text, wrote };
      overlay.querySelector("#rd-pen").focus(); // 等 focusin 的計時器才還，這之間按的鍵會混進這一則
    });
    // 看起來送出了，不代表平台收下了（例如用量上限、離線）。過了 3 秒那句還原封不動留在平台的輸入框、
    // 頁面上也沒有新訊息，就當成沒送出。看到本回合結束為止：平台可能只是慢，也可能更晚才失敗、把字放回去
    const look = () => {
      // 網址換了、還沒輪到 checkUrl：畫面可能已經是別頁的，維持換之前的判斷
      if (location.href !== lastUrl) return;
      const box = document.querySelector(SELECTORS.editor);
      const left = box ? squash(box.textContent) : "";
      const refused = !!left && (left === wrote || sameText(left, text)) && !newUserMessages(mine).length;
      unsent = refused ? mine : null;
      mine.entered = false; // 這裡已經看過頁面，歸還時不必再拿別的對話來比
    };
    const watch = () => {
      if (current !== mine || phase !== "turn") return; // 回合結束或闔上日記後，交給網址監看（見 checkUrl）
      look();
      setTimeout(watch, 100);
    };
    const sent = () => {
      if (unsent === mine) unsent = null;
      mine.look = look;
      setTimeout(watch, 3000);
    };
    const trySend = () => {
      checkUrl();
      if (unsent !== mine) return; // 文字已經還給使用者（例如切走了）：別再送，也別按另一個對話的送出鍵（那裡可能有草稿）
      if (!extValid()) return; // 認不出換頁了沒，也不按
      // 輸入框或裡面的字被平台換掉：按下去送的是別的草稿。這一則稍後會還給使用者
      const box = ed.isConnected ? ed : document.querySelector(SELECTORS.editor);
      const now = box ? squash(box.textContent) : "";
      const ours = sameText(now, text) || (!!now && now === wrote && (now !== was || again));
      if (!ours) {
        if (!now) mine.entered = true; // 清空了：也可能是別的方式送出了（例如按住 Enter），歸還前先看頁面上有沒有
        if (appearedOnPage(mine)) return sent();
        // 還是寫之前的樣子：可能晚一點才放進來，等一下；一直沒有就是沒寫進去（平台改回去了）
        if ((!now || now === was) && attempts++ < 10) setTimeout(trySend, 50);
        return;
      }
      wrote = now;
      const btn = document.querySelector(SELECTORS.sendBtn);
      if (btn && !btn.disabled && btn.getAttribute("aria-disabled") !== "true") {
        btn.click();
        sent();
        return;
      }
      if (attempts++ < 10) {
        setTimeout(trySend, 50);
        return;
      }
      if (composing) { // 下面要借用焦點，會打斷使用者正在選的字：等選完
        setTimeout(trySend, 100);
        return;
      }
      mine.entered = true;
      ed.focus(); // 有的平台只在輸入框有焦點時才收 Enter
      ["keydown", "keyup"].forEach((type) =>
        ed.dispatchEvent(
          new KeyboardEvent(type, {
            key: "Enter",
            code: "Enter",
            keyCode: 13,
            which: 13,
            bubbles: true,
            cancelable: true,
          })
        )
      );
      overlay.querySelector("#rd-pen").focus();
      // 輸入框很快清空就是收下了。過了約 0.5 秒才清空、或剛來到新對話頁時，可能是平台這時才換上
      // 新頁的內容，頁面上還要多出使用者的訊息才算。
      // 其他情形（或輸入框被換掉）當成沒送出，切走或逾時會還給使用者
      const cleared = () => !ed.textContent.trim();
      if (cleared()) return sent();
      let beats = 0;
      mine.look = () => {
        if (location.href !== lastUrl) return; // 擴充失效、認不出換頁：眼前可能是別的對話，不拿它來判斷，之後還給使用者
        if (appearedOnPage(mine)) return sent(); // 換掉輸入框的也看得出來
        if (ed.isConnected && cleared()) {
          const unsure = recentMove || beats >= 5;
          if (!unsure || newUserMessages(mine).length) return sent();
        }
      };
      const confirm = () => {
        checkUrl();
        if (unsent !== mine) return;
        mine.look();
        beats++; // 看完第 5 次就滿 0.5 秒了：網址監看也會呼叫 look，接在後面的不能再算「很快清空」
        // 闔上日記後交給網址監看（見 checkUrl），不必一直看；前 0.5 秒照看，beats 才數得對
        if (beats < 5 || (current === mine && phase === "turn")) setTimeout(confirm, 100);
      };
      setTimeout(confirm, 100);
    };
    setTimeout(trySend, 50);
    return true;
  }

  function watchResponse(baseline, prev) {
    let ticks = 0;
    let sawStreaming = false;
    let appeared = false;
    let lastText = "";
    let stableTicks = 0;

    const waiting = ink(t("ink_waiting"), "rd-diary");

    const timer = setInterval(() => {
      if (!extValid()) {
        unqueue(); // 等不到回覆也就不知道何時能送下一則：還給使用者
        return finish(timer, waiting, t("stale_tab"));
      }
      ticks++;
      const streaming = !!document.querySelector(SELECTORS.stopBtn);
      if (streaming) sawStreaming = true;

      if (!appeared) {
        if (responseNodes().length > baseline || streaming) appeared = true;
        else if (ticks > 120) return finish(timer, waiting, null);
        else return;
      }

      const cur = latestResponseText();
      const grew = responseNodes().length > baseline;
      if (!cur || (cur === prev && !grew)) {
        // 只有在「非串流」時才判逾時：思考型模型的思考區塊被雜訊過濾後 cur 可能為空，
        // 但 stopBtn 仍在＝還在生成，不能誤判為無回應。
        if (ticks > 220 && !streaming) return finish(timer, waiting, null);
        return;
      }
      if (cur !== lastText) {
        lastText = cur;
        stableTicks = 0;
      } else {
        stableTicks++;
      }

      const done = !streaming && (sawStreaming ? stableTicks >= 3 : stableTicks >= 8);
      if (done) return finish(timer, waiting, lastText);
      // 安全網逾時同樣只在非串流時觸發，否則長文本生成會被中途截斷。
      if (ticks > 400 && !streaming) return finish(timer, waiting, lastText);
    }, 300);
    activeResponseTimer = timer;
  }

  function finish(timer, waiting, text) {
    clearInterval(timer);
    if (timer === activeResponseTimer) activeResponseTimer = null;
    if (waiting) waiting.remove();
    const seq = resetSeq;
    const after = () => {
      checkUrl(); // 要在 settle 之前：首訊轉址靠 phase 認出是同一回合，否則排隊的訊息會被清掉
      if (seq !== resetSeq) return; // 等待期間換頁或闔上 → 本回合已被放棄
      if (current && current.look) current.look(); // 不到 3 秒就回完（例如平台沒收、只回一句錯誤）：還沒看過有沒有收下
      settle();
      const pen = overlay && overlay.querySelector("#rd-pen");
      if (pen && phase === "idle") pen.focus();
    };
    ink(text || t("no_echo"), "rd-diary", after);
  }
})();
