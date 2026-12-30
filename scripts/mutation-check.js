#!/usr/bin/env node
// scripts/mutation-check.js — 目標式突變驗證（mutation testing）
//
// 目的：確認 tests/content-spa.test.js 真的「咬得住」fix-loop 補回的每條保護。
// 做法：逐一把 content.js 的某條保護改壞（突變）→ 只跑 SPA 測試檔 →
// 預期至少一個測試轉紅（該突變被「殺掉」）→ git checkout 還原 → 下一條。
// 任何突變若測試仍全綠＝倖存（surviving mutant）＝該保護沒有測試把關，腳本以非零碼結束。
//
// 用法：npm run test:mutation（需 git 工作樹的 content.js 乾淨）
// 全部跑一輪要一小時以上；CI 分份平行跑：node scripts/mutation-check.js 1/4（第 1 份，共 4 份）
// 還原保證：每隻突變跑完即 git checkout 還原；例外／SIGINT／SIGTERM 也會在收尾 handler 還原。
// 前置：先跑一次未突變的基準測試，紅燈直接中止——否則套件本來就紅時每隻突變都「假 killed」。
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { execSync, spawnSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const TARGET = path.join(ROOT, "content.js");
const TEST_CMD = ["--test", "tests/content-spa.test.js"];

// 每條突變：name＝對應的保護；find 必須在 content.js 恰出現一次；replace＝改壞後的樣子
const MUTATIONS = [
  {
    name: "boot 不啟動 URL 監看（X2：初載非對話頁後永不補建）",
    find: "      watchUrlChanges();\n      bootComplete = true;",
    replace: "      bootComplete = true;",
  },
  {
    name: "回合中的首訊轉址保護失效（X1：第一則回應被重置）",
    find: "if (becameConvo && phase === \"turn\") return;",
    replace: "",
  },
  {
    name: "暫時路徑不算進入對話（ChatGPT /c/local-chatgpt%3A… 首訊回應被重置）",
    find: "typeof PLATFORM.isPendingConversationPath === \"function\" &&\n      PLATFORM.isPendingConversationPath(pathname)",
    replace: "false",
  },
  {
    name: "目的地是暫時路徑不算進入對話（ChatGPT 首訊跳到 /c/local-chatgpt%3A… 時被重置）",
    find: "const intoConvo = isConversationPath(location.pathname);",
    replace: "const intoConvo = PLATFORM.isExistingConversationPath(location.pathname);",
  },
  {
    name: "暫時路徑上送出仍前置人設",
    find: "const inExistingConvo = isConversationPath(location.pathname);",
    replace: "const inExistingConvo = PLATFORM.isExistingConversationPath(location.pathname);",
  },
  {
    name: "翻書動畫中被重置時沒移除書封（透明書封殘留、開場白被擋）",
    find: "if (cover) cover.remove();\n    }",
    replace: "\n    }",
  },
  {
    name: "既有對話仍前置人設（重載後原平台對話累積重複人設）",
    find: "const withPersona = state.persona && !personaSent && !inExistingConvo;",
    replace: "const withPersona = state.persona && !personaSent;",
  },
  {
    name: "書封未翻開就 startIntro（開場白寫兩次）",
    find: "    if (overlay.querySelector(\"#rd-cover\")) return;\n",
    replace: "",
  },
  {
    name: "cleanText 暫存容器改回 visibility:hidden（Chrome 159 innerText 取出空字串）",
    find: "opacity:0;pointer-events:none;white-space:pre-wrap;",
    replace: "visibility:hidden;white-space:pre-wrap;",
  },
  {
    name: "取文字用的容器不清掉殘留的舊節點（同 id 重複）",
    find: "      const stale = document.getElementById(\"rd-text-holder\");\n      if (stale) stale.remove();\n",
    replace: "",
  },
  {
    name: "回合中從歷史面板切對話不放棄本回合（排隊訊息送進別的對話）",
    find: "const becameConvo = wasNonConvo && intoConvo && !pickedFromHistory;",
    replace: "const becameConvo = wasNonConvo && intoConvo;",
  },
  {
    name: "點了別的對話就當成離開，不看網址有沒有變（平台沒換頁時本回合卡住）",
    find: "const pickedFromHistory = location.pathname === historyTarget;",
    replace: "const pickedFromHistory = historyTarget !== null;",
  },
  {
    name: "切對話前不記眼前的訊息節點（平台慢換頁時把舊對話鋪進新對話）",
    find: "    checkUrl(); // 上次網址監看之後才出現的節點也補記（開新對話的可能是按鈕，不是連結）\n",
    replace: "",
  },
  {
    name: "點歷史面板時把節點一律記成目前路徑（切走又切回來要白等到過期）",
    find: "path: known && known.text === text ? known.path : pageKey(location),",
    replace: "path: location.pathname,",
  },
  {
    name: "重記節點時不比文字（平台沿用節點換文字時要白等到過期）",
    find: "path: known && known.text === text ? known.path : pageKey(location),",
    replace: "path: known ? known.path : location.pathname,",
  },
  {
    name: "不比路徑，記過的節點一律算舊的（切走又切回來要白等到過期）",
    find: "return !!known && known.path !== pageKey(location);",
    replace: "return !!known;",
  },
  {
    name: "送出重試期間切走仍照按（送出另一個對話的草稿）",
    find: "      if (unsent !== mine) return; // 文字已經還給使用者（例如切走了）：別再送，也別按另一個對話的送出鍵（那裡可能有草稿）\n",
    replace: "",
  },
  {
    name: "回覆寫完後切走仍接著送排隊訊息",
    find: "      if (seq !== resetSeq) return; // 等待期間換頁或闔上 → 本回合已被放棄\n",
    replace: "",
  },
  {
    name: "剛切走時寫新訊息沒先檢查網址（跟著舊佇列被清掉）",
    find: "    checkUrl(); // 剛切到別的對話：先放棄舊回合，這則才會送進眼前的對話，而不是跟著舊佇列被清掉\n",
    replace: "",
  },
  {
    name: "按送出鍵前沒先檢查網址（監看還沒輪到時送出另一個對話的草稿）",
    find: "      checkUrl();\n      if (unsent !== mine) return; // 文字已經還給使用者（例如切走了）：別再送，也別按另一個對話的送出鍵（那裡可能有草稿）\n",
    replace: "      if (unsent !== mine) return; // 文字已經還給使用者（例如切走了）：別再送，也別按另一個對話的送出鍵（那裡可能有草稿）\n",
  },
  {
    name: "回合收尾前沒先檢查網址（監看還沒輪到時把排隊訊息送進別的對話）",
    find: "      checkUrl(); // 要在 settle 之前：首訊轉址靠 phase 認出是同一回合，否則排隊的訊息會被清掉\n",
    replace: "",
  },
  {
    name: "平台自己改網址也算切走（剛寫的第一則訊息漏送）",
    find: "newToNew ? location.search === oldSearch : location.pathname === oldPath;",
    replace: "location.pathname === oldPath;",
  },
  {
    name: "從新對話頁點歷史面板切走不算切走（送出另一個對話的草稿）",
    find: "if (!samePlace && !becameConvo) leave(pickedFromHistory);",
    replace: "if (!samePlace && !(wasNonConvo && intoConvo)) leave(pickedFromHistory);",
  },
  {
    name: "首訊轉址後不更新節點所屬的對話（闔上再翻回要白等到過期）",
    find: "if (known.path === oldKey || isNewPage(known.path.split(\"?\")[0])) known.path = pageKey(location);",
    replace: "",
  },
  {
    name: "剛離開對話頁按 Enter 仍送出（之後進別的對話時日記停在舊內容）",
    find: "if (text && (hidden || noEditor)) {",
    replace: "if (text && noEditor) {",
  },
  {
    name: "同一個對話只換 query 也算切走（剛寫的訊息漏送）",
    find: "newToNew ? location.search === oldSearch : location.pathname === oldPath;",
    replace: "newToNew && location.search === oldSearch;",
  },
  {
    name: "不經面板換到別的對話不算切走（送出另一個對話的草稿）",
    find: "if (!samePlace && !becameConvo) leave(pickedFromHistory);",
    replace: "if (!samePlace && (wasNonConvo || !intoConvo || pickedFromHistory) && !becameConvo) leave(pickedFromHistory);",
  },
  {
    name: "離開對話頁不算切走（按下那一頁的送出鍵）",
    find: "if (!samePlace && !becameConvo) leave(pickedFromHistory);",
    replace: "if (!samePlace && !becameConvo && onOverlayPath()) leave(pickedFromHistory);",
  },
  {
    name: "既有對話忙碌中換頁也當成首訊轉址（排隊訊息送進別的對話）",
    find: "const becameConvo = wasNonConvo && intoConvo",
    replace: "const becameConvo = intoConvo",
  },
  {
    name: "回合收尾先回到可以送的狀態才檢查網址（首訊轉址時排隊訊息遺失）",
    find: "      checkUrl(); // 要在 settle 之前",
    replace: "      phase = \"idle\";\n      checkUrl(); // 要在 settle 之前",
  },
  {
    name: "鋪上對話後節點不改記成目前路徑（平台沿用節點時翻回要白等到過期）",
    find: "已換新\n    rememberNodes(nodes, false);",
    replace: "rememberNodes(nodes, true);",
  },
  {
    name: "換頁後不重啟網址監看（之後的換頁都認不得）",
    find: "    watchUrlChanges(); // 重新啟動 URL 監聽，確保 SPA 後續換頁仍可偵測\n",
    replace: "",
  },
  {
    name: "闔上期間換到新對話，翻回後不前置人設",
    find: "        personaSent = false; // 闔上期間換到新對話，翻回後的第一則也要前置人設（既有對話另有判斷擋住）\n",
    replace: "",
  },
  {
    name: "換到另一個新對話後不再前置人設",
    find: "    personaSent = false; // 新對話要重新前置人設\n",
    replace: "",
  },
  {
    name: "平台用 content-visibility:auto 的訊息取出空字串",
    find: "      .forEach((el) => { el.style.contentVisibility = \"visible\"; });\n",
    replace: "      .forEach(() => {});\n",
  },
  {
    name: "平台用 content-visibility:hidden 藏起來的內容被帶進日記",
    find: "      .filter((el) => getComputedStyle(el).contentVisibility === \"auto\")\n",
    replace: "      .filter(() => true)\n",
  },
  {
    name: "換頁後立刻從 popup 重新啟用，不先檢查網址（新對話第一則沒有人設）",
    find: "        if (bootComplete && overlay) checkUrl(); // 剛換頁、輪詢還沒輪到：先用切換前的狀態處理掉\n",
    replace: "",
  },
  {
    name: "內容還沒鋪好就把訊息送出（送進上一個對話的輸入框）",
    find: "    if (phase !== \"idle\") {\n",
    replace: "    if (phase === \"turn\") {\n",
  },
  {
    name: "新對話頁不等舊畫面換掉就送",
    find: "      if (!messageNodes().some(isLeftoverNode) && !document.querySelector(SELECTORS.stopBtn)) return settle();\n",
    replace: "      return settle();\n",
  },
  {
    name: "內容輪詢不先檢查網址（寫給前一個對話的訊息送進下一個）",
    find: "      checkUrl(); // 剛換頁、網址監看還沒輪到：交給它重來，別把舊畫面當成新對話鋪上去\n",
    replace: "",
  },
  {
    name: "平台又改一次新對話頁的網址時，丟掉還沒送出的訊息",
    find: "    queued.push(...kept);\n",
    replace: "",
  },
  {
    name: "還沒送出就切到別的對話，訊息跟著送過去",
    find: "    const kept = phase === \"loading\" && samePlace ? queued.splice(0) : [];\n",
    replace: "    const kept = phase === \"loading\" ? queued.splice(0) : [];\n",
  },
  {
    name: "留著要送的訊息又放回輸入框（同一句變兩份）",
    find: "&& samePlace ? queued.splice(0) : [];",
    replace: "&& samePlace ? queued.slice() : [];",
  },
  {
    name: "內容鋪好前寫的訊息，闔上或切走時無聲消失",
    find: "      pen.value = queued.concat(pen.value || []).join(\"\\n\");\n",
    replace: "",
  },
  {
    name: "放回輸入框時蓋掉寫到一半的字",
    find: "queued.concat(pen.value || [])",
    replace: "queued",
  },
  {
    name: "只有忙碌時轉址才改記節點路徑（在平台上聊第一則再翻回要白等到過期）",
    find: "    if (becameConvo) {\n",
    replace: "    if (becameConvo && busy) {\n",
  },
  {
    name: "在 /settings 把還留在頁面上的舊節點忘掉（鋪上前一個對話）",
    find: "    rememberNodes(messageNodes(), true);",
    replace: "    rememberNodes(onOverlayPath() ? messageNodes() : [], true);",
  },
  {
    name: "鋪好或收尾後仍當成不能送",
    find: "    phase = \"idle\";\n    current = null; // 回合結束",
    replace: "    current = null; // 回合結束",
  },
  {
    name: "鋪好或收尾後不送出排隊的訊息",
    find: "    if (queued.length) return startTurn(queued.shift());\n",
    replace: "",
  },
  {
    name: "瀏覽器上一頁當成平台轉址（排隊訊息送進別的對話）",
    find: "    if (isConversationPath(location.pathname)) historyTarget = location.pathname;\n",
    replace: "",
  },
  {
    name: "平台自己發的假 popstate 也當成使用者離開",
    find: "    if (!e.isTrusted) return;\n",
    replace: "",
  },
  {
    name: "輪詢時不記眼前的節點（逐字寫上去的回合換頁後被鋪進別的對話）",
    find: "      trackVisibleNodes();\n      if (unsent && unsent.look)",
    replace: "      if (unsent && unsent.look)",
  },
  {
    name: "啟動監看時不先記眼前的節點（剛開頁就切走認不得舊畫面）",
    find: "    trackVisibleNodes(); // 不等第一次輪詢：剛開頁就切走也要認得舊節點\n",
    replace: "",
  },
  {
    name: "hide-on-leave 失效（overlay 蓋死 /settings）",
    find: "    // 導航到非 overlay 頁（/settings、/login…）→ 隱藏日記，別蓋住頁面\n    if (!onOverlayPath()) {",
    replace: "      if (false) {",
  },
  {
    name: "回到對話頁不自動重現",
    find: "      overlay.classList.remove(\"rd-hidden\");\n      updateReopenVisibility();\n    }",
    replace: "        updateReopenVisibility();\n      }",
  },
  {
    name: "翻回按鈕失去 onOverlayPath guard（stale 按鈕可蓋設定頁）",
    find: "      } else if (onOverlayPath()) { // 非對話頁不重現（stale 按鈕不得把 overlay 蓋到設定頁上）",
    replace: "      } else {",
  },
  // 註：harness 的 chrome stub 有真 Chrome 的 self-echo 語意後，close 鈕的直接重啟與
  // storage onChanged 分支的重啟互為雙保險（真 Chrome 亦然）——單拔一條會被 echo 補位，
  // 故以複合突變驗整組機制。
  {
    name: "闔上後不重啟 URL 監看——直接與 echo 路徑整組失效（翻回按鈕不跟路由）",
    edits: [
      { find: "      watchUrlChanges(); // resetState 清了 urlWatchId：闔上期間仍要監看路由，翻回按鈕才會跟著顯示/隱藏\n", replace: "" },
      { find: "            watchUrlChanges(); // resetState 清了 urlWatchId：停用期間仍要監看路由，翻回按鈕才會跟著顯示/隱藏\n", replace: "" },
    ],
  },
  {
    name: "翻回/重新啟用後不重啟 URL 監看——直接與 echo 路徑整組失效（overlay 蓋死頁面）",
    edits: [
      { find: "        startIntro();\n        watchUrlChanges();\n      }\n      updateReopenVisibility();", replace: "        startIntro();\n      }\n      updateReopenVisibility();" },
      { find: "              watchUrlChanges(); // resetState 清了 urlWatchId，必須重啟才能繼續偵測 SPA 換頁\n", replace: "" },
    ],
  },
  {
    name: "staleness 檢查失效（換對話鋪錯內容）",
    find: "      const hasLeftovers = nodes.some(isLeftoverNode);",
    replace: "      const hasLeftovers = false;",
  },
  {
    name: "載入輪詢砍半（慢網路提早收攤）",
    find: "    const MAX_TRIES = 50;",
    replace: "    const MAX_TRIES = 24;",
  },
  {
    name: "載入逾時退回空白開場白（誤導）",
    find: "        ink(t(\"load_fail\"), \"rd-diary\");",
    replace: "        showIntroLine(pen);",
  },
  {
    name: "insertText 失敗不 fail-fast（回退假成功）",
    find: "      ink(t(\"insert_fail\"), \"rd-diary\");\n      return false;\n    }",
    replace: "    }",
  },
  {
    name: "放棄等待後停在不能送的狀態（之後寫的永遠送不出去）",
    find: "  function giveBack() {\n    phase = \"idle\";\n",
    replace: "  function giveBack() {\n",
  },
  {
    name: "寫進平台輸入框、還沒按到送出鍵就切走，文字不還給使用者",
    find: "    takeBackUnsent(moved);\n    unqueue();\n",
    replace: "    unqueue();\n",
  },
  {
    name: "切走時排隊的訊息留在佇列（闔上期間換頁不會放回輸入框）",
    find: "    takeBackUnsent(moved);\n    unqueue();\n",
    replace: "    takeBackUnsent(moved);\n",
  },
  {
    name: "人設沒送出去卻當成帶過了",
    find: "    if (mine.persona) personaSent = false; // 人設也沒送出去\n",
    replace: "",
  },
  {
    name: "送出失敗的那一則不還給使用者",
    find: "      line.remove(); // 送出失敗：連同排隊的都放回輸入框，不讓它只留在一換頁就清掉的畫面上\n      takeBackUnsent();\n",
    replace: "      line.remove();\n      unsent = null;\n",
  },
  {
    name: "按下送出鍵後仍當成沒送出（切走時同一句又放回輸入框）",
    find: "        btn.click();\n        sent();\n",
    replace: "        btn.click();\n",
  },
  {
    name: "改用 Enter 送出後一律當成沒送出",
    find: "      if (cleared()) return sent();\n",
    replace: "      return;\n",
  },
  {
    name: "改用 Enter 送出後一律當成已送出",
    find: "      if (cleared()) return sent();\n",
    replace: "      return sent();\n",
  },
  {
    name: "點目前這個對話，蓋掉剛點過的目標（排隊的字送錯對話）",
    find: " || link.pathname === location.pathname) return;",
    replace: ") return;",
  },
  {
    name: "舊輸入框清空後被換掉，仍當成已送出",
    find: "        if (ed.isConnected && cleared()) {",
    replace: "        if (cleared()) {",
  },
  {
    name: "很晚才清空時不看頁面上的新訊息（已送出的又放回日記）",
    find: "if (!unsure || newUserMessages(mine).length) return sent();",
    replace: "if (!unsure) return sent();",
  },
  {
    name: "等選字時換了對話，重置後仍收尾（送錯對話）",
    find: "checkUrl(); if (seq === resetSeq) settle();",
    replace: "checkUrl(); settle();",
  },
  {
    name: "關掉人設仍前置人設",
    find: "state.persona && !personaSent && !inExistingConvo",
    replace: "!personaSent && !inExistingConvo",
  },
  {
    name: "沒帶人設的那句沒送出，也當成人設還沒送（無痕對話重複前置）",
    find: "if (mine.persona) personaSent = false;",
    replace: "personaSent = false;",
  },
  {
    name: "日記的按鈕拿不到焦點（鍵盤無法操作）",
    find: " && active && active.closest(SELECTORS.editor)) {",
    replace: " && active) {",
  },
  {
    name: "記過的節點不清掉（剛來到新對話頁時清空，誤當成已送出）",
    find: "    lastRenderedNodes = new Map();\n    nodes.forEach(",
    replace: "    nodes.forEach(",
  },
  {
    name: "換到非對話頁也補建日記",
    find: "    if (!overlay) {\n      if (state.enabled && onOverlayPath()) {",
    replace: "    if (!overlay) {\n      if (state.enabled) {",
  },
  {
    name: "停用中進到對話頁沒有翻回按鈕",
    find: "      } else if (!state.enabled && onOverlayPath()) {\n        ensureReopenButton();\n        updateReopenVisibility();\n      }\n      return;",
    replace: "      }\n      return;",
  },
  {
    name: "排隊時的提示沒換成「回覆中」",
    find: "      queued.push(text);\n      pen.placeholder = t(\"pen_placeholder_busy\");",
    replace: "      queued.push(text);",
  },
  {
    name: "平台換掉輸入框時當成已送出",
    find: "        if (ed.isConnected && cleared()) {",
    replace: "        if (!ed.isConnected || cleared()) {",
  },
  {
    name: "等不到回覆、其實沒送出時照送下一則",
    find: "    if (takeBackUnsent()) return giveBack();\n",
    replace: "",
  },
  {
    name: "首訊轉址時沒記過的節點不算這個對話的（馬上開新對話會送回來）",
    find: "      trackVisibleNodes(); // 剛出現、還沒記過的（第一則和它的回覆）也是這個對話的\n",
    replace: "",
  },
  {
    name: "來到新對話頁時沒記過的節點不算舊的（送進上一個對話）",
    find: "    } else if (isNewPage(location.pathname)) {",
    replace: "    } else if (false) {",
  },
  {
    name: "設定頁上先換好的下一個對話被當成舊的",
    find: "    } else if (isNewPage(location.pathname)) {",
    replace: "    } else if (!intoConvo) {",
  },
  {
    name: "擴充失效的分頁照送（可能送進別的對話）",
    find: "    if (!extValid()) { // 認不出換頁、可能送進別的對話，也收不到回覆：不送\n",
    replace: "    if (false) {\n",
  },
  {
    name: "寫進平台輸入框後擴充失效仍按送出鍵",
    find: "      if (!extValid()) return; // 認不出換頁了沒，也不按\n",
    replace: "",
  },
  {
    name: "新對話頁上平台還在生成就送（按不到送出鍵）",
    find: " && !document.querySelector(SELECTORS.stopBtn)) return settle();",
    replace: ") return settle();",
  },
  {
    name: "新對話頁上不等平台生成完",
    find: " || (!inConvo && !!document.querySelector(SELECTORS.stopBtn));",
    replace: ";",
  },
  {
    name: "在 GPT 對話之間切換，把剛換好的訊息當成舊的（空等 15 秒）",
    find: "    } else if (isNewPage(location.pathname)) {",
    replace: "    } else if (!intoConvo && onOverlayPath()) {",
  },
  {
    name: "改去 GPT、專案頁不算切走（排隊的字送到那裡）",
    find: "const newToNew = isNewPage(oldPath) && isNewPage(location.pathname);",
    replace: "const newToNew = !isConversationPath(oldPath) && !intoConvo;",
  },
  {
    name: "按上一頁時不補記剛出現的訊息（送進上一頁以外的對話）",
    find: "    if (location.href !== lastUrl) rememberNewNodes(pageKey(new URL(lastUrl)));\n",
    replace: "",
  },
  {
    name: "上一頁的監聽比平台晚（換好的畫面被當成舊的）",
    find: "rememberNewNodes(pageKey(new URL(lastUrl)));\n  }, true);",
    replace: "rememberNewNodes(pageKey(new URL(lastUrl)));\n  });",
  },
  {
    name: "Enter 送出後馬上換掉輸入框，同一句又放回",
    find: "if (!mine || appearedOnPage(mine, moved)) return false;",
    replace: "if (!mine) return false;",
  },
  {
    name: "還沒按 Enter 就看頁面上有沒有同一句",
    find: "    return mine.entered && ",
    replace: "    return ",
  },
  {
    name: "頁面上本來就有同一句，當成已送出",
    find: ".filter((node) => !before.has(node));",
    replace: ";",
  },
  {
    name: "Enter 後只看一次輸入框清空了沒",
    find: "        if (beats < 5 || (current === mine && phase === \"turn\")) setTimeout(confirm, 100);\n",
    replace: "",
  },
  {
    name: "Enter 後沒有立刻看輸入框（收下後馬上切走，同一句又放回）",
    find: "      if (cleared()) return sent();\n",
    replace: "",
  },
  {
    name: "輸入框晚一點才清空就當成已送出（其實是換頁時換了內容，丟字）",
    find: "          if (!unsure || newUserMessages(mine).length) return sent();",
    replace: "          return sent();",
  },
  {
    name: "清空後一律要看到訊息才算送出（已送出的字又放回）",
    find: "const unsure = recentMove || beats >= 5;",
    replace: "const unsure = true;",
  },
  {
    name: "首訊轉址時只改記最近一個網址的節點（平台改過參數，下一句空等 15 秒）",
    find: " || isNewPage(known.path.split(\"?\")[0])) known.path",
    replace: ") known.path",
  },
  {
    name: "新對話頁等到逾時後不改記節點（每次翻開都再等 15 秒）",
    find: "        rememberNodes(nodes, false);\n      } else {",
    replace: "      } else {",
  },
  {
    name: "換掉輸入框後就不看訊息出現了沒（切走時同一句又放回）",
    find: "        if (appearedOnPage(mine)) return sent(); // 換掉輸入框的也看得出來\n",
    replace: "",
  },
  {
    name: "上一頁有訊息也當成分不出換好了沒（已送出的字又放回）",
    find: "recentMove = lastRenderedNodes.size ? null : setTimeout",
    replace: "recentMove = setTimeout",
  },
  {
    name: "過很久才清空也當成已送出（平台載入完才清空輸入框，丟字）",
    find: "const unsure = recentMove || beats >= 5;",
    replace: "const unsure = recentMove;",
  },
  {
    name: "剛來到新對話頁時馬上清空也當成已送出（換頁清空輸入框，丟字）",
    find: "const unsure = recentMove || beats >= 5;",
    replace: "const unsure = beats >= 5;",
  },
  {
    name: "翻開新的一頁前沒收回排隊的字（整頁重新載入，丟字）",
    find: "    leave();\n    const pen = overlay.querySelector(\"#rd-pen\");\n    if (pen.value) session",
    replace: "    const pen = overlay.querySelector(\"#rd-pen\");\n    if (pen.value) session",
  },
  {
    name: "翻開新的一頁前沒存下輸入框的字（整頁重新載入，丟字）",
    find: "    if (pen.value) sessionStorage.setItem(\"rd_pen\", pen.value);\n",
    replace: "",
  },
  {
    name: "還給輸入框後沒清掉存下的字（下次載入又冒出來）",
    find: "    sessionStorage.removeItem(\"rd_pen\");\n",
    replace: "",
  },
  {
    name: "焦點留在被蓋住的平台輸入框（接著寫的字打進看不見的地方）",
    find: "        (overlay.querySelector(\"#rd-cover\") || overlay.querySelector(\"#rd-pen\")).focus();\n",
    replace: "",
  },
  {
    name: "日記闔上時也搶焦點（平台上打不了字）",
    find: "if (overlay && !overlay.classList.contains(\"rd-hidden\") && active",
    replace: "if (overlay && active",
  },
  {
    name: "選字選到一半就送排隊的那句（打斷組字）",
    find: "if (queued.length && composing) {",
    replace: "if (false) {",
  },
  {
    name: "選完字沒再送排隊的那句",
    find: "pen.addEventListener(\"compositionend\", () => { composing = false; });",
    replace: "",
  },
  {
    name: "等選字時換了對話仍照送（送錯對話）",
    find: "setTimeout(() => { checkUrl(); if (seq === resetSeq) settle(); }, 100);",
    replace: "setTimeout(settle, 100);",
  },
  {
    name: "寫進平台後晚一步才還焦點（正在打的字混進送出的句子）",
    find: "      overlay.querySelector(\"#rd-pen\").focus(); // 等 focusin",
    replace: "      // 等 focusin",
  },
  {
    name: "日記出現時不拿焦點（開場白寫完前打的字不見）",
    find: "    pen.focus(); // 平台可能早就",
    replace: "    // 平台可能早就",
  },
  {
    name: "正文以 You said 開頭也當成平台標籤（日記少了開頭幾個字）",
    find: "[^\\S\\n]*(?::|\\n|$)\\s*/i",
    replace: "\\s*:?\\s*/i",
  },
  {
    name: "按 Enter 時沒先把焦點放回平台輸入框（有的平台不收，每則都送不出去）",
    find: "      ed.focus(); // 有的平台",
    replace: "      // 有的平台",
  },
  {
    name: "按完 Enter 沒把焦點還給日記",
    find: "        )\n      );\n      overlay.querySelector(\"#rd-pen\").focus();\n",
    replace: "        )\n      );\n",
  },
  {
    name: "選字選到一半就改用 Enter 送出（打斷組字）",
    find: "if (composing) { // 下面要借用焦點",
    replace: "if (false) { // 下面要借用焦點",
  },
  {
    name: "沒收下又收下了仍放回（已送出的字又出現）",
    find: "unsent = refused ? mine : null;",
    replace: "if (refused) unsent = mine;",
  },
  {
    name: "離開時字存走了、舊頁還留一份（上一頁回來又冒出來）",
    find: "    pen.value = \"\";\n  });\n",
    replace: "  });\n",
  },
  {
    name: "按上一頁還原舊頁時沒放回沒送出的字",
    find: "if (e.persisted && overlay && overlay.isConnected) restorePen();",
    replace: "",
  },
  {
    name: "按下送出鍵就當成已送出（平台沒收時丟字）",
    find: "      setTimeout(watch, 3000);\n",
    replace: "",
  },
  {
    name: "闔上日記後一直輪詢平台收下了沒（按送出鍵的）",
    find: "if (current !== mine || phase !== \"turn\") return; // 回合結束",
    replace: "if (unsent !== mine && (current !== mine || phase !== \"turn\")) return; // 回合結束",
  },
  {
    name: "不到 3 秒就回完，收尾前不看有沒有收下（字不見）",
    find: "      if (current && current.look) current.look();",
    replace: "      ",
  },
  {
    name: "輸入框沒清空就當成沒收，不看頁面上的新訊息",
    find: "(left === wrote || sameText(left, text)) && !newUserMessages(mine).length;",
    replace: "(left === wrote || sameText(left, text));",
  },
  {
    name: "沒收下時只認寫入後的樣子（晚一點整理、放回原文就不還）",
    find: "(left === wrote || sameText(left, text)) && !newUserMessages(mine).length;",
    replace: "left === wrote && !newUserMessages(mine).length;",
  },
  {
    name: "沒收下時不認寫入後的樣子（認不出的整理就不還）",
    find: "(left === wrote || sameText(left, text)) && !newUserMessages(mine).length;",
    replace: "sameText(left, text) && !newUserMessages(mine).length;",
  },
  {
    name: "按下 aria-disabled 的送出鍵",
    find: "btn && !btn.disabled && btn.getAttribute(\"aria-disabled\") !== \"true\"",
    replace: "btn && !btn.disabled",
  },
  {
    name: "選字旗標卡住（排隊的句子永遠送不出去）",
    find: "    composing = false; // 走到這裡",
    replace: "    // 走到這裡",
  },
  {
    name: "換了網址還看眼前的畫面，把沒收下的那句當成已送出（切走時丟字）",
    find: "      if (location.href !== lastUrl) return;\n      const box",
    replace: "      const box",
  },
  {
    name: "只在 3 秒時看一次有沒有收下（更晚才失敗時丟字）",
    find: "      setTimeout(watch, 100);\n    };\n    const sent",
    replace: "      if (unsent === mine) setTimeout(watch, 100);\n    };\n    const sent",
  },
  {
    name: "下一句開始後仍盯著上一句（把下一句的狀態清掉）",
    find: "(current !== mine || phase !== \"turn\")",
    replace: "(phase !== \"turn\")",
  },
  {
    name: "平台把字改回去也當成寫進去了（字不見，或送出舊草稿）",
    find: "const ours = sameText(now, text) || (!!now && now === wrote && (now !== was || again));",
    replace: "const ours = sameText(now, text) || (!!now && now === wrote);",
  },
  {
    name: "平台晚一點才把字放進來，不等就放棄",
    find: "if ((!now || now === was) && attempts++ < 10) setTimeout(trySend, 50);",
    replace: "",
  },
  {
    name: "平台整理過格式的同一句認不出來（永遠送不出去）",
    find: "const ours = sameText(now, text) || (!!now && now === wrote && (now !== was || again));",
    replace: "const ours = now === squash(text) || (!!now && now === wrote && (now !== was || again));",
  },
  {
    name: "平台晚一點才放進來又沒收下，不還給使用者",
    find: "      wrote = now;\n",
    replace: "",
  },
  {
    name: "已由別的方式送出，當場不看頁面（切走後又放回）",
    find: "        if (appearedOnPage(mine)) return sent();\n        // 還是",
    replace: "        // 還是",
  },
  {
    name: "只差符號的也當成同一句（送出別的草稿，或把已送出的字又放回）",
    find: "const plain = (s) => squash(s)",
    replace: "const plain = (s) => (s.replace(/[^\\p{L}\\p{N}]/gu, \"\") || s)",
  },
  {
    name: "清單記號不剝掉（整理過格式的同一句認不出來）",
    find: "    [/^\\s*(?:>+\\s+)*(?:(?:\\d+[.)]|[-*+]|#{1,6})\\s+)?(?:\\[[ x]\\]\\s+)?/gim, \"\"], // 引言、清單、標題、待辦\n",
    replace: "",
  },
  {
    name: "粗體等成對的記號不剝掉（整理過格式的同一句認不出來）",
    find: "    [/(?<![a-z0-9])(\\*{1,3}|_{1,3}|~~)([*_~`]{0,3}[^\\s*_~`].{0,200}?)(?<=\\S)\\1(?![a-z0-9])/gi, \"$2\"], // 粗體、斜體、刪除線。裡面要有字：「***」不是斜體的「*」。限長：找不到收尾時不會每次都掃完整行\n",
    replace: "",
  },
  {
    name: "程式碼圍欄不剝掉（整理過格式的同一句認不出來）",
    find: "    [/^\\s*```.*$/gm, \"\"], // 程式碼圍欄\n",
    replace: "",
  },
  {
    name: "連結網址不剝掉（整理過格式的同一句認不出來）",
    find: "    [/\\[([^\\]\\n]*)\\]\\([^)\\s]*\\)/g, \"$1\"], // 連結\n",
    replace: "",
  },
  {
    name: "不記上次寫入的樣子（認不出的同一句重送不出去）",
    find: "if (wrote !== was) lastWrite = { text, wrote };",
    replace: "",
  },
  {
    name: "別的句子也沿用上次寫入的樣子（送出上一句）",
    find: "lastWrite.text === text && ",
    replace: "",
  },
  {
    name: "輸入框被清空也當成寫進去了（字不見）",
    find: "|| (!!now && now === wrote",
    replace: "|| (now === wrote",
  },
  {
    name: "舊草稿包含這一句就照送（送出舊草稿）",
    find: "const ours = sameText(now, text) || (!!now && now === wrote && (now !== was || again));",
    replace: "const ours = now.includes(squash(text)) || (!!now && now === wrote && (now !== was || again));",
  },
  {
    name: "一般載入也重放一次（剛放回的字被清掉）",
    find: "if (e.persisted && overlay && overlay.isConnected) restorePen();",
    replace: "if (overlay && overlay.isConnected) restorePen();",
  },
  {
    name: "已判定沒收下，切走時又拿別的對話來比（那裡有同一句就丟字）",
    find: "      mine.entered = false; // 這裡已經看過頁面，歸還時不必再拿別的對話來比\n",
    replace: "",
  },
  {
    name: "還給使用者後仍盯著那一句（按上一頁還原後又還一次）",
    find: "    current = null; // 已經還了，別再盯（整頁離開後可能按上一頁還原，本回合還在）\n",
    replace: "",
  },
  {
    name: "擴充失效後切走，仍拿目的地的畫面判斷送出了沒（丟字）",
    find: "        if (location.href !== lastUrl) return; // 擴充失效、認不出換頁：眼前可能是別的對話，不拿它來判斷，之後還給使用者\n",
    replace: "",
  },
  {
    name: "Enter 後看輸入框前沒先檢查網址（切走又馬上切回，丟字）",
    find: "        checkUrl();\n        if (unsent !== mine) return;\n",
    replace: "        if (unsent !== mine) return;\n",
  },
  {
    name: "輸入框被換成別的草稿仍按送出鍵",
    find: "const ours = sameText(now, text) || (!!now && now === wrote && (now !== was || again));",
    replace: "const ours = box !== ed || sameText(now, text) || (!!now && now === wrote && (now !== was || again));",
  },
  {
    name: "同一個輸入框的內容被換成別的草稿仍按送出鍵",
    find: "const ours = sameText(now, text) || (!!now && now === wrote && (now !== was || again));",
    replace: "const ours = sameText(now, text) || (!!now && (now !== was || again));",
  },
  {
    name: "輸入框被換掉一律不送（字有跟過去也不送）",
    find: "const ours = sameText(now, text) || (!!now && now === wrote && (now !== was || again));",
    replace: "const ours = box === ed && (sameText(now, text) || (now === wrote && (now !== was || again)));",
  },
  {
    name: "平台自動整理格式後就認不出是自己寫的（永遠送不出去）",
    find: "      wrote = squash(ed.textContent);\n      if (wrote",
    replace: "      if (wrote",
  },
  {
    name: "輸入框清空時沒看頁面上是不是已經送出（同一句又放回）",
    find: "        if (!now) mine.entered = true;",
    replace: "",
  },
  {
    name: "新對話頁之間參數不同也不算切走（無痕寫的字送進一般對話）",
    find: "newToNew ? location.search === oldSearch : location.pathname === oldPath;",
    replace: "newToNew || location.pathname === oldPath;",
  },
  {
    name: "無痕對話開新對話、畫面還沒換好就送（送進舊的無痕對話）",
    find: "return isNewPage(pathname) ? pathname + search : pathname;",
    replace: "return pathname;",
  },
  {
    name: "失效分頁提示前沒收回還沒送出的那一則",
    find: "    takeBackUnsent();\n    giveBack();\n    ink(t(\"stale_tab\")",
    replace: "    giveBack();\n    ink(t(\"stale_tab\")",
  },
  {
    name: "送出失敗後停在回合中",
    find: "      takeBackUnsent();\n      giveBack();\n",
    replace: "",
  },
  {
    name: "沒有輸入框可送時不把字還給使用者（吞字）",
    find: "      pen.value += (pen.value && \"\\n\") + raw;\n",
    replace: "",
  },
  {
    name: "先檢查網址才拿走這一則（剛放回的排隊文字被清掉）",
    edits: [
      { find: "    pen.value = \"\"; // 先拿走這一則：checkUrl 可能把排隊的文字放回輸入框，那些要留著\n", replace: "" },
      { find: "    const hidden = overlay.classList", replace: "    pen.value = \"\";\n    const hidden = overlay.classList" },
    ],
  },
  {
    name: "送出失敗時排隊的訊息無聲消失",
    find: "      takeBackUnsent();\n      giveBack();\n",
    replace: "      takeBackUnsent();\n      phase = \"idle\";\n      queued.length = 0;\n",
  },
  {
    name: "放回好幾句後輸入框不長高",
    find: "      pen.value = queued.concat(pen.value || []).join(\"\\n\");\n      fitPen();\n",
    replace: "      pen.value = queued.concat(pen.value || []).join(\"\\n\");\n",
  },
  {
    name: "送出後輸入框不縮回",
    find: "    fitPen();\n    if (!text) return;\n",
    replace: "    if (!text) return;\n",
  },
  {
    name: "輸入框高度沒算框線（一直有捲軸）",
    find: "pen.scrollHeight + border",
    replace: "pen.scrollHeight",
  },
  {
    name: "擴充失效後停在等待狀態（寫的訊息無聲消失）",
    find: "        return warnStaleTab();\n      }\n      const seq",
    replace: "        return;\n      }\n      const seq",
  },
  {
    name: "重鋪前不檢查網址（剛寫的訊息在新對話頁被丟掉）",
    find: "      checkUrl(); // 這段時間又換了頁、網址監看還沒輪到：交給它重來\n",
    replace: "",
  },
  {
    name: "平台還在生成就送出下一句（送不出去，或同一則回覆寫兩次）",
    find: "        if (trackStreamingTimer) return; // 那時才算鋪好\n",
    replace: "",
  },
  {
    name: "生成完重鋪後不送出等待中的訊息",
    find: "        renderExisting(messageNodes());\n        settle();\n",
    replace: "        renderExisting(messageNodes());\n",
  },
  {
    name: "追蹤生成時擴充失效，等待中的訊息卡住",
    find: "        trackStreamingTimer = null;\n        return warnStaleTab();\n",
    replace: "        trackStreamingTimer = null;\n        return;\n",
  },
  {
    name: "擴充失效時照送等待中的訊息（可能已經換頁）",
    find: "    giveBack();\n    ink(t(\"stale_tab\")",
    replace: "    settle();\n    ink(t(\"stale_tab\")",
  },
  {
    name: "追蹤生成時路徑一變就不再追（馬上切回來會永遠等待）",
    find: "      if (location.pathname !== trackedPath) return;\n",
    replace: "      if (location.pathname !== trackedPath) { clearInterval(trackStreamingTimer); return; }\n",
  },
  {
    name: "等回覆時擴充失效，回合不收尾（之後的訊息無聲消失）",
    find: "        unqueue(); // 等不到回覆也就不知道何時能送下一則：還給使用者\n        return finish(timer, waiting, t(\"stale_tab\"));\n",
    replace: "        clearInterval(timer);\n        return;\n",
  },
  {
    name: "擴充失效時同一句提示出現兩次",
    find: "        unqueue(); // 等不到回覆也就不知道何時能送下一則：還給使用者\n",
    replace: "",
  },
  {
    name: "日記重新顯示時不補算輸入框高度",
    find: "  function startIntro() {\n    fitPen();\n",
    replace: "  function startIntro() {\n",
  },
  {
    name: "不認平台側邊欄的點擊（閒置的新對話頁內容鋪進既有對話）",
    find: "    historyTarget = link.pathname;\n",
    replace: "",
  },
  {
    name: "只認直接點在連結上（點到連結裡的文字就漏掉）",
    find: "e.target.closest && e.target.closest(\"a[href]\")",
    replace: "e.target.matches(\"a[href]\") && e.target",
  },
  {
    name: "220 拍逾時失去 !streaming（思考中被誤判無回應）",
    find: "        if (ticks > 220 && !streaming) return finish(timer, waiting, null);",
    replace: "        if (ticks > 220) return finish(timer, waiting, null);",
  },
  {
    name: "400 拍安全網失去 !streaming（長生成被腰斬）",
    find: "      if (ticks > 400 && !streaming) return finish(timer, waiting, lastText);",
    replace: "      if (ticks > 400) return finish(timer, waiting, lastText);",
  },
  {
    name: "outermost 去巢狀失效（同訊息渲染兩次）",
    find: "  function outermost(nodeList) {\n    const arr = Array.from(nodeList);",
    replace: "  function outermost(nodeList) {\n    return Array.from(nodeList);\n    // eslint-disable-next-line no-unreachable\n    const arr = Array.from(nodeList);",
  },
  {
    name: "開書防連點失效（開場白重複）",
    find: "    if (openBookTimer) return; // 動畫進行中：忽略連點，避免重複計時器與重複 startIntro",
    replace: "",
  },
  {
    name: "buildOverlay 不清殘留 overlay（擴充重載雙層）",
    find: "    const stale = document.getElementById(\"rd-overlay\");\n    if (stale) stale.remove();",
    replace: "",
  },
  {
    name: "翻回按鈕回退為重用殘留節點（死 closure）",
    find: "    const stale = document.getElementById(\"rd-reopen\");\n    if (stale) stale.remove();",
    replace: "    const staleReuse = document.getElementById(\"rd-reopen\");\n    if (staleReuse) return staleReuse;",
  },
  {
    name: "窺視鈕失去右鍵 guard（右鍵永久隱藏）",
    find: "      if (e.button !== 0) return; // 只允許滑鼠左鍵／觸控；右鍵會跳出選單干擾 pointerup 還原，導致永久隱藏",
    replace: "",
  },
  {
    name: "窺視鈕失去視窗失焦還原（alt-tab 永久隱藏）",
    find: "      window.addEventListener(\"blur\", peekRestore);",
    replace: "",
  },
  {
    name: "finish 不搶回焦點（輸入打進底層編輯器）",
    find: "      if (pen && phase === \"idle\") pen.focus();\n",
    replace: "",
  },
  {
    name: "IME 組字守門移除（組字中 Enter 誤送出）",
    find: "      if (e.isComposing || e.keyCode === 229) return;",
    replace: "",
  },
  {
    name: "Shift+Enter 守門移除（換行變誤送出）",
    find: "      if (e.key === \"Enter\" && !e.shiftKey) {",
    replace: "      if (e.key === \"Enter\") {",
  },
  {
    name: "死送 120 拍逾時移除（busy 永遠卡住）",
    find: "        else if (ticks > 120) return finish(timer, waiting, null);",
    replace: "",
  },
  {
    name: "trackIfStreaming 失效（載入中串流不再補渲染）",
    find: "    if (!document.querySelector(SELECTORS.stopBtn)) return; // 沒在串流就不用追",
    replace: "    return;",
  },
  {
    name: "語言切換不重套字串（applyI18n 前的 setLocale 移除）",
    find: "          _i18n.setLocale(_i18n.resolveLocale(changes.language.newValue, uiLang));",
    replace: "",
  },
  {
    name: "歷史標題去重 regex 退化 \\s+ → \\s*（「哈哈哈哈」誤切）",
    find: "  const DUP_TITLE_RE = /^(.{2,}?)\\s+\\1$/;",
    replace: "  const DUP_TITLE_RE = /^(.{2,}?)\\s*\\1$/;",
  },
  // 註：safeSameOriginPath 的「壞開」方向（不驗直接放行）在夾具可及範圍內不可觀測——
  // historyItem selector 限定 href^="/chat/"，餵不進 javascript:/跨源 href；該方向由 live 手測把關。
  // 此處驗「壞閉」方向（守門壞掉全擋）：孤兒對話將永遠無法 hard-reload。
  {
    name: "safeSameOriginPath 壞閉（歷史 fallback 全被擋）",
    find: "      if (u.origin === location.origin && u.protocol === \"https:\") {",
    replace: "      if (false) {",
  },
  {
    name: "cleanText 改用 textContent（多段落黏成一行）",
    find: "(clone.innerText || \"\")",
    replace: "(clone.textContent || \"\")",
  },
  {
    name: "ink 動畫後不合併 span（DOM 節點累積）",
    find: "        setTimeout(() => { if (line.isConnected) line.textContent = text; }, 500);",
    replace: "",
  },
  {
    name: "重載對話不剝人設前綴（隱藏指令當成使用者親寫顯示）",
    find: "      if (isUser) text = stripPersonaPrefix(text);\n",
    replace: "",
  },
  {
    name: "trackIfStreaming 失去換頁守門（誤把新對話 DOM 當本回合結果渲染）",
    find: "      if (location.pathname !== trackedPath) return;\n",
    replace: "",
  },
  {
    name: "歷史標題去重失去長度上限（超長標題災難性回溯卡主執行緒）",
    find: "      title = sliceKeepingSurrogates(title, HISTORY_TITLE_SCAN_MAX);\n",
    replace: "",
  },
  {
    name: "標題截斷切碎代理對（emoji 標題尾端出現孤兒 surrogate）",
    find: "    return lastCode >= 0xd800 && lastCode <= 0xdbff ? cut.slice(0, -1) : cut;",
    replace: "    return cut;",
  },
  {
    name: "cleanText 不再正規化 NBSP（人設前綴比對失效、隱藏指令外洩）",
    find: "(clone.innerText || \"\").replace(/\\u00A0/g, \" \")",
    replace: "(clone.innerText || \"\")",
  },
  {
    name: "等到逾時仍把排隊的字送出去（送進上一個對話）",
    find: "      if (notReady) unqueue();\n",
    replace: "",
  },
  {
    name: "新對話頁只是還在生成，等到逾時也把排隊的字退回輸入框",
    find: "const notReady = hasLeftovers || (inConvo && !nodes.length);",
    replace: "const notReady = isStale || (inConvo && !nodes.length);",
  },
  {
    name: "載入失敗時仍把排隊的字送出去（舊訊息已消失、輸入框還是上一個對話的）",
    find: "const notReady = hasLeftovers || (inConvo && !nodes.length);",
    replace: "const notReady = hasLeftovers;",
  },
  {
    name: "書封還蓋著就把焦點給日記輸入框（按 Enter 送出看不見的草稿）",
    find: "(overlay.querySelector(\"#rd-cover\") || overlay.querySelector(\"#rd-pen\")).focus();",
    replace: "overlay.querySelector(\"#rd-pen\").focus();",
  },
  {
    name: "書封還蓋著也能送出（看不見的草稿）",
    find: "    if (overlay.querySelector(\"#rd-cover\")) return; // 書封還蓋著（例如",
    replace: "    // 書封還蓋著（例如",
  },
  {
    name: "分隔線不剝掉（整理過格式的同一句認不出來）",
    find: "    [/^\\s*([-*_])\\1{2,}\\s*$/gm, \"\"], // 分隔線\n",
    replace: "",
  },
  {
    name: "字中間的星號也當成粗體記號（2*3 當成 23）",
    find: "    [/(?<![a-z0-9])(",
    replace: "    [/\\*(?=\\d)/g, \"\"],\n    [/(?<![a-z0-9])(",
  },
  {
    name: "成對記號不看兩側是不是字母數字（2*3*4 當成 234）",
    edits: [
      { find: "    [/(?<![a-z0-9])(", replace: "    [/(" },
      { find: "\\1(?![a-z0-9])/gi", replace: "\\1/gi" },
    ],
  },
  {
    name: "成對記號的內文不限長（很長的一行讓分頁卡住）",
    find: ".{0,200}?)",
    replace: ".*?)",
  },
  {
    name: "頁面上的訊息整理過格式就認不出來（闔上再翻開，已送出的字又出現）",
    find: "return (!mine.persona || written !== shown) && sameText(squash(written), mine.text);",
    replace: "return false;",
  },
  {
    name: "頁面上只要多出訊息就當成送出了（換到別的對話時丟字）",
    find: "return (!mine.persona || written !== shown) && sameText(squash(written), mine.text);",
    replace: "return !!shown;",
  },
  {
    name: "比對頁面上的訊息時沒去掉人設（第一則已送出的字又出現）",
    find: "sameText(squash(written), mine.text)",
    replace: "sameText(squash(shown), mine.text)",
  },
  {
    name: "別的對話裡剛好有一樣的一句就當成送出了，不看有沒有帶人設（丟字）",
    find: "(!mine.persona || written !== shown) && ",
    replace: "",
  },
  {
    name: "沒帶人設送出的也要頁面上有人設才認得（已送出的字又出現）",
    find: "(!mine.persona || written !== shown) && ",
    replace: "written !== shown && ",
  },
  {
    name: "等到逾時就改寫輸入框，不等使用者選完字",
    find: "      if (notReady && queued.length && composing) return; // 改寫輸入框會打斷使用者正在選的字：等選完\n",
    replace: "",
  },
  {
    name: "排版符號不換回原本的寫法（箭頭、引號整理過就認不出來）",
    find: ".replace(/[→←⇒…—×≠±“”‘’«»]/g, (c) => TYPOGRAPHY[c]);",
    replace: ";",
  },
  {
    name: "只認全部整理過的樣子（只整理一部分就認不出來）",
    find: "all.concat(all.map((s) => s.replace(find, to)))",
    replace: "all.map((s) => s.replace(find, to))",
  },
  {
    name: "空的輸入框也算同一句（只有格式記號的字被清空時丟字）",
    find: "    if (!inBox) return false;\n",
    replace: "",
  },
  {
    name: "闔上日記後不再看平台收下了沒（已送出的字又放回）",
    find: "      if (unsent && unsent.look) unsent.look(); // 闔上日記後只剩這裡還會看平台收下了沒\n",
    replace: "",
  },
  {
    name: "闔上日記後一直輪詢平台收下了沒（按 Enter 的）",
    find: "if (beats < 5 || (current === mine && phase === \"turn\"))",
    replace: "if (true)",
  },
  {
    name: "Enter 後 0.5 秒內闔上就不再數時間（平台換上新內容清空輸入框，丟字）",
    find: "if (beats < 5 || (current === mine && phase === \"turn\"))",
    replace: "if (current === mine && phase === \"turn\")",
  },
  {
    name: "回合結束後還抓著那個對話的節點",
    find: "    current = null; // 回合結束，不再抓著這個對話的節點\n",
    replace: "",
  },
  {
    name: "闔上日記後還抓著那個對話的節點",
    find: "    phase = \"idle\";\n    current = null;\n",
    replace: "    phase = \"idle\";\n",
  },
  {
    name: "切到別的對話，那裡只差格式的一句當成已送出（丟字）",
    find: "      if (moved || (mine.convo && mine.convo !== location.pathname)) return false;\n",
    replace: "",
  },
  {
    name: "切走時沒說已經換了對話（只差格式的一句當成已送出，丟字）",
    find: "    takeBackUnsent(moved);\n",
    replace: "    takeBackUnsent();\n",
  },
  {
    name: "Enter 後第 5 次看完，網址監看還當成很快清空（丟字）",
    find: "const unsure = recentMove || beats >= 5;",
    replace: "const unsure = recentMove || beats > 5;",
  },
  {
    name: "整頁離開前沒再看一次平台收下了沒（已送出的字又放回）",
    find: "    if (unsent && unsent.look) unsent.look(); // 上次網址監看之後平台才收下的（例如闔上日記後，使用者自己在平台按了送出）\n",
    replace: "",
  },
  {
    name: "整串記號當成格式（寫「***」，送出舊草稿「*」）",
    find: "([*_~`]{0,3}[^\\s*_~`].{0,200}?)",
    replace: "(?=\\S)(.{1,200}?)",
  },
  {
    name: "網址監看沒看到的換頁，不自己比網址（擴充失效、馬上重新整理時丟字）",
    find: "(moved || (mine.convo && mine.convo !== location.pathname))",
    replace: "(moved)",
  },
  {
    name: "從新對話頁點連結切走的，不算換了對話（只差格式的一句當成已送出，丟字）",
    find: "(moved || (mine.convo && mine.convo !== location.pathname))",
    replace: "(mine.convo && mine.convo !== location.pathname)",
  },
  {
    name: "暫時路徑也當成既有對話（轉址後認不出已送出的字，又放回）",
    find: "const settled = !isNewPage(location.pathname) && !isPendingConversationPath(location.pathname);",
    replace: "const settled = !isNewPage(location.pathname);",
  },
  {
    name: "新對話頁也記成對話（畫面上還有上一頁的訊息時，轉址後認不出已送出的字，又放回）",
    find: "const settled = !isNewPage(location.pathname) && !isPendingConversationPath(location.pathname);",
    replace: "const settled = !isPendingConversationPath(location.pathname);",
  },
  {
    name: "專案、GPT 裡的對話沒記下寫在哪裡（換頁後只差格式的一句當成已送出，丟字）",
    find: "settled && (inExistingConvo || before.size) ?",
    replace: "settled && inExistingConvo ?",
  },
  {
    name: "GPT、專案頁的第一則也記成對話（轉址後認不出已送出的字，又放回）",
    find: "settled && (inExistingConvo || before.size) ?",
    replace: "settled ?",
  },
  {
    name: "平台自己轉址也當成使用者切走（GPT 頁第一則已送出的字又放回）",
    find: "if (!samePlace && !becameConvo) leave(pickedFromHistory);",
    replace: "if (!samePlace && !becameConvo) leave(true);",
  },
  {
    name: "行內程式碼的記號沒列進格式整理",
    find: "    [/(?<![a-z0-9`])(`+)(?!`)(.{1,200}?)(?<!`)\\1(?![a-z0-9`])/gi, \"$2\"],",
    replace: "   ",
  },
  {
    name: "行內程式碼裡只有記號的（`*`）認不出來",
    find: "(`+)(?!`)(.{1,200}?)",
    replace: "(`+)(?!`)([*_~]{0,3}[^\\s*_~`].{0,200}?)",
  },
  {
    name: "連續的反引號每個位置都試一次（很長的一行讓分頁卡住）",
    find: "(?<![a-z0-9`])(`+)(?!`)(.{1,200}?)(?<!`)\\1(?![a-z0-9`])",
    replace: "(?<![a-z0-9])(`+)([*_~`]{0,3}[^\\s*_~`].{0,200}?)(?<=\\S)\\1(?![a-z0-9])",
  },
];

function sh(cmd) {
  return execSync(cmd, { cwd: ROOT, encoding: "utf8" }).trim();
}

// 前置檢查：content.js 必須乾淨（腳本靠 git checkout 還原）
if (sh("git status --porcelain -- content.js") !== "") {
  console.error("✖ content.js 有未提交變更，mutation check 需要乾淨的 content.js（會用 git checkout 還原）");
  process.exit(2);
}

const original = fs.readFileSync(TARGET, "utf8");

// 收尾還原保證：例外、SIGINT、SIGTERM 都把 content.js 還原，絕不留突變在工作樹
let mutationOnDisk = false;
function restore() {
  if (mutationOnDisk) {
    fs.writeFileSync(TARGET, original);
    mutationOnDisk = false;
  }
}
process.on("exit", restore);
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => { restore(); process.exit(130); });
}

// 綠色基準：套件本來就紅的話，每隻突變都會「假 killed」→ 先驗未突變版必須全綠
{
  const base = spawnSync(process.execPath, TEST_CMD, { cwd: ROOT, encoding: "utf8" });
  if (base.status !== 0) {
    console.error("✖ 基準測試（未突變）已經是紅的——先修測試再跑 mutation check，否則結果無意義");
    process.exit(2);
  }
  console.log("✅ 基準測試全綠，開始突變");
}

const [part, parts] = (process.argv[2] || "1/1").split("/").map(Number);
if (!(Number.isInteger(part) && Number.isInteger(parts) && part >= 1 && part <= parts)) {
  console.error("✖ 分份要寫成 第幾份/共幾份，例如 1/4");
  process.exit(2);
}

const survivors = [];
const results = [];

for (const [i, m] of MUTATIONS.entries()) {
  const edits = m.edits || [{ find: m.find, replace: m.replace }];
  let mutated = original;
  for (const e of edits) {
    const count = mutated.split(e.find).length - 1;
    if (count !== 1) {
      console.error(`✖ [${i + 1}] 突變樣式非唯一（count=${count}）：${m.name} :: ${e.find.slice(0, 50)}`);
      process.exit(2);
    }
    mutated = mutated.replace(e.find, e.replace);
  }
  if (i % parts !== part - 1) continue; // 樣式對不對得上，每一份都檢查全部
  let run;
  try {
    mutationOnDisk = true;
    fs.writeFileSync(TARGET, mutated);
    run = spawnSync(process.execPath, TEST_CMD, { cwd: ROOT, encoding: "utf8" });
  } finally {
    restore(); // 原內容直接寫回（不依賴 git 狀態），例外也保證還原
  }
  const killed = run.status !== 0;
  results.push({ name: m.name, killed });
  console.log(`${killed ? "🗡  killed " : "🧟 SURVIVED"}  [${i + 1}/${MUTATIONS.length}] ${m.name}`);
  if (!killed) survivors.push(m.name);
}

console.log(`\n=== mutation check：${results.length - survivors.length}/${results.length} killed ===`);
if (survivors.length) {
  console.error("倖存突變（保護沒有測試把關）：");
  for (const s of survivors) console.error("  - " + s);
  process.exit(1);
}
console.log("全部突變被殺掉：SPA 測試對每條保護都有效把關。");
