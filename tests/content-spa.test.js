// tests/content-spa.test.js — content.js SPA/DOM 行為的單元測試
//
// 覆蓋 fix-loop 補回的 main 加固保護（WORKLOG 2026-07-12）：每條保護至少一個
// 行為級測試，透過 tests/helpers/content-harness.js 的 jsdom＋假時鐘決定性驅動。
// 突變驗證：scripts/mutation-check.js 會逐一破壞這些保護、確認本檔會轉紅。
/* global WeakRef */
"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const v8 = require("node:v8");
const vm = require("node:vm");
const { createHarness, messages, claudePlatform } = require("./helpers/content-harness.js");

const zh = messages.zh_TW;

// 不必在啟動時加 --expose-gc
v8.setFlagsFromString("--expose-gc");
const collectGarbage = vm.runInNewContext("gc");

// 便利斷言：feed 內某行文字包含指定字串
function feedIncludes(h, snippet) {
  return h.feedTexts().some((t) => t.includes(snippet));
}

describe("啟動與 URL 監看", () => {
  it("在對話頁啟動：建立 overlay 並鋪上既有對話", () => {
    const h = createHarness({
      beforeLoad: (win, page) => {
        page.addUserMsg("你好");
        page.addResponse("哈囉，這是回覆");
      },
    });
    assert.ok(h.overlay(), "overlay 應建立");
    h.clock.tick(400);
    assert.deepEqual(h.feedTexts(), ["你好", "哈囉，這是回覆"]);
    h.cleanup();
  });

  it("初載於 /settings（非 overlay 路由）：不建 overlay；SPA 導回對話頁後補建", () => {
    const h = createHarness({
      url: "https://claude.ai/settings",
      beforeLoad: (win, page) => page.addUserMsg("舊訊息"),
    });
    assert.equal(h.overlay(), null, "非 overlay 路由不應建 overlay");
    h.nav("/chat/abc");
    h.clock.tick(700); // URL 監看輪詢一拍
    assert.ok(h.overlay(), "導航進對話頁後 overlay 應由監看補建");
    h.clock.tick(400);
    assert.ok(feedIncludes(h, "舊訊息"), "補建後應鋪上既有對話");
    h.cleanup();
  });

  it("初載於 /settings，換到別的非對話頁：不建 overlay", () => {
    const h = createHarness({ url: "https://claude.ai/settings" });
    h.nav("/login");
    h.clock.tick(700);
    assert.equal(h.overlay(), null);
    h.cleanup();
  });

  it("停用中初載於 /settings：進對話頁才出現翻回按鈕，回到 /settings 就不顯示", () => {
    const h = createHarness({ url: "https://claude.ai/settings", enabled: false });
    h.nav("/chat/abc");
    h.clock.tick(700);
    assert.equal(h.overlay(), null);
    assert.ok(h.reopenBtn().classList.contains("rd-visible"));
    h.click(h.reopenBtn());
    h.clock.tick(1000);
    h.click(h.doc.getElementById("rd-close"));
    h.clock.tick(700);
    assert.ok(h.reopenBtn().classList.contains("rd-visible"));
    h.nav("/settings");
    h.clock.tick(700);
    assert.ok(!h.reopenBtn().classList.contains("rd-visible"));
    h.cleanup();
  });

  it("停用狀態啟動於對話頁：不建 overlay，顯示翻回按鈕", () => {
    const h = createHarness({ enabled: false });
    assert.equal(h.overlay(), null);
    const btn = h.reopenBtn();
    assert.ok(btn, "翻回按鈕應存在");
    assert.ok(btn.classList.contains("rd-visible"), "翻回按鈕應可見");
    h.cleanup();
  });
});

describe("擴充更新後的殘留節點", () => {
  it("頁面上留有舊版 visibility:hidden 的 rd-text-holder：不得沿用，既有對話照樣鋪上", () => {
    const h = createHarness({
      beforeLoad: (win, page) => {
        const stale = win.document.createElement("div");
        stale.id = "rd-text-holder";
        stale.style.cssText = "position:absolute;visibility:hidden;white-space:pre-wrap;";
        win.document.documentElement.appendChild(stale);
        page.addUserMsg("你好");
        page.addResponse("哈囉，這是回覆");
      },
    });
    h.clock.tick(400);
    assert.deepEqual(h.feedTexts(), ["你好", "哈囉，這是回覆"]);
    assert.equal(h.doc.querySelectorAll("#rd-text-holder").length, 1, "不得留下兩個同 id 的節點");
    h.cleanup();
  });
});

describe("SPA 換頁", () => {
  it("對話→對話（非 busy）：重置並鋪上新對話內容", () => {
    const h = createHarness({
      beforeLoad: (win, page) => page.addUserMsg("對話A"),
    });
    h.clock.tick(400);
    assert.ok(feedIncludes(h, "對話A"));
    h.nav("/chat/other");
    h.clock.tick(700); // 監看偵測換頁 → 重置
    h.page.clearMessages(); // 模擬 React 換上新對話 DOM
    h.page.addUserMsg("對話B");
    h.clock.tick(900); // reloadTimer 500ms + introPoll 300ms
    assert.ok(feedIncludes(h, "對話B"), "應鋪上新對話");
    assert.ok(!feedIncludes(h, "對話A"), "舊對話不應殘留");
    h.cleanup();
  });

  it("首訊轉址保護：busy 中從 / 轉到 /chat/<id> 不得重置（第一則回應不遺失）", () => {
    const h = createHarness({
      url: "https://claude.ai/",
      beforeLoad: (win, page) => {
        page.addEditor();
        page.addSendBtn();
      },
    });
    h.type("第一則訊息");
    assert.ok(feedIncludes(h, "第一則訊息"), "使用者訊息應上畫面");
    assert.ok(feedIncludes(h, zh.ink_waiting), "回應等待線應存在");
    h.nav("/chat/fresh-id"); // 平台把新對話重導到對話路徑
    h.clock.tick(1400); // 監看跑兩拍
    assert.ok(feedIncludes(h, "第一則訊息"), "busy 中轉址不得清空 feed");
    assert.ok(feedIncludes(h, zh.ink_waiting), "回應 watcher 不得被殺");
    // 回應到來 → 正常完成本回合
    h.page.addResponse("第一則回覆");
    h.clock.tick(300 * 12);
    assert.ok(feedIncludes(h, "第一則回覆"), "第一則回應應被渲染");
    h.cleanup();
  });

  // chatgpt.com 2026-12 實測：首訊後網址先到暫時路徑 /c/local-chatgpt%3A<uuid>，
  // 約 4 秒後才換成正式 /c/<id>。兩段跳轉都發生在 busy 中，都不得重置本回合。
  it("首訊轉址保護：busy 中經過平台宣告的暫時路徑再到正式對話路徑，都不得重置", () => {
    const h = createHarness({
      url: "https://claude.ai/",
      beforeLoad: (win, page) => {
        page.addEditor();
        page.addSendBtn();
      },
      patchPlatforms: (platforms) => {
        platforms.claude.isPendingConversationPath = (p) => /^\/chat\/local-/.test(p);
      },
    });
    h.type("第一則訊息");
    h.nav("/chat/local-abc"); // 暫時路徑
    h.clock.tick(1400);
    assert.ok(feedIncludes(h, "第一則訊息"), "轉到暫時路徑不得清空 feed");
    assert.ok(feedIncludes(h, zh.ink_waiting), "轉到暫時路徑不得殺掉回應 watcher");
    h.nav("/chat/real-id"); // 正式路徑
    h.clock.tick(1400);
    assert.ok(feedIncludes(h, "第一則訊息"), "暫時路徑→正式路徑不得清空 feed");
    assert.ok(feedIncludes(h, zh.ink_waiting), "暫時路徑→正式路徑不得殺掉回應 watcher");
    h.page.addResponse("第一則回覆");
    h.clock.tick(300 * 12);
    assert.ok(feedIncludes(h, "第一則回覆"), "第一則回應應被渲染");
    h.cleanup();
  });

  // chatgpt.com 的暫時路徑 /c/local-chatgpt%3A… 不符合 isExistingConversationPath（只認 /c/<uuid>），
  // 能保住第一則回覆靠的是「目的地是暫時路徑也算進入對話」這半段（獨立審查 12-23 指出原測試沒守到）。
  // 這裡用一條不算既有對話、但屬 overlay 頁的暫時路徑模擬同樣條件。
  it("首訊轉址保護：目的地是不算既有對話的暫時路徑，也不得重置", () => {
    const h = createHarness({
      url: "https://claude.ai/",
      beforeLoad: (win, page) => {
        page.addEditor();
        page.addSendBtn();
      },
      patchPlatforms: (platforms) => {
        platforms.claude.isPendingConversationPath = (p) => /^\/project\/local-/.test(p);
      },
    });
    h.type("第一則訊息");
    h.nav("/project/local-abc"); // 暫時路徑：不符合 /chat/ 的既有對話判斷
    h.clock.tick(1400);
    assert.ok(feedIncludes(h, "第一則訊息"), "轉到暫時路徑不得清空 feed");
    assert.ok(feedIncludes(h, zh.ink_waiting), "轉到暫時路徑不得殺掉回應 watcher");
    h.nav("/chat/real-id");
    h.clock.tick(1400);
    h.page.addResponse("第一則回覆");
    h.clock.tick(300 * 12);
    assert.ok(feedIncludes(h, "第一則回覆"), "第一則回應應被渲染");
    h.cleanup();
  });

  // 首訊轉址保護只看網址，分不出「平台自動轉址」與「使用者在日記的歷史面板點了別的對話」。
  // 後者若被當成同一回合，回應 watcher 會把舊對話的最後一則當成本回合的回覆，
  // 接著把排隊中的訊息送進那個不相干的對話。
  for (const { from, name } of [
    { from: "/", name: "新對話頁" },
    { from: "/project/local-abc", name: "首訊後的暫時路徑" },
  ]) {
    it(`回合進行中從歷史面板切到別的對話（起點：${name}）：放棄本回合，排隊訊息不得送進該對話`, () => {
      const h = createHarness({
        url: "https://claude.ai/",
        beforeLoad: (win, page) => {
          page.addEditor();
          page.addSendBtn();
          page.addHistoryLink("/chat/old", "舊對話").addEventListener("click", (e) => {
            e.preventDefault();
            h.nav("/chat/old"); // 平台的 SPA 軟導航
            page.addUserMsg("舊對話的提問");
            page.addResponse("舊對話的回覆");
          });
        },
        patchPlatforms: (platforms) => {
          platforms.claude.isPendingConversationPath = (p) => /^\/project\/local-/.test(p);
        },
      });
      h.type("第一則訊息");
      if (from !== "/") h.nav(from);
      h.clock.tick(1400);
      h.type("排隊的追問");
      h.click(h.doc.getElementById("rd-bookmark"));
      h.click(h.doc.querySelector(".rd-hist-item"));
      h.clock.tick(300 * 60);
      assert.ok(!h.insertedTexts().some((x) => x.includes("排隊的追問")), "排隊訊息不得送進別的對話");
      assert.deepEqual(h.feedTexts(), ["舊對話的提問", "舊對話的回覆"], "應改鋪目標對話的內容");
      h.cleanup();
    });
  }

  // 起點 / 的那條：平台剛把網址轉成正式對話、監看還沒輪到，就點了同一個對話。
  for (const from of ["/chat/test-1", "/"]) {
    it(`回合進行中在歷史面板點目前這個對話（起點：${from}）：本回合與排隊訊息照常`, () => {
      const h = createHarness({
        url: `https://claude.ai${from}`,
        beforeLoad: (win, page) => {
          page.addEditor();
          page.addSendBtn();
          page.addHistoryLink("/chat/test-1", "目前的對話").addEventListener("click", (e) => e.preventDefault());
        },
      });
      h.clock.tick(300 * 60); // 等開場流程結束
      h.type("第一則訊息");
      h.type("排隊的追問");
      if (from === "/") h.nav("/chat/test-1");
      h.click(h.doc.getElementById("rd-bookmark"));
      h.click(h.doc.querySelector(".rd-hist-item"));
      h.page.addResponse("第一則回覆");
      h.clock.tick(300 * 40);
      assert.ok(feedIncludes(h, "第一則回覆"), "本回合的回覆應照常寫出");
      assert.ok(h.insertedTexts().some((x) => x.includes("排隊的追問")), "排隊訊息應照常送出");
      h.cleanup();
    });
  }

  // 網址監看每 700ms 才看一次、送出每 50ms 重試一次：切走後不論哪個先輪到，都不得按下去。
  it("送出鍵還不能按時切到別的對話：不得去按那個對話的送出鍵", () => {
    for (let phase = 0; phase < 700; phase += 50) {
      for (const wait of [100, 300]) {
        const sentAt = [];
        const h = createHarness({
          url: "https://claude.ai/",
          beforeLoad: (win, page) => {
            page.addEditor();
            const send = page.addSendBtn();
            send.disabled = true;
            page.addHistoryLink("/chat/old", "舊對話").addEventListener("click", (e) => {
              e.preventDefault();
              h.nav("/chat/old");
              send.disabled = false; // 目標對話的輸入框有草稿，送出鍵可以按
              send.addEventListener("click", () => sentAt.push(win.location.pathname));
            });
          },
        });
        h.clock.tick(2100 + phase);
        h.type("第一則訊息");
        h.clock.tick(wait);
        h.click(h.doc.getElementById("rd-bookmark"));
        h.click(h.doc.querySelector(".rd-hist-item"));
        h.clock.tick(5000);
        assert.deepEqual(sentAt, [], `監看相位 ${phase}ms、寫下 ${wait}ms 後切走`);
        assert.strictEqual(h.pen().value, "第一則訊息", "沒送出去的字還給使用者");
        h.cleanup();
      }
    }
  });

  // 不經過歷史面板的切換（平台側邊欄、瀏覽器上一頁），以及離開對話頁，也一樣不得按下去。
  for (const to of ["/chat/b", "/settings"]) {
    it(`送出鍵還不能按時從既有對話離開（不經面板，到 ${to}）：不得按那一頁的送出鍵`, () => {
      const sentAt = [];
      let send;
      const h = createHarness({
        url: "https://claude.ai/chat/a",
        beforeLoad: (win, page) => {
          page.addEditor();
          page.addUserMsg("a 問");
          send = page.addSendBtn();
          send.disabled = true;
          send.addEventListener("click", () => sentAt.push(win.location.pathname));
        },
      });
      h.clock.tick(2110);
      h.type("第一則訊息");
      h.clock.tick(100);
      h.nav(to);
      send.disabled = false;
      h.clock.tick(5000);
      assert.deepEqual(sentAt, []);
      assert.strictEqual(h.pen().value, "第一則訊息", "沒送出去的字還給使用者");
      h.cleanup();
    });
  }

  it("送出鍵還不能按時闔上日記、接著換到別的對話：不得按那個對話的送出鍵，文字放回輸入框", () => {
    let send;
    let sent = 0;
    const h = createHarness({
      url: "https://claude.ai/chat/a",
      beforeLoad: (win, page) => {
        page.addEditor();
        page.addUserMsg("a 問");
        send = page.addSendBtn();
        send.disabled = true;
        send.addEventListener("click", () => sent++);
      },
    });
    h.clock.tick(2110);
    h.type("第一則訊息");
    h.type("第二則");
    h.clock.tick(100);
    h.click(h.doc.getElementById("rd-close"));
    h.clock.tick(50);
    h.nav("/chat/b");
    send.disabled = false;
    h.clock.tick(5000);
    assert.strictEqual(sent, 0);
    assert.deepEqual(h.pen().value.split("\n").sort(), ["第一則訊息", "第二則"].sort());
    h.cleanup();
  });

  it("按下送出鍵之後才切走：已經送出的字不得又放回輸入框", () => {
    for (let wait = 100; wait <= 1500; wait += 100) {
      const h = createHarness({
        url: "https://claude.ai/chat/a",
        beforeLoad: (win, page) => {
          page.addEditor();
          page.addUserMsg("a 問");
          page.addSendBtn();
        },
      });
      h.clock.tick(2110);
      h.type("第一則訊息");
      h.clock.tick(wait);
      h.nav("/chat/b");
      h.clock.tick(5000);
      assert.strictEqual(h.pen().value, "", `${wait}ms`);
      h.cleanup();
    }
  });

  // 找不到可按的送出鍵時改送 Enter。平台收下就會清空輸入框；沒收下，字還在平台的輸入框裡。
  for (const accepted of [false, true]) {
    it(`改用 Enter 送出、平台${accepted ? "收下了" : "沒收下"}就切走：文字${accepted ? "不得又" : ""}放回輸入框`, () => {
      const h = createHarness({
        url: "https://claude.ai/chat/a",
        beforeLoad: (win, page) => {
          const ed = page.addEditor();
          page.addUserMsg("a 問");
          ed.addEventListener("keydown", () => accepted && (ed.textContent = ""));
        },
      });
      h.doc.execCommand = (_c, _u, value) => { h.doc.querySelector('[contenteditable="true"]').textContent = value; return true; };
      h.clock.tick(2110);
      h.type("第一則訊息");
      h.clock.tick(2000);
      h.nav("/chat/b");
      h.clock.tick(5000);
      assert.strictEqual(h.pen().value, accepted ? "" : "第一則訊息");
      h.cleanup();
    });
  }

  it("剛要送出、平台就換掉輸入框：等不到回覆時兩句都放回輸入框，再送仍帶人設", () => {
    const h = createHarness({
      url: "https://claude.ai/new",
      beforeLoad: (win, page) => page.addEditor(),
    });
    h.clock.tick(2110);
    h.type("第一則訊息");
    h.type("第二則");
    h.page.host.innerHTML = "";
    h.page.addEditor();
    h.clock.tick(45000);
    assert.strictEqual(h.pen().value, "第一則訊息\n第二則");
    assert.strictEqual(h.insertedTexts().length, 1, "前一則沒送出去，後面的不得先送");
    h.type(h.pen().value);
    assert.ok(h.insertedTexts()[1].startsWith(claudePlatform.personaLocales.zh_TW));
    h.cleanup();
  });

  it("在既有對話忙碌中不經面板換到別的對話：排隊訊息不得送過去，改鋪那個對話", () => {
    const h = createHarness({
      url: "https://claude.ai/chat/a",
      beforeLoad: (win, page) => {
        page.addEditor();
        page.addSendBtn();
        page.addUserMsg("a 問");
        page.addResponse("a 答");
      },
    });
    h.clock.tick(2110);
    h.type("第一則訊息");
    h.type("排隊的追問");
    h.clock.tick(1000);
    h.nav("/chat/b");
    h.page.clearMessages();
    h.page.addUserMsg("b 問");
    h.page.addResponse("b 答");
    h.clock.tick(30000);
    assert.deepEqual(h.insertedTexts(), ["第一則訊息"]);
    assert.deepEqual(h.feedTexts(), ["b 問", "b 答"]);
    h.nav("/chat/c"); // 換過一次之後，監看仍要認得下一次
    h.page.clearMessages();
    h.page.addUserMsg("c 問");
    h.clock.tick(2500);
    assert.deepEqual(h.feedTexts(), ["c 問"]);
    h.cleanup();
  });

  // 起點忙碌與否都要送得出去：忙碌時若沿用舊回合的佇列，換頁一處理就被清掉。
  for (const busyBefore of [false, true]) {
    for (const wait of [100, 300, 500, 3000]) {
      it(`切到別的對話 ${wait}ms 後寫的訊息（切走前${busyBefore ? "忙碌" : "閒置"}）：送進該對話，回覆照常出現`, () => {
        const sentAt = [];
        const h = createHarness({
          url: "https://claude.ai/chat/a",
          beforeLoad: (win, page) => {
            page.addEditor();
            page.addUserMsg("a 問");
            page.addResponse("a 答");
            page.addHistoryLink("/chat/old", "舊對話").addEventListener("click", (e) => {
              e.preventDefault();
              h.nav("/chat/old");
              page.clearMessages();
              page.addUserMsg("舊問");
              page.addResponse("舊答");
              page.addSendBtn().addEventListener("click", () => {
                sentAt.push(win.location.pathname);
                page.addUserMsg("新訊息");
                win.setTimeout(() => page.addResponse("新回覆"), 3000);
              });
            });
          },
        });
        h.clock.tick(2110);
        if (busyBefore) {
          h.type("切走前寫的");
          h.clock.tick(1000);
        }
        h.click(h.doc.getElementById("rd-bookmark"));
        h.click(h.doc.querySelector(".rd-hist-item"));
        h.clock.tick(wait);
        h.type("新訊息");
        h.clock.tick(20000);
        assert.deepEqual(sentAt, ["/chat/old"]);
        assert.deepEqual(h.feedTexts(), ["舊問", "舊答", "新訊息", "新回覆"]);
        h.cleanup();
      });
    }
  }

  it("送出鍵還不能按時闔上日記：剛寫下的訊息仍會送出", () => {
    let sent = 0;
    let send;
    const h = createHarness({
      beforeLoad: (win, page) => {
        page.addEditor();
        page.addUserMsg("問");
        send = page.addSendBtn();
        send.disabled = true;
        send.addEventListener("click", () => sent++);
      },
    });
    h.clock.tick(700);
    h.type("訊息");
    h.clock.tick(100);
    h.click(h.doc.getElementById("rd-close"));
    send.disabled = false;
    h.clock.tick(1000);
    assert.strictEqual(sent, 1);
    h.cleanup();
  });

  for (const finished of [false, true]) {
    it(`切對話時平台晚幾秒才換掉舊訊息（本回合${finished ? "已結束" : "進行中"}）：不得把舊對話鋪進新對話`, () => {
      const h = createHarness({
        url: "https://claude.ai/",
        beforeLoad: (win, page) => {
          page.addEditor();
          page.addSendBtn();
          page.addHistoryLink("/chat/old", "舊對話").addEventListener("click", (e) => {
            e.preventDefault();
            h.nav("/chat/old");
            win.setTimeout(() => {
              page.clearMessages();
              page.addUserMsg("舊對話的提問");
              page.addResponse("舊對話的回覆");
            }, 2000);
          });
        },
      });
      h.type("第一則訊息");
      h.page.addUserMsg("第一則訊息");
      h.nav("/chat/new");
      h.clock.tick(1400);
      h.page.addResponse("這一回合的回覆");
      h.clock.tick(finished ? 30000 : 600);
      h.click(h.doc.getElementById("rd-bookmark"));
      h.click(h.doc.querySelector(".rd-hist-item"));
      h.clock.tick(5000); // 要短於 startIntro 的 15 秒過期放行，才測得到「一換新就鋪上」
      assert.deepEqual(h.feedTexts(), ["舊對話的提問", "舊對話的回覆"]);
      h.cleanup();
    });
  }

  // 平台換頁的時機不一：同步換 DOM、沿用節點只換文字，都要一換好就鋪上，不能等到過期放行（約 15 秒）。
  for (const reuse of [false, true]) {
    it(`切對話時平台立刻換好訊息（${reuse ? "沿用節點只換文字" : "換新節點"}）：2.5 秒內鋪上`, () => {
      let mine;
      const h = createHarness({
        url: "https://claude.ai/",
        beforeLoad: (win, page) => {
          page.addEditor();
          page.addSendBtn();
          page.addHistoryLink("/chat/old", "舊對話").addEventListener("click", (e) => {
            e.preventDefault();
            h.nav("/chat/old");
            if (reuse) {
              mine.user.textContent = "舊對話的提問";
              mine.reply.textContent = "舊對話的回覆";
            } else {
              page.clearMessages();
              page.addUserMsg("舊對話的提問");
              page.addResponse("舊對話的回覆");
            }
          });
        },
      });
      h.type("第一則訊息");
      mine = { user: h.page.addUserMsg("第一則訊息") };
      h.nav("/chat/new");
      h.clock.tick(1400);
      mine.reply = h.page.addResponse("這一回合的回覆").inner;
      h.clock.tick(30000);
      h.click(h.doc.getElementById("rd-bookmark"));
      h.click(h.doc.querySelector(".rd-hist-item"));
      h.clock.tick(2500);
      assert.deepEqual(h.feedTexts(), ["舊對話的提問", "舊對話的回覆"]);
      h.click(h.doc.getElementById("rd-close"));
      h.clock.tick(1000);
      h.click(h.reopenBtn());
      h.clock.tick(1000);
      assert.deepEqual(h.feedTexts(), ["舊對話的提問", "舊對話的回覆"], "闔上再翻回也要立刻鋪上");
      h.cleanup();
    });
  }

  // 平台還沒換掉訊息就切回來：300ms 內網址監看還沒輪到（本回合繼續），1000ms 時已放棄（重新鋪上）。
  for (const gap of [300, 1000]) {
    it(`回合中點了別的對話、${gap}ms 後又點回來：回覆照常出現`, () => {
      const h = createHarness({
        url: "https://claude.ai/",
        beforeLoad: (win, page) => {
          page.addEditor();
          page.addSendBtn();
          for (const id of ["old", "new"]) {
            page.addHistoryLink(`/chat/${id}`, id).addEventListener("click", (e) => {
              e.preventDefault();
              h.nav(`/chat/${id}`);
            });
          }
        },
      });
      const pick = (id) => {
        h.click(h.doc.getElementById("rd-bookmark"));
        h.click([...h.doc.querySelectorAll(".rd-hist-item")].find((b) => b.textContent === id));
      };
      h.type("第一則訊息");
      h.page.addUserMsg("第一則訊息");
      h.nav("/chat/new");
      h.clock.tick(2000);
      pick("old");
      h.clock.tick(gap);
      pick("new");
      h.page.addResponse("第一則回覆");
      h.clock.tick(5000);
      assert.deepEqual(h.feedTexts(), ["第一則訊息", "第一則回覆"]);
      h.cleanup();
    });
  }

  for (const redirect of [false, true]) {
    it(`回合中點別的對話、但平台沒換頁${redirect ? "，接著首訊才轉址" : ""}：回覆與排隊訊息照常`, () => {
      const h = createHarness({
        url: redirect ? "https://claude.ai/" : "https://claude.ai/chat/test-1",
        beforeLoad: (win, page) => {
          page.addEditor();
          page.addSendBtn();
          page.addHistoryLink("/chat/old", "舊對話").addEventListener("click", (e) => e.preventDefault());
        },
      });
      h.clock.tick(300 * 60); // 等開場流程結束
      h.type("第一則訊息");
      h.type("排隊的追問");
      h.click(h.doc.getElementById("rd-bookmark"));
      h.click(h.doc.querySelector(".rd-hist-item"));
      if (redirect) h.nav("/chat/new");
      h.page.addResponse("第一則回覆");
      h.clock.tick(300 * 40);
      assert.ok(feedIncludes(h, "第一則回覆"));
      assert.ok(h.insertedTexts().some((x) => x.includes("排隊的追問")));
      h.cleanup();
    });
  }

  it("首訊轉址落在回覆剛寫完的空檔：排隊訊息仍要送出", () => {
    for (let wait = 0; wait <= 1000; wait += 50) {
      const h = createHarness({
        url: "https://claude.ai/",
        beforeLoad: (win, page) => {
          page.addEditor();
          page.addSendBtn();
        },
      });
      h.clock.tick(3000);
      h.type("第一則訊息");
      h.type("排隊的追問");
      h.page.addResponse("完");
      for (let i = 0; i < 400 && !feedIncludes(h, "完"); i++) h.clock.tick(50);
      h.clock.tick(wait);
      h.nav("/chat/real");
      h.clock.tick(5000);
      assert.ok(h.insertedTexts().includes("排隊的追問"), `寫完後 ${wait}ms 轉址`);
      h.cleanup();
    }
  });

  it("回覆還在浮現時切走、在新對話連寫兩句：舊回合的收尾不得讓第二句提早送出", () => {
    for (let wait = 0; wait <= 800; wait += 100) {
      const h = createHarness({
        beforeLoad: (win, page) => {
          page.addEditor();
          page.addSendBtn();
          page.addHistoryLink("/chat/old", "舊對話").addEventListener("click", (e) => {
            e.preventDefault();
            h.nav("/chat/old");
            page.clearMessages();
            page.addUserMsg("舊問");
          });
        },
      });
      h.clock.tick(300 * 60);
      h.type("切走前寫的");
      h.page.addResponse("完");
      for (let i = 0; i < 400 && !feedIncludes(h, "完"); i++) h.clock.tick(50);
      h.click(h.doc.getElementById("rd-bookmark"));
      h.click(h.doc.querySelector(".rd-hist-item"));
      h.clock.tick(wait);
      h.type("第一句");
      h.type("第二句");
      h.clock.tick(5000); // 第一句還沒有回覆
      assert.deepEqual(h.insertedTexts().slice(-1), ["第一句"], `切走 ${wait}ms 後寫下`);
      h.cleanup();
    }
  });

  // 回覆寫完、正要接著送排隊訊息時切走：網址監看每 700ms 才看一次，逐一試過切走的時間點。
  it("回覆剛寫完就切到別的對話：排隊訊息不得寫進該對話的輸入框", () => {
    for (let wait = 0; wait <= 700; wait += 50) {
      const h = createHarness({
        beforeLoad: (win, page) => {
          page.addEditor();
          page.addSendBtn();
          page.addHistoryLink("/chat/old", "舊對話").addEventListener("click", (e) => {
            e.preventDefault();
            h.nav("/chat/old");
          });
        },
      });
      h.clock.tick(300 * 60);
      h.type("第一則訊息");
      h.type("排隊的追問");
      h.page.addResponse("完");
      for (let i = 0; i < 400 && !feedIncludes(h, "完"); i++) h.clock.tick(50);
      assert.ok(feedIncludes(h, "完"));
      h.clock.tick(wait);
      h.click(h.doc.getElementById("rd-bookmark"));
      const before = h.insertedTexts().length; // 切走前就送出的不算
      h.click(h.doc.querySelector(".rd-hist-item"));
      h.clock.tick(20000);
      assert.strictEqual(h.insertedTexts().length, before, `寫完後 ${wait}ms 切走`);
      h.cleanup();
    }
  });

  for (const wait of [100, 300, 500]) {
    it(`剛離開對話頁 ${wait}ms 就按 Enter：文字留在輸入框、不送出，之後進別的對話照常鋪上`, () => {
      let sent = 0;
      const h = createHarness({
        url: "https://claude.ai/chat/a",
        beforeLoad: (win, page) => {
          page.addEditor();
          page.addSendBtn().addEventListener("click", () => sent++);
          page.addUserMsg("a 問");
          page.addResponse("a 答");
        },
      });
      h.clock.tick(2110);
      h.nav("/settings");
      h.clock.tick(wait);
      h.type("寫到一半");
      h.clock.tick(1500);
      assert.strictEqual(sent, 0);
      assert.strictEqual(h.pen().value, "寫到一半");
      h.nav("/chat/b");
      h.page.clearMessages();
      h.page.addUserMsg("b 問");
      h.page.addResponse("b 答");
      h.clock.tick(2500);
      assert.deepEqual(h.feedTexts(), ["b 問", "b 答"]);
      h.cleanup();
    });
  }

  for (const how of ["闔上再翻回", "去 /settings 再回來", "停用再啟用"]) {
    it(`首訊途中點別的對話但平台沒換頁，成為正式對話後${how}：立刻鋪回，不必等到過期`, () => {
      const h = createHarness({
        url: "https://claude.ai/",
        beforeLoad: (win, page) => {
          page.addEditor();
          page.addSendBtn();
          page.addHistoryLink("/chat/old", "舊對話").addEventListener("click", (e) => e.preventDefault());
        },
      });
      h.clock.tick(3000);
      h.type("嗨");
      h.page.addUserMsg("嗨");
      h.clock.tick(800);
      h.click(h.doc.getElementById("rd-bookmark"));
      h.click(h.doc.querySelector(".rd-hist-item"));
      h.clock.tick(800);
      h.nav("/chat/real");
      h.page.addResponse("回覆");
      h.clock.tick(30000);
      if (how === "闔上再翻回") {
        h.click(h.doc.getElementById("rd-close"));
        h.clock.tick(1000);
        h.click(h.reopenBtn());
      } else if (how === "去 /settings 再回來") {
        h.nav("/settings");
        h.clock.tick(1500);
        h.nav("/chat/real");
      } else {
        h.chrome.fire({ rd_enabled: { newValue: false } });
        h.clock.tick(1000);
        h.chrome.fire({ rd_enabled: { newValue: true } });
      }
      h.clock.tick(2500);
      assert.deepEqual(h.feedTexts(), ["嗨", "回覆"]);
      h.cleanup();
    });
  }

  for (const { from, to } of [
    { from: "/", to: "/new" },
    { from: "/new", to: "/chat/draft-1" },
    { from: "/chat/test-1", to: "/chat/test-1?x=1" },
  ]) {
    it(`送出鍵還不能按時平台自己改網址（${from} → ${to}）：訊息仍要送出`, () => {
      let sent = 0;
      let send;
      const h = createHarness({
        url: `https://claude.ai${from}`,
        beforeLoad: (win, page) => {
          page.addEditor();
          send = page.addSendBtn();
          send.disabled = true;
          send.addEventListener("click", () => sent++);
          if (from.startsWith("/chat/")) page.addUserMsg("先前寫的");
        },
      });
      h.clock.tick(3000);
      h.type("第一則訊息");
      h.clock.tick(100);
      h.nav(to);
      send.disabled = false;
      h.clock.tick(3000);
      assert.strictEqual(sent, 1);
      h.cleanup();
    });
  }

  it("訊息還在載入時點別的對話、但平台沒換頁：目前對話照常鋪上", () => {
    const h = createHarness({
      beforeLoad: (win, page) =>
        page.addHistoryLink("/chat/old", "舊對話").addEventListener("click", (e) => e.preventDefault()),
    });
    h.click(h.doc.getElementById("rd-bookmark"));
    h.click(h.doc.querySelector(".rd-hist-item"));
    h.page.addUserMsg("問");
    h.page.addResponse("答");
    h.clock.tick(5000);
    assert.deepEqual(h.feedTexts(), ["問", "答"]);
    h.cleanup();
  });

  // 2026-12-22 實機：gemini.google.com 一開頁就換網址、claude.ai 按「翻回」後，
  // 書封還沒翻開開場白就先寫進 feed，翻開書封又寫一次 → 開場白出現兩行。
  it("書封未翻開時換頁：翻開後開場白只出現一次", () => {
    const h = createHarness({ url: "https://claude.ai/", skipCover: false });
    h.nav("/new"); // 書封還在時平台換網址 → 監看排程 startIntro
    h.clock.tick(700 + 600);
    h.click(h.doc.getElementById("rd-cover"));
    h.clock.tick(900 + 300 * 80);
    const intros = h.feedTexts().filter((x) => x === zh.intro_line);
    assert.strictEqual(intros.length, 1, `開場白應只有一行，實際：${JSON.stringify(h.feedTexts())}`);
    h.cleanup();
  });

  // 獨立審查 12-23 發現：點書封後 900ms 翻頁動畫期間換網址，resetState 清掉動畫計時器，
  // 書封就停在透明的 rd-open 狀態永遠不移除（仍蓋在最上層吃點擊），開場白也被書封守門擋下 → 空白頁。
  it("翻書動畫期間換頁：書封仍會移除、開場白出現一次", () => {
    const h = createHarness({ url: "https://claude.ai/", skipCover: false });
    h.click(h.doc.getElementById("rd-cover"));
    h.clock.tick(300); // 動畫進行中
    h.nav("/new");
    h.clock.tick(4000);
    assert.strictEqual(h.doc.getElementById("rd-cover"), null, "書封應已移除，不可殘留成透明遮罩");
    const intros = h.feedTexts().filter((x) => x === zh.intro_line);
    assert.strictEqual(intros.length, 1, `開場白應只有一行，實際：${JSON.stringify(h.feedTexts())}`);
    h.cleanup();
  });

  it("導航到 /settings：隱藏 overlay；導回對話頁：自動重現並重鋪", () => {
    const h = createHarness({
      beforeLoad: (win, page) => page.addUserMsg("內容"),
    });
    h.clock.tick(400);
    h.nav("/settings");
    h.clock.tick(700);
    assert.ok(h.isHidden(), "非 overlay 頁應隱藏日記（別蓋住設定頁）");
    h.nav("/chat/test-1");
    h.clock.tick(700 + 900);
    assert.ok(!h.isHidden(), "回到對話頁應自動重現（仍 enabled）");
    assert.ok(feedIncludes(h, "內容"), "重現後應重鋪內容");
    h.cleanup();
  });

  it("闔上後換頁：翻回按鈕的顯示跟著路由", () => {
    const h = createHarness({
      beforeLoad: (win, page) => page.addUserMsg("內容"),
    });
    h.clock.tick(400);
    h.click(h.doc.getElementById("rd-close"));
    const btn = h.reopenBtn();
    assert.ok(btn.classList.contains("rd-visible"), "闔上後於對話頁按鈕應可見");
    h.nav("/settings");
    h.clock.tick(700);
    assert.ok(!btn.classList.contains("rd-visible"), "到 /settings 按鈕應隱藏");
    h.nav("/chat/test-1");
    h.clock.tick(700);
    assert.ok(btn.classList.contains("rd-visible"), "回到對話頁按鈕應重現");
    h.cleanup();
  });

  it("stale 翻回按鈕防護：於非 overlay 路由點翻回，不得把 overlay 蓋上去", () => {
    const h = createHarness({
      beforeLoad: (win, page) => page.addUserMsg("內容"),
    });
    h.clock.tick(400);
    h.click(h.doc.getElementById("rd-close"));
    h.nav("/settings");
    h.clock.tick(700);
    h.click(h.reopenBtn()); // 硬點（真實情境：visibility 沒跟上的殘留按鈕）
    assert.ok(h.isHidden(), "非 overlay 路由點翻回不得重現 overlay");
    h.cleanup();
  });
});

// 平台常見的順序是先換網址、過一陣子才換掉畫面。這段空檔裡眼前的輸入框、送出鍵、訊息都還是上一個對話的。
describe("換頁後、目的地的內容還沒鋪好", () => {
  // 目的地要等 swapAfter 毫秒才換上；回傳各送出鍵是在哪個對話的畫面上被按的
  function slowSwapPlatform({ url = "https://claude.ai/chat/a", first = "a", swapAfter, replyAfter = 3000 }) {
    const clicks = [];
    let mounted;
    const mount = (win, page, name) => {
      mounted = name;
      page.host.innerHTML = "";
      page.addEditor();
      page.addSendBtn().addEventListener("click", () => {
        clicks.push(name);
        page.addUserMsg(h.insertedTexts().slice(-1)[0]);
        win.setTimeout(() => mounted === name && page.addResponse("新回覆"), replyAfter);
      });
      if (name === "new") return;
      page.addUserMsg(`${name} 問`);
      page.addResponse(`${name} 答`);
    };
    const h = createHarness({
      url,
      beforeLoad: (win, page) => mount(win, page, first),
    });
    const go = (path, name) => {
      h.nav(path);
      h.win.setTimeout(() => mount(h.win, h.page, name), swapAfter);
    };
    return { h, go, clicks };
  }

  for (const busyBefore of [false, true]) {
    for (const wait of [100, 800, 1500]) {
      it(`切走 ${wait}ms 後寫訊息、2 秒後才換上目的地（切走前${busyBefore ? "忙碌" : "閒置"}）：等換好才送`, () => {
        const { h, go, clicks } = slowSwapPlatform({ swapAfter: 2000 });
        h.clock.tick(2110);
        if (busyBefore) {
          h.type("切走前寫的");
          h.clock.tick(1000);
        }
        clicks.length = 0;
        go("/chat/b", "b");
        h.clock.tick(wait);
        h.type("新訊息");
        h.clock.tick(20000);
        assert.deepEqual(clicks, ["b"]);
        assert.deepEqual(h.feedTexts(), ["b 問", "b 答", "新訊息", "新回覆"]);
        h.cleanup();
      });
    }
  }

  it("切到新對話頁、2 秒後才換上：等換好才送，而且帶人設", () => {
    const { h, go, clicks } = slowSwapPlatform({ swapAfter: 2000 });
    h.clock.tick(2110);
    go("/new", "new");
    h.clock.tick(100);
    h.type("新訊息");
    h.clock.tick(20000);
    assert.deepEqual(clicks, ["new"]);
    assert.strictEqual(h.insertedTexts().length, 1);
    assert.ok(h.insertedTexts()[0].startsWith(claudePlatform.personaLocales.zh_TW));
    assert.deepEqual(h.feedTexts(), [zh.intro_line, "新訊息", "新回覆"]);
    h.cleanup();
  });

  // 網址監看每 700ms 才記一次節點：剛出現的訊息還沒記到就切走，也不得當成新對話頁自己的。
  it("第一則剛送出、轉址後馬上開新對話：等換好才送，不得送進上一個對話", () => {
    for (let wait = 50; wait <= 1500; wait += 50) {
      const { h, go, clicks } = slowSwapPlatform({ url: "https://claude.ai/new", first: "new", swapAfter: 2000, replyAfter: 300 });
      h.clock.tick(2110);
      h.type("第一則訊息");
      h.clock.tick(100);
      h.nav("/chat/a");
      h.clock.tick(wait);
      clicks.length = 0;
      go("/new", "new");
      h.type("新訊息");
      h.clock.tick(1900);
      assert.deepEqual(clicks, [], `轉址後 ${wait}ms`);
      h.clock.tick(100000); // 網址監看還沒輪到就又換頁時，要等前一回合逾時（約 66 秒）
      assert.deepEqual(clicks, ["new"], `轉址後 ${wait}ms`);
      h.cleanup();
    }
  });

  it("第一則轉址後不久換到別的對話、2 秒後才換上：不得把第一則那個對話鋪進去", () => {
    for (let wait = 700; wait <= 1500; wait += 50) {
      const { h, go } = slowSwapPlatform({ url: "https://claude.ai/new", first: "new", swapAfter: 2000, replyAfter: 300 });
      h.clock.tick(2110);
      h.type("第一則訊息");
      h.clock.tick(100);
      h.nav("/chat/a");
      h.clock.tick(wait);
      go("/chat/b", "b");
      h.clock.tick(1900);
      assert.deepEqual(h.feedTexts(), [], `轉址後 ${wait}ms`);
      h.clock.tick(5000);
      assert.deepEqual(h.feedTexts(), ["b 問", "b 答"], `轉址後 ${wait}ms`);
      h.cleanup();
    }
  });

  it("回覆剛出現就按平台的按鈕開新對話：等換好才送，不得送進上一個對話", () => {
    for (let wait = 50; wait <= 700; wait += 50) {
      const { h, go, clicks } = slowSwapPlatform({ swapAfter: 2000 });
      h.clock.tick(2110);
      h.page.clearMessages();
      h.page.addUserMsg("剛重畫的 a 問");
      h.clock.tick(wait);
      go("/new", "new");
      h.type("新訊息");
      h.clock.tick(1900);
      assert.deepEqual(clicks, [], `重畫後 ${wait}ms`);
      h.clock.tick(20000);
      assert.deepEqual(clicks, ["new"], `重畫後 ${wait}ms`);
      h.cleanup();
    }
  });

  it("還沒送出、平台又自己改一次新對話頁的網址（/ → /new）：訊息仍要送出", () => {
    const { h, go, clicks } = slowSwapPlatform({ swapAfter: 0 });
    h.clock.tick(2110);
    go("/", "new");
    h.clock.tick(100);
    h.type("新訊息");
    h.clock.tick(200);
    h.nav("/new");
    h.clock.tick(20000);
    assert.deepEqual(clicks, ["new"]);
    h.cleanup();
  });

  // 新對話頁上已經看過的訊息，網址變成正式對話後還是同一段對話，不是別的對話留下的。
  it("日記停用時在平台上聊了第一則、轉址後才翻回：立刻鋪上", () => {
    const h = createHarness({ url: "https://claude.ai/new", enabled: false });
    h.page.addUserMsg("原生的第一則");
    h.clock.tick(800);
    h.nav("/chat/n1");
    h.clock.tick(1000);
    h.click(h.reopenBtn());
    h.clock.tick(400);
    assert.deepEqual(h.feedTexts(), ["原生的第一則"]);
    h.cleanup();
  });

  it("寫完第一則就闔上、轉址後才翻回：立刻鋪上", () => {
    const { h } = slowSwapPlatform({ url: "https://claude.ai/new", first: "new", swapAfter: 0 });
    h.clock.tick(3000);
    h.type("第一則");
    h.clock.tick(800);
    h.click(h.doc.getElementById("rd-close"));
    h.nav("/chat/n1");
    h.clock.tick(5000);
    h.click(h.reopenBtn());
    h.clock.tick(400);
    assert.deepEqual(h.feedTexts(), ["第一則", "新回覆"]);
    h.cleanup();
  });

  it("還沒送出、同一個對話只改了網址參數：訊息仍要送出", () => {
    const { h, go, clicks } = slowSwapPlatform({ swapAfter: 0 });
    h.clock.tick(2110);
    go("/chat/b", "b");
    h.clock.tick(100);
    h.type("新訊息");
    h.clock.tick(200);
    h.nav("/chat/b?x=1");
    h.clock.tick(20000);
    assert.deepEqual(clicks, ["b"]);
    assert.deepEqual(h.feedTexts(), ["b 問", "b 答", "新訊息", "新回覆"]);
    assert.strictEqual(h.pen().value, "");
    h.cleanup();
  });

  it("回覆還沒寫完時排隊的訊息，闔上日記：文字放回輸入框，不得消失", () => {
    const { h } = slowSwapPlatform({ swapAfter: 0 });
    h.clock.tick(2110);
    h.type("第一則");
    h.clock.tick(500);
    h.type("排隊的");
    h.click(h.doc.getElementById("rd-close"));
    h.clock.tick(20000);
    assert.deepEqual(h.insertedTexts(), ["第一則"]);
    assert.strictEqual(h.pen().value, "排隊的");
    h.cleanup();
  });

  // 換頁後、網址監看還沒輪到就按 Enter：這時才把排隊的文字放回輸入框，不得被這次的清空一併清掉。
  for (const typed of ["新打的", ""]) {
    it(`回合中排了一句、切走後立刻按 Enter（輸入框${typed ? "有字" : "是空的"}）：排隊的文字留在輸入框`, () => {
      const { h, go, clicks } = slowSwapPlatform({ swapAfter: 0 });
      h.clock.tick(2110);
      h.type("第一則");
      h.clock.tick(500);
      h.type("排隊的");
      go("/chat/b", "b");
      h.clock.tick(50);
      h.type(typed);
      assert.strictEqual(h.pen().value, "排隊的");
      h.clock.tick(20000);
      assert.deepEqual(h.insertedTexts(), typed ? ["第一則", "新打的"] : ["第一則"]);
      assert.deepEqual(clicks, typed ? ["a", "b"] : ["a"]);
      assert.strictEqual(h.pen().value, "排隊的");
      h.cleanup();
    });
  }

  it("回合中排了一句、離開到 /settings 後立刻按 Enter：兩句都留在輸入框", () => {
    const { h } = slowSwapPlatform({ swapAfter: 0 });
    h.clock.tick(2110);
    h.type("第一則");
    h.clock.tick(500);
    h.type("排隊的");
    h.nav("/settings");
    h.type("新打的");
    h.clock.tick(5000);
    assert.deepEqual(h.insertedTexts(), ["第一則"]);
    assert.strictEqual(h.pen().value, "排隊的\n新打的");
    h.cleanup();
  });

  it("載入中寫了兩句、目的地沒有輸入框：送不出去，兩句都放回輸入框", () => {
    const { h, go } = slowSwapPlatform({ swapAfter: 1000 });
    h.clock.tick(2110);
    go("/chat/b", "b");
    h.clock.tick(100);
    h.type("第一句");
    h.type("第二句");
    h.clock.tick(950); // 剛換上 b
    h.page.host.querySelectorAll('[contenteditable="true"]').forEach((e) => e.remove());
    h.clock.tick(20000);
    assert.deepEqual(h.insertedTexts(), []);
    assert.deepEqual(h.feedTexts(), ["b 問", "b 答", zh.no_editor]);
    assert.strictEqual(h.pen().value, "第一句\n第二句");
    h.cleanup();
  });

  // 擴充更新後，舊分頁的腳本認不出換頁、也收不到回覆：照送的話，可能送進別的對話。
  for (const how of ["", "，闔上再翻回後", "，換到別的對話後"]) {
    it(`擴充更新後沒重整的分頁${how}寫兩句：都不送，提示重新整理，文字留在輸入框`, () => {
      const { h, go } = slowSwapPlatform({ swapAfter: 0 });
      h.clock.tick(2110);
      h.win.chrome.runtime.id = undefined;
      if (how.includes("闔上")) {
        h.click(h.doc.getElementById("rd-close"));
        h.clock.tick(1000);
        h.click(h.reopenBtn());
      }
      if (how.includes("換到")) go("/chat/b", "b");
      h.clock.tick(1000);
      h.type("第一句");
      assert.strictEqual(h.pen().value, "第一句");
      h.type("第一句\n第二句");
      h.clock.tick(20000);
      assert.deepEqual(h.insertedTexts(), []);
      assert.strictEqual(h.feedTexts().at(-1), zh.stale_tab);
      assert.strictEqual(h.pen().value, "第一句\n第二句");
      assert.strictEqual(h.pen().placeholder, zh.pen_placeholder);
      h.cleanup();
    });
  }

  it("等回覆時又寫了一句、擴充這時更新：只提示一次重新整理，文字放回輸入框", () => {
    const { h } = slowSwapPlatform({ swapAfter: 0 });
    h.clock.tick(2110);
    h.type("第一句");
    h.clock.tick(1000);
    h.type("第二句");
    h.win.chrome.runtime.id = undefined;
    h.clock.tick(20000);
    assert.deepEqual(h.insertedTexts(), ["第一句"]);
    assert.deepEqual(h.feedTexts().slice(-2), ["第一句", zh.stale_tab]);
    assert.strictEqual(h.pen().value, "第二句");
    h.cleanup();
  });

  it("剛寫進平台輸入框、還沒按送出鍵擴充就更新：不得按送出鍵，文字放回輸入框", () => {
    const { h, go, clicks } = slowSwapPlatform({ swapAfter: 0 });
    h.clock.tick(2110);
    h.type("第一句");
    h.win.chrome.runtime.id = undefined;
    go("/chat/b", "b");
    h.clock.tick(20000);
    assert.deepEqual(clicks, []);
    assert.strictEqual(h.pen().value, "第一句");
    h.cleanup();
  });

  // 平台還在生成時按不到送出鍵。第一則的回覆出現，不代表第二則已經送出去。
  it("新對話頁第一則還在生成時，闔上再翻回寫下一句：文字不得消失", () => {
    for (let wait = 100; wait <= 2500; wait += 200) {
      const h = createHarness({ url: "https://claude.ai/new", beforeLoad: (win, page) => page.addEditor() });
      const editor = h.doc.querySelector('[contenteditable="true"]');
      const send = h.page.addSendBtn();
      const sent = [];
      send.addEventListener("click", () => {
        sent.push(editor.textContent);
        editor.textContent = "";
        if (sent.length > 1) return;
        send.disabled = true;
        h.page.addStopBtn();
        h.win.setTimeout(() => {
          h.nav("/chat/n1");
          h.page.addResponse("第一則的回覆");
          h.page.removeStopBtn();
          send.disabled = false;
        }, 5000);
      });
      let tooEarly = 0;
      h.doc.execCommand = (_c, _u, value) => {
        if (send.disabled) tooEarly++;
        editor.textContent = value;
        return true;
      };
      h.clock.tick(2110);
      h.type("第一則");
      h.clock.tick(100);
      h.click(h.doc.getElementById("rd-close"));
      h.clock.tick(300);
      h.click(h.reopenBtn());
      h.clock.tick(wait);
      h.type("第二則");
      h.clock.tick(100000);
      assert.strictEqual(sent.length + (h.pen().value === "第二則" ? 1 : 0), 2, `${wait}ms`);
      assert.strictEqual(tooEarly, 0, `${wait}ms：還按不到送出鍵就寫進平台輸入框`);
      h.cleanup();
    }
  });

  it("進對話後半秒內寫完、又回新對話頁（重鋪比網址監看先輪到）：文字放回輸入框", () => {
    for (let at = 500; at < 1200; at += 50) {
      const { h, go } = slowSwapPlatform({ swapAfter: 0 });
      h.clock.tick(2110);
      go("/chat/b", "b");
      h.clock.tick(at);
      h.type("寫給 b 的");
      go("/new", "new");
      h.clock.tick(20000);
      const sent = h.insertedTexts().some((text) => text.endsWith("寫給 b 的"));
      assert.strictEqual(h.pen().value, sent ? "" : "寫給 b 的", `${at}ms`);
      h.cleanup();
    }
  });

  it("輸入框高度要算進框線（少了就一直有捲軸），送出後縮回一行", () => {
    const { h } = slowSwapPlatform({ swapAfter: 0 });
    const lines = () => 30 * h.pen().value.split("\n").length;
    Object.defineProperties(h.pen(), {
      scrollHeight: { get: lines },
      clientHeight: { get: lines },
      offsetHeight: { get: () => lines() + 1 },
    });
    h.clock.tick(2110);
    h.pen().value = "一\n二";
    h.pen().dispatchEvent(new h.win.Event("input"));
    assert.strictEqual(h.pen().style.height, "61px");
    h.type(h.pen().value);
    assert.strictEqual(h.pen().style.height, "31px");
    h.cleanup();
  });

  for (const how of ["切到別的對話", "闔上再翻回"]) {
    it(`${how}時放回好幾句：輸入框跟著長高`, () => {
      const { h, go } = slowSwapPlatform({ swapAfter: 2000 });
      Object.defineProperty(h.pen(), "scrollHeight", {
        get() { return h.isHidden() ? 0 : 30 * this.value.split("\n").length; },
      });
      h.clock.tick(2110);
      go("/chat/b", "b");
      h.clock.tick(100);
      ["一", "二", "三"].forEach((x) => h.type(x));
      if (how === "切到別的對話") {
        go("/chat/c", "c");
        h.clock.tick(700);
      } else {
        h.click(h.doc.getElementById("rd-close"));
        h.clock.tick(1000);
        h.click(h.reopenBtn());
      }
      assert.strictEqual(h.pen().value, "一\n二\n三");
      assert.strictEqual(h.pen().style.height, "90px");
      h.cleanup();
    });
  }

  for (const closed of [false, true]) {
    it(`新對話頁上已有訊息且閒置、從平台側邊欄點既有對話、晚 3 秒才換上（日記${closed ? "闔著，再翻回" : "開著"}）：不得鋪上前一段`, () => {
      const { h, go } = slowSwapPlatform({ url: "https://claude.ai/new", first: "new", swapAfter: 3000 });
      const link = h.page.addHistoryLink("/chat/b", "乙");
      const label = h.doc.createElement("span");
      link.appendChild(label);
      link.addEventListener("click", (e) => {
        e.preventDefault();
        go("/chat/b", "b");
      });
      h.clock.tick(2110);
      h.page.addUserMsg("臨時問");
      h.page.addResponse("臨時答");
      if (closed) h.click(h.doc.getElementById("rd-close"));
      h.clock.tick(3000);
      h.click(label);
      h.clock.tick(1000);
      if (closed) h.click(h.reopenBtn());
      h.clock.tick(20000);
      assert.deepEqual(h.feedTexts(), ["b 問", "b 答"]);
      h.cleanup();
    });
  }

  it("在 /settings 時平台先換好下一個對話、才改網址：一到就鋪上，不得白等到過期", () => {
    const { h, go } = slowSwapPlatform({ swapAfter: 0 });
    h.clock.tick(2110);
    go("/settings", "b");
    h.clock.tick(1500);
    h.nav("/chat/b");
    h.clock.tick(2000);
    assert.deepEqual(h.feedTexts(), ["b 問", "b 答"]);
    h.cleanup();
  });

  it("還沒送出就又切到別的對話：訊息不得送過去，文字放回輸入框", () => {
    const { h, go, clicks } = slowSwapPlatform({ swapAfter: 0 });
    h.clock.tick(2110);
    go("/new", "new");
    h.clock.tick(100);
    h.type("新訊息");
    h.clock.tick(200);
    go("/chat/b", "b");
    h.clock.tick(20000);
    assert.deepEqual(clicks, []);
    assert.deepEqual(h.feedTexts(), ["b 問", "b 答"]);
    assert.strictEqual(h.pen().value, "新訊息");
    h.cleanup();
  });

  for (const how of ["闔上", "popup 停用", "離開到 /settings"]) {
    it(`還沒送出就${how}：文字放回輸入框，不得消失`, () => {
      const { h, go, clicks } = slowSwapPlatform({ swapAfter: 2000 });
      h.clock.tick(2110);
      go("/chat/b", "b");
      h.clock.tick(100);
      h.type("第一句");
      h.type("第二句");
      h.pen().value = "寫到一半";
      h.clock.tick(300);
      if (how === "闔上") h.click(h.doc.getElementById("rd-close"));
      if (how === "popup 停用") h.chrome.fire({ rd_enabled: { newValue: false } });
      if (how === "離開到 /settings") h.nav("/settings");
      h.clock.tick(5000);
      assert.ok(h.isHidden());
      assert.deepEqual(clicks, []);
      assert.strictEqual(h.pen().value, "第一句\n第二句\n寫到一半");
      h.cleanup();
    });
  }

  for (const stay of [100, 1500]) {
    it(`經過 /settings（停留 ${stay}ms）再到別的對話、晚 3 秒才換上：不得鋪上前一個對話`, () => {
      const { h, go } = slowSwapPlatform({ swapAfter: 3000 });
      h.clock.tick(2110);
      h.nav("/settings");
      h.clock.tick(stay);
      go("/chat/b", "b");
      h.clock.tick(20000);
      assert.deepEqual(h.feedTexts(), ["b 問", "b 答"]);
      h.cleanup();
    });
  }

  it("上次網址監看之後才出現的訊息，從歷史面板切走、晚 2 秒才換上：不得鋪進別的對話", () => {
    const { h, go } = slowSwapPlatform({ url: "https://claude.ai/new", first: "new", swapAfter: 2000 });
    const link = h.page.addHistoryLink("/chat/b", "乙");
    link.addEventListener("click", (e) => {
      e.preventDefault();
      go("/chat/b", "b");
    });
    h.clock.tick(2150); // 剛輪詢過（700ms 一次）
    h.page.addUserMsg("原生的第一則");
    h.click(h.doc.getElementById("rd-bookmark"));
    h.click(h.doc.querySelector(".rd-hist-item"));
    h.clock.tick(1500);
    assert.deepEqual(h.feedTexts(), []);
    h.clock.tick(10000);
    assert.deepEqual(h.feedTexts(), ["b 問", "b 答"]);
    h.cleanup();
  });

  it("換頁後平台一直沿用同樣的節點，等到過期鋪上之後闔上再翻回：立刻鋪上，不必再等一次", () => {
    const { h } = slowSwapPlatform({ swapAfter: 0 });
    h.clock.tick(2110);
    h.nav("/chat/a2");
    h.clock.tick(20000);
    assert.deepEqual(h.feedTexts(), ["a 問", "a 答"]);
    h.click(h.doc.getElementById("rd-close"));
    h.clock.tick(1000);
    h.click(h.reopenBtn());
    h.clock.tick(400);
    assert.deepEqual(h.feedTexts(), ["a 問", "a 答"]);
    h.cleanup();
  });

  it("換頁後馬上寫、回覆又很快出現：同一則回覆不得出現兩次", () => {
    const { h, go } = slowSwapPlatform({ swapAfter: 0, replyAfter: 250 });
    h.clock.tick(2110);
    go("/chat/b", "b");
    h.clock.tick(100);
    h.type("新訊息");
    h.clock.tick(20000);
    assert.deepEqual(h.feedTexts(), ["b 問", "b 答", "新訊息", "新回覆"]);
    h.cleanup();
  });

  it("開啟對話後馬上切走（內容輪詢比網址監看先輪到）：不得把前一個對話留在畫面上", () => {
    const { h, go } = slowSwapPlatform({ swapAfter: 2000 });
    h.clock.tick(200);
    go("/chat/b", "b");
    h.clock.tick(20000);
    assert.deepEqual(h.feedTexts(), ["b 問", "b 答"]);
    h.cleanup();
  });

  it("逐字寫上去的回合之後不經歷史面板換頁、晚 2 秒才換上：不得鋪上前一個對話", () => {
    const { h, go } = slowSwapPlatform({ swapAfter: 2000 });
    h.clock.tick(2110);
    h.page.clearMessages(); // 平台重掛載：載入時記過的節點都不在了，只剩新回合的
    h.type("甲");
    h.clock.tick(20000);
    go("/chat/b", "b");
    h.clock.tick(1500);
    assert.deepEqual(h.feedTexts(), []);
    h.clock.tick(10000);
    assert.deepEqual(h.feedTexts(), ["b 問", "b 答"]);
    h.cleanup();
  });

  it("對話還在載入時寫了一句、馬上又切走（內容輪詢比網址監看先輪到）：不得寫進下一個對話", () => {
    for (let at = 50; at <= 1500; at += 50) {
      const h = createHarness({
        url: "https://claude.ai/chat/a",
        beforeLoad: (win, page) => {
          page.addEditor();
          page.addSendBtn();
        },
      });
      h.type("寫給 a 的");
      h.clock.tick(at);
      h.nav("/chat/b");
      h.page.addUserMsg("b 問");
      h.clock.tick(20000);
      assert.deepEqual(h.insertedTexts(), [], `${at}ms 後切走`);
      assert.deepEqual(h.feedTexts(), ["b 問"], `${at}ms 後切走`);
      h.cleanup();
    }
  });

  it("首訊轉址時平台自己發假的 popstate：仍是同一回合", () => {
    const h = createHarness({
      url: "https://claude.ai/new",
      beforeLoad: (win, page) => {
        page.addEditor();
        page.addSendBtn();
      },
    });
    h.clock.tick(3000);
    h.type("第一則");
    h.type("排隊的追問");
    h.nav("/chat/n1");
    h.win.dispatchEvent(new h.win.PopStateEvent("popstate"));
    h.clock.tick(1400);
    h.page.addResponse("第一則回覆");
    h.clock.tick(20000);
    assert.ok(feedIncludes(h, "第一則回覆"));
    assert.ok(h.insertedTexts().includes("排隊的追問"));
    h.cleanup();
  });

  for (const steps of [["/project/local-abc"], []]) {
    it(`第一則還在等回覆、按瀏覽器上一頁回到別的對話（起點：${steps[0] || "/new"}）：放棄本回合與排隊訊息`, () => {
      const h = createHarness({
        url: "https://claude.ai/chat/old",
        beforeLoad: (win, page) => {
          page.addEditor();
          page.addSendBtn();
        },
        patchPlatforms: (platforms) => {
          platforms.claude.isPendingConversationPath = (p) => /^\/project\/local-/.test(p);
        },
      });
      h.nav("/new");
      h.clock.tick(5000);
      h.type("第一則");
      steps.forEach((p) => h.nav(p));
      h.clock.tick(1400);
      h.type("排隊的追問");
      h.win.history.go(-1 - steps.length);
      h.clock.tick(10);
      assert.strictEqual(h.win.location.pathname, "/chat/old", "夾具應真的回到上一頁");
      h.page.addUserMsg("舊問");
      h.page.addResponse("舊答");
      h.clock.tick(20000);
      assert.ok(!h.insertedTexts().includes("排隊的追問"));
      assert.deepEqual(h.feedTexts(), ["舊問", "舊答"]);
      h.cleanup();
    });
  }
});

// 會記得每個對話內容的小平台：送出的字真的進到哪個對話、日記輸入框剩什麼，都看得到。
// 使用者寫的每一句，要嘛在寫的那個對話出現剛好一次，要嘛回到日記輸入框。
describe("寫下的字：送進當時的對話剛好一次，或回到日記輸入框", () => {
  function livePlatform({ url, convs = {}, drafts = {}, button = true, blocked = false, chatgpt = false, onEnter = "send", reuse = false }) {
    const sent = [];
    let cur = url;
    let swapId = 0;
    let editor;
    const p = { sent, blocked, onSend: () => {} };
    const mark = (node, role) => { if (chatgpt) node.setAttribute("data-message-author-role", role); };
    const add = (page, role, text) =>
      mark(role === "user" ? page.addUserMsg(text) : page.addResponse(text).inner, role);
    const send = () => {
      const text = editor.textContent;
      if (!text || p.blocked) return;
      sent.push([cur, text.split("\n\n").pop()]);
      if (onEnter === "slow") { // 先清空輸入框，訊息晚一點才出現
        h.win.setTimeout(() => { editor.textContent = ""; }, 30);
        h.win.setTimeout(() => add(h.page, "user", text), 600);
        p.onSend(sent.length);
        return;
      }
      editor.textContent = "";
      add(h.page, "user", text);
      p.onSend(sent.length);
    };
    const mount = (page) => {
      page.host.innerHTML = "";
      (convs[cur] || []).forEach((text, i) => add(page, i % 2 ? "assistant" : "user", text));
      if (reuse && editor) { // 平台沿用同一個輸入框，只換內容
        page.host.appendChild(editor);
      } else {
        editor = page.addEditor();
        editor.tabIndex = 0;
        editor.addEventListener("keydown", () => {
          if (onEnter === "ignore" || (onEnter === "focused" && h.doc.activeElement !== editor)) return;
          send();
        });
      }
      if (chatgpt) editor.id = "prompt-textarea";
      editor.textContent = drafts[cur] || "";
      if (!button) return;
      const btn = page.addSendBtn();
      btn.setAttribute("data-testid", "send-button");
      btn.disabled = p.blocked;
      btn.addEventListener("click", send);
    };
    const h = createHarness({
      url: (chatgpt ? "https://chatgpt.com" : "https://claude.ai") + url,
      beforeLoad: (win, page) => mount(page),
    });
    h.doc.execCommand = (_c, _u, value) => { editor.textContent = value; return true; };
    const swap = (path, delay = 0) => {
      const id = ++swapId;
      h.win.setTimeout(() => { if (id === swapId) { cur = path; mount(h.page); } }, delay);
    };
    return Object.assign(p, {
      h,
      swap,
      go(path, delay) { h.nav(path); swap(path, delay); },
      reply: (text) => add(h.page, "assistant", text),
      editor: () => editor,
      untilSent(step) { // 送不出去要失敗，不能一直等下去
        for (let i = 0; i < 2000 && !sent.length; i++) h.clock.tick(step);
        assert.ok(sent.length, "等不到送出");
      },
      sendable() { p.blocked = false; h.doc.querySelectorAll("#host-fixture button").forEach((b) => { b.disabled = false; }); },
    });
  }
  const A = { "/chat/a": ["a 問", "a 答"] };
  // 整頁離開，同一個分頁載入新對話頁
  function leavePage(h) {
    h.win.dispatchEvent(new h.win.Event("pagehide"));
    const saved = { ...h.win.sessionStorage };
    const next = createHarness({
      url: "https://claude.ai/new",
      beforeLoad: (win) => Object.entries(saved).forEach(([k, v]) => win.sessionStorage.setItem(k, v)),
    });
    next.clock.tick(1000);
    return next;
  }

  for (const button of [true, false]) for (const draft of ["", "舊草稿"]) {
    it(`平台把寫進去的字改回${draft || "空的"}（${button ? "有送出鍵" : "只能按 Enter"}）：不得送出，字要回到日記`, () => {
      const p = livePlatform({ url: "/chat/a", convs: A, button, drafts: { "/chat/a": draft } });
      p.h.doc.execCommand = (_c, _u, value) => {
        p.editor().textContent = value;
        Promise.resolve().then(() => { p.editor().textContent = draft; });
        p.editor().textContent = draft; // 假時鐘不等 microtask，直接還原
        return true;
      };
      p.h.clock.tick(1000);
      p.h.type("第一句");
      p.h.clock.tick(45000);
      assert.deepEqual(p.sent, []);
      assert.strictEqual(p.h.pen().value, "第一句");
      p.h.cleanup();
    });
  }

  it("平台晚 0.2 秒才把字放進輸入框：等它放好才送，不得送出舊草稿", () => {
    const p = livePlatform({ url: "/chat/a", convs: A, drafts: { "/chat/a": "舊草稿" } });
    p.h.doc.execCommand = (_c, _u, value) => {
      p.h.win.setTimeout(() => { p.editor().textContent = value; }, 200);
      return true;
    };
    p.h.clock.tick(1000);
    p.h.type("第一句");
    p.h.clock.tick(2000);
    assert.deepEqual(p.sent, [["/chat/a", "第一句"]]);
    p.h.cleanup();
  });

  it("平台晚 0.2 秒才把字放進輸入框、又沒收下：那句要回到日記", () => {
    const p = livePlatform({ url: "/chat/a", convs: A, blocked: true });
    p.h.doc.querySelector('[data-testid="send-button"]').disabled = false;
    p.h.doc.execCommand = (_c, _u, value) => {
      p.h.win.setTimeout(() => { p.editor().textContent = value; }, 200);
      return true;
    };
    p.h.clock.tick(1000);
    p.h.type("第一句");
    p.h.clock.tick(45000);
    assert.deepEqual(p.sent, []);
    assert.strictEqual(p.h.pen().value, "第一句");
    p.h.cleanup();
  });

  // 平台會整理格式時，輸入框裡的字和使用者寫的不一樣
  const tidy = (p, delay) => {
    p.h.doc.execCommand = (_c, _u, value) => {
      const done = () => { p.editor().textContent = value.replace(/^(1\.|-|#) /gm, "").replace(/\*\*/g, ""); };
      p.editor().textContent = value;
      if (delay === undefined) done();
      else p.h.win.setTimeout(done, delay);
      return true;
    };
  };
  for (const text of ["1. 牛奶", "- 牛奶", "# **牛奶**"]) {
    it(`平台會整理格式，輸入框裡已經留著同一句：「${text}」照樣送得出去`, () => {
      const p = livePlatform({ url: "/chat/a", convs: A, drafts: { "/chat/a": "牛奶" } });
      tidy(p);
      p.h.clock.tick(1000);
      p.h.type(text);
      p.h.clock.tick(2000);
      assert.deepEqual(p.sent, [["/chat/a", "牛奶"]]);
      p.h.cleanup();
    });
  }
  for (const delay of [0, 20]) {
    it(`平台晚 ${delay}ms 才整理格式：照樣送得出去`, () => {
      const p = livePlatform({ url: "/chat/a", convs: A });
      tidy(p, delay);
      p.h.clock.tick(1000);
      p.h.type("1. 牛奶");
      p.h.clock.tick(2000);
      assert.deepEqual(p.sent, [["/chat/a", "牛奶"]]);
      p.h.cleanup();
    });
  }

  // 平台把字整理成別的樣子、又沒收下：那句留在平台的輸入框，還給使用者後重送，內容與寫之前一樣
  for (const [text, tidied] of [
    ["牛奶 -> 起司", "牛奶 → 起司"],
    ["```js\nlet a;\n```", "let a;"],
    ["看[說明](https://example.com/a_b)", "看說明"],
    ["> - 牛奶", "牛奶"],
    ["- [x] 牛奶", "牛奶"],
    ["牛奶 (c)", "牛奶 ©"], // 認不出是同一句的，靠上次寫入的樣子
  ]) for (const reload of [false, true]) {
    if (reload && text.includes("(c)")) continue;
    it(`平台整理成「${tidied}」又沒收下，${reload ? "重新整理後" : ""}重送「${text.replace(/\n/g, " ")}」送得出去`, async () => {
      const p = livePlatform({ url: "/chat/a", convs: A, blocked: !reload, drafts: { "/chat/a": reload ? tidied : "" } });
      p.h.doc.querySelector('[data-testid="send-button"]').disabled = false;
      p.h.doc.execCommand = (_c, _u, value) => {
        p.editor().textContent = value;
        Promise.resolve().then(() => { p.editor().textContent = tidied; });
        return true;
      };
      const send = async () => {
        p.h.type(text);
        await new Promise((resolve) => setImmediate(resolve));
        p.h.clock.tick(45000);
      };
      p.h.clock.tick(1000);
      if (!reload) {
        await send();
        assert.strictEqual(p.h.pen().value, text);
        p.blocked = false;
      }
      await send();
      assert.deepEqual(p.sent, [["/chat/a", tidied]]);
      p.h.cleanup();
    });
  }

  for (const button of [true, false]) {
    it(`輸入框原本有舊草稿，平台在寫入後馬上清空（${button ? "有送出鍵" : "只能按 Enter"}）：字要回到日記`, async () => {
      const p = livePlatform({ url: "/chat/a", convs: A, button, drafts: { "/chat/a": "舊草稿" } });
      p.h.doc.execCommand = (_c, _u, value) => {
        p.editor().textContent = value;
        Promise.resolve().then(() => { p.editor().textContent = ""; });
        return true;
      };
      p.h.clock.tick(1000);
      p.h.type("第一句");
      await new Promise((resolve) => setImmediate(resolve));
      p.h.clock.tick(45000);
      assert.deepEqual(p.sent, []);
      assert.strictEqual(p.h.pen().value, "第一句");
      p.h.cleanup();
    });
  }

  it("輸入框原本有舊草稿，平台先清空、0.2 秒後才放進來：等它放好才送", async () => {
    const p = livePlatform({ url: "/chat/a", convs: A, drafts: { "/chat/a": "舊草稿" } });
    p.h.doc.execCommand = (_c, _u, value) => {
      p.editor().textContent = "";
      p.h.win.setTimeout(() => { p.editor().textContent = value; }, 200);
      return true;
    };
    p.h.clock.tick(1000);
    p.h.type("第一句");
    await new Promise((resolve) => setImmediate(resolve));
    p.h.clock.tick(2000);
    assert.deepEqual(p.sent, [["/chat/a", "第一句"]]);
    p.h.cleanup();
  });

  it("平台晚一點才放進來，送出後把舊草稿放回輸入框、訊息很慢才出現：不得當成沒送出", async () => {
    const p = livePlatform({ url: "/chat/a", convs: { ...A, "/chat/b": ["b 問", "b 答"] }, drafts: { "/chat/a": "舊草稿" } });
    p.h.doc.execCommand = (_c, _u, value) => {
      p.h.win.setTimeout(() => { p.editor().textContent = value; }, 200);
      return true;
    };
    p.onSend = () => {
      Array.from(p.h.doc.querySelectorAll('[data-testid="user-message"]')).pop().remove();
      p.editor().textContent = "舊草稿";
    };
    p.h.clock.tick(1000);
    p.h.type("第一句");
    await new Promise((resolve) => setImmediate(resolve));
    p.h.clock.tick(5000);
    assert.deepEqual(p.sent, [["/chat/a", "第一句"]]);
    p.go("/chat/b", 100);
    p.h.clock.tick(3000);
    assert.strictEqual(p.h.pen().value, "");
    p.h.cleanup();
  });

  for (const leaveAt of [0, 8000]) {
    const when = leaveAt ? "切走" : "等不到回覆";
    const finish = (p) => {
      if (leaveAt) { p.h.clock.tick(leaveAt); p.go("/chat/b", 100); }
      p.h.clock.tick(45000);
      assert.strictEqual(p.h.pen().value, "1. 買菜\n2. 煮飯");
      p.h.cleanup();
    };
    const convs = { ...A, "/chat/b": ["b 問", "b 答"] };

    it(`按了送出鍵才整理成清單、又沒收下，${when}時字要回到日記`, () => {
      const p = livePlatform({ url: "/chat/a", convs, blocked: true });
      p.h.doc.querySelector('[data-testid="send-button"]').disabled = false;
      p.h.doc.execCommand = (_c, _u, value) => {
        p.editor().textContent = value;
        p.h.win.setTimeout(() => { p.editor().textContent = "買菜煮飯"; }, 100);
        return true;
      };
      p.h.clock.tick(1000);
      p.h.type("1. 買菜\n2. 煮飯");
      finish(p);
    });

    it(`平台整理成清單並收下，5 秒後失敗、放回原文，${when}時字要回到日記`, () => {
      const p = livePlatform({ url: "/chat/a", convs });
      p.h.doc.execCommand = () => { p.editor().textContent = "買菜煮飯"; return true; };
      p.onSend = () => p.h.win.setTimeout(() => {
        Array.from(p.h.doc.querySelectorAll('[data-testid="user-message"]')).pop().remove();
        p.editor().textContent = "1. 買菜\n2. 煮飯";
      }, 5000);
      p.h.clock.tick(1000);
      p.h.type("1. 買菜\n2. 煮飯");
      finish(p);
    });
  }

  for (const next of [null, "第二句"]) {
    it(`平台沒收下、馬上回一則短短的錯誤（${next ? "有排隊的下一句" : "只有一句"}）：字要回到日記`, () => {
      const p = livePlatform({ url: "/chat/a", convs: A, blocked: true });
      p.h.doc.querySelector('[data-testid="send-button"]').disabled = false;
      p.h.clock.tick(1000);
      p.h.type("第一句");
      if (next) p.h.type(next);
      p.h.clock.tick(200);
      p.h.page.addStopBtn();
      p.h.clock.tick(500);
      p.h.page.removeStopBtn();
      p.reply("錯誤");
      p.h.clock.tick(45000);
      assert.deepEqual(p.sent, []);
      assert.strictEqual(p.h.pen().value, next ? "第一句\n第二句" : "第一句");
      p.h.cleanup();
    });
  }

  it("字被別的方式送出（例如按住 Enter），過了一會兒訊息才出現：歸還前要再看一次頁面", () => {
    const p = livePlatform({ url: "/chat/a", convs: A });
    p.h.doc.execCommand = (_c, _u, value) => {
      p.editor().textContent = value;
      p.h.win.setTimeout(() => { p.editor().textContent = ""; }, 10);
      p.h.win.setTimeout(() => p.h.page.addUserMsg(value), 2000);
      return true;
    };
    p.h.clock.tick(1000);
    p.h.type("第一句");
    p.h.clock.tick(45000);
    assert.strictEqual(p.h.pen().value, "");
    p.h.cleanup();
  });

  it("回覆不到 3 秒就寫完：排隊的下一句馬上送", () => {
    const p = livePlatform({ url: "/chat/a", convs: A });
    p.h.clock.tick(1000);
    p.h.type("第一句");
    p.h.type("第二句");
    p.h.clock.tick(200);
    p.h.page.addStopBtn();
    p.h.clock.tick(500);
    p.h.page.removeStopBtn();
    p.reply("好");
    p.h.clock.tick(2200);
    assert.deepEqual(p.sent.map(([, text]) => text), ["第一句", "第二句"]);
    p.h.cleanup();
  });

  it("上一句沒收下、還留在平台輸入框，改寫別的句子卻沒寫進去：不得送出上一句", async () => {
    const p = livePlatform({ url: "/chat/a", convs: A, blocked: true });
    p.h.doc.querySelector('[data-testid="send-button"]').disabled = false;
    p.h.clock.tick(1000);
    p.h.type("第一句");
    await new Promise((resolve) => setImmediate(resolve));
    p.h.clock.tick(45000);
    assert.strictEqual(p.h.pen().value, "第一句");
    p.blocked = false;
    p.h.doc.execCommand = () => true;
    p.h.type("第二句");
    await new Promise((resolve) => setImmediate(resolve));
    p.h.clock.tick(45000);
    assert.deepEqual(p.sent, []);
    assert.strictEqual(p.h.pen().value, "第二句");
    p.h.cleanup();
  });

  it("整句都是符號、平台換成別的符號（舊草稿）：不得送出", () => {
    const p = livePlatform({ url: "/chat/a", convs: A });
    p.h.doc.execCommand = () => { p.h.win.setTimeout(() => { p.editor().textContent = "😀"; }, 20); return true; };
    p.h.clock.tick(1000);
    p.h.type("👍");
    p.h.clock.tick(45000);
    assert.deepEqual(p.sent, []);
    assert.strictEqual(p.h.pen().value, "👍");
    p.h.cleanup();
  });

  it("只有格式記號的字（***）被平台清空：不得當成寫進去了", () => {
    const p = livePlatform({ url: "/chat/a", convs: A });
    p.h.doc.execCommand = () => true;
    p.h.clock.tick(1000);
    p.h.type("***");
    p.h.clock.tick(45000);
    assert.strictEqual(p.h.pen().value, "***");
    p.h.cleanup();
  });

  it("訊息已由別的方式送出（例如按住 Enter），0.5 秒內就切走：不得又放回", () => {
    for (const at of [60, 200, 400, 600]) {
      const p = livePlatform({ url: "/chat/a", convs: { ...A, "/chat/b": ["b 問", "b 答"] } });
      p.h.clock.tick(1000);
      const btn = p.h.doc.querySelector('[data-testid="send-button"]');
      p.h.type("第一句");
      btn.disabled = true;
      p.h.clock.tick(20);
      p.editor().dispatchEvent(new p.h.win.KeyboardEvent("keydown", { key: "Enter" }));
      p.h.clock.tick(at - 20);
      p.go("/chat/b", 100);
      p.h.clock.tick(5000);
      assert.strictEqual(p.sent.length, 1);
      assert.strictEqual(p.h.pen().value, "", `${at}ms`);
      p.h.cleanup();
    }
  });

  it("popup 關掉人設：新對話第一則只送使用者寫的字", () => {
    const h = createHarness({ url: "https://claude.ai/new", beforeLoad: (_w, page) => { page.addEditor(); page.addSendBtn(); } });
    h.chrome.fire({ rd_persona: { newValue: false } });
    h.clock.tick(5000);
    h.type("第一句");
    h.clock.tick(1000);
    assert.deepEqual(h.insertedTexts(), ["第一句"]);
    h.cleanup();
  });

  it("無痕對話第二句沒送出、放回後重寫：不得再前置一次人設", () => {
    const p = livePlatform({ url: "/new?incognito" });
    const written = [];
    const exec = p.h.doc.execCommand;
    p.h.doc.execCommand = (c, u, value) => { written.push(value); return exec(c, u, value); };
    p.h.clock.tick(5000);
    p.h.type("第一句");
    p.h.clock.tick(500);
    p.reply("一 答");
    p.h.clock.tick(20000);
    p.h.doc.querySelector('[data-testid="send-button"]').disabled = true;
    p.h.type("第二句");
    p.h.clock.tick(500);
    p.h.click(p.h.doc.getElementById("rd-close"));
    p.h.click(p.h.reopenBtn());
    p.h.clock.tick(5000);
    assert.strictEqual(p.h.pen().value, "第二句");
    p.sendable();
    p.h.type("第二句");
    p.h.clock.tick(1000);
    assert.ok(written[0].length > "第一句".length); // 第一句有人設
    assert.deepEqual(written.slice(1).filter((t) => t !== "第二句"), []);
    p.h.cleanup();
  });

  it("日記開著時，只有平台輸入框的焦點會被拿回來：日記的按鈕仍可用鍵盤操作", () => {
    const p = livePlatform({ url: "/chat/a", convs: A });
    p.h.clock.tick(1000);
    p.editor().focus();
    p.h.clock.tick(10);
    assert.strictEqual(p.h.doc.activeElement, p.h.pen());
    const close = p.h.doc.getElementById("rd-close");
    close.tabIndex = 0;
    close.focus();
    p.h.clock.tick(10);
    assert.strictEqual(p.h.doc.activeElement, close);
    p.h.cleanup();
  });

  it("從對話來到新對話頁，平台之後又從 / 換到 /new 時清空輸入框：不得當成已送出", () => {
    const p = livePlatform({ url: "/chat/a", convs: A, button: false, onEnter: "ignore", reuse: true });
    p.h.clock.tick(1000);
    p.go("/", 100);
    p.h.clock.tick(5000);
    p.go("/new", 1850);
    p.h.clock.tick(1000);
    p.h.type("第一句");
    p.h.clock.tick(45000);
    assert.deepEqual(p.sent, []);
    assert.strictEqual(p.h.pen().value, "第一句");
    p.h.cleanup();
  });

  it("等回覆時輸入框的提示是「回覆中」，換語言也一樣；寫完就換回來", () => {
    const p = livePlatform({ url: "/chat/a", convs: { ...A, "/chat/b": ["b 問", "b 答"] } });
    p.h.clock.tick(1000);
    p.h.type("第一句");
    p.h.clock.tick(500);
    assert.match(p.h.pen().placeholder, /正在回覆/);
    p.h.chrome.fire({ language: { newValue: "en" } });
    assert.match(p.h.pen().placeholder, /replying/);
    p.reply("一 答");
    p.h.clock.tick(20000);
    assert.match(p.h.pen().placeholder, /Write here/);
    p.h.chrome.fire({ language: { newValue: "zh_TW" } });
    assert.match(p.h.pen().placeholder, /在此落筆/);
    p.go("/chat/b", 3000); // 內容還沒鋪好時寫的字會排隊，提示也是「回覆中」
    p.h.clock.tick(1000);
    p.h.type("第二句");
    assert.match(p.h.pen().placeholder, /正在回覆/);
    p.h.chrome.fire({ language: { newValue: "en" } });
    assert.match(p.h.pen().placeholder, /replying/);
    p.h.cleanup();
  });

  it("Enter 沒被收下、平台隨即換上空的輸入框：不得當成已送出", () => {
    const p = livePlatform({ url: "/chat/a", convs: A, button: false, onEnter: "ignore" });
    p.h.clock.tick(1000);
    p.h.type("第一句");
    p.h.clock.tick(700);
    p.swap("/chat/a");
    p.h.clock.tick(45000);
    assert.deepEqual(p.sent, []);
    assert.strictEqual(p.h.pen().value, "第一句");
    p.h.cleanup();
  });

  it("Enter 沒被收下、平台清空舊輸入框再換上新的：不得當成已送出", () => {
    const p = livePlatform({ url: "/chat/a", convs: A, button: false, onEnter: "ignore" });
    p.h.clock.tick(1000);
    p.h.type("第一句");
    const old = p.editor();
    old.addEventListener("keydown", () => {
      p.h.win.setTimeout(() => { old.textContent = ""; }, 50);
      p.swap("/chat/a", 50);
    });
    p.h.clock.tick(45000);
    assert.deepEqual(p.sent, []);
    assert.strictEqual(p.h.pen().value, "第一句");
    p.h.cleanup();
  });

  it("Enter 送出後 0.7 秒才清空輸入框，畫面上的訊息又和原文不同：仍認得已送出", () => {
    const p = livePlatform({ url: "/chat/a", convs: A, button: false, onEnter: "ignore" });
    p.h.clock.tick(1000);
    p.h.type("牛奶 :)");
    p.editor().addEventListener("keydown", () => { // 換成表情符號，不在認得的格式整理裡
      p.h.win.setTimeout(() => { p.editor().textContent = ""; p.h.page.addUserMsg("牛奶 🙂"); p.reply("一 答"); }, 700);
    });
    p.h.clock.tick(45000);
    assert.strictEqual(p.h.pen().value, "");
    p.h.cleanup();
  });

  it("暫時路徑上點了別的對話、平台還沒換過去又點目前這個：排隊的字不得送進別的對話", () => {
    const current = "/c/local-chatgpt%3A11111111-2222-3333-4444-555555555555";
    const other = "/c/" + "b".repeat(24);
    const h = createHarness({
      url: "https://chatgpt.com/",
      beforeLoad: (_w, page) => {
        page.addEditor().id = "prompt-textarea";
        page.addSendBtn().setAttribute("data-testid", "send-button");
      },
    });
    h.clock.tick(5000);
    h.type("第一則");
    h.clock.tick(500);
    const toOther = h.page.addHistoryLink(other, "乙");
    const toCurrent = h.page.addHistoryLink(current, "本頁");
    toOther.addEventListener("click", (e) => { e.preventDefault(); h.win.setTimeout(() => h.nav(other), 1000); });
    toCurrent.addEventListener("click", (e) => e.preventDefault());
    h.nav(current);
    h.clock.tick(800);
    h.type("排隊");
    h.click(toOther);
    h.clock.tick(300);
    h.click(toCurrent);
    h.clock.tick(900);
    h.page.addResponse("乙答").inner.setAttribute("data-message-author-role", "assistant");
    h.clock.tick(30000);
    assert.strictEqual(h.insertedTexts().length, 1);
    assert.strictEqual(h.pen().value, "排隊");
    h.cleanup();
  });

  it("Enter 沒被收下、平台自己從 / 換到 /new 時清空輸入框：不得當成已送出", () => {
    const p = livePlatform({ url: "/", button: false, onEnter: "ignore", reuse: true });
    p.h.clock.tick(1000);
    p.go("/new", 1850);
    p.h.clock.tick(1000);
    p.h.type("第一句");
    p.h.clock.tick(45000);
    assert.deepEqual(p.sent, []);
    assert.strictEqual(p.h.pen().value, "第一句");
    p.h.cleanup();
  });

  it("平台收下了、輸入框卻還留著那句：不得又放回日記", () => {
    const p = livePlatform({ url: "/chat/a", convs: A });
    p.h.clock.tick(1000);
    p.h.type("第一句");
    p.h.doc.querySelector('[data-testid="send-button"]').addEventListener("click", () => { p.editor().textContent = "第一句"; });
    p.h.clock.tick(45000);
    assert.strictEqual(p.sent.length, 1);
    assert.strictEqual(p.h.pen().value, "");
    p.h.cleanup();
  });

  it("回覆寫完後，平台輸入框又出現同一句（例如在平台上改寫那則訊息）：切走時不得放回日記", () => {
    const p = livePlatform({ url: "/chat/a", convs: { ...A, "/chat/b": ["b 問", "b 答"] } });
    p.h.clock.tick(1000);
    p.h.type("第一句");
    p.reply("一 答");
    p.h.clock.tick(20000);
    p.h.doc.querySelectorAll('[data-testid="user-message"]')[1].remove();
    p.editor().textContent = "第一句";
    p.h.clock.tick(2000);
    p.go("/chat/b", 0);
    p.h.clock.tick(5000);
    assert.strictEqual(p.sent.length, 1);
    assert.strictEqual(p.h.pen().value, "");
    p.h.cleanup();
  });

  it("用 Enter 送出、清空前就轉址，畫面上的訊息又和原文不同：仍認得已送出", () => {
    const p = livePlatform({ url: "/new", button: false, onEnter: "ignore" });
    p.h.clock.tick(5000);
    p.h.type("1. 牛奶");
    p.editor().addEventListener("keydown", () => {
      p.h.win.setTimeout(() => p.h.nav("/chat/x"), 50);
      p.h.win.setTimeout(() => { p.editor().textContent = ""; }, 250);
      p.h.win.setTimeout(() => { p.h.page.addUserMsg("牛奶"); p.reply("一 答"); }, 600);
    });
    p.h.clock.tick(20000);
    assert.strictEqual(p.h.pen().value, "");
    p.h.cleanup();
  });

  it("用 Enter 送出後，焦點當下就回到日記，不等下一輪", () => {
    const p = livePlatform({ url: "/chat/a", convs: A, button: false });
    p.h.clock.tick(1000);
    p.h.type("第一句");
    let during = 0;
    const active = [];
    p.editor().addEventListener("focusin", () => { // 比日記自己的 focusin 早排，趕在它還焦點之前看
      during++;
      p.h.win.setTimeout(() => active.push(p.h.doc.activeElement === p.h.pen()), 0);
    });
    p.h.clock.tick(3000);
    assert.ok(during > 0);
    assert.ok(active.every(Boolean));
    p.h.cleanup();
  });

  it("等選字時換了對話：不論何時選完字，接著寫的字都不得送進舊畫面", () => {
    for (let at = 0; at <= 1300; at += 50) {
      const p = livePlatform({ url: "/chat/a", convs: { ...A, "/chat/b": ["b 問", "b 答"] } });
      p.h.clock.tick(1000);
      p.h.type("第一句");
      p.h.type("第二句");
      const ime = (type) => p.h.pen().dispatchEvent(new p.h.win.Event(type, { bubbles: true }));
      ime("compositionstart");
      p.reply("一 答");
      p.h.clock.tick(20000);
      p.go("/chat/b", 3000);
      p.h.clock.tick(at);
      ime("compositionend");
      p.h.type("第三句");
      p.h.clock.tick(20000);
      assert.ok(!p.sent.some(([path, text]) => path === "/chat/a" && text !== "第一句"), `換頁後 ${at}ms：${JSON.stringify(p.sent)}`);
      p.h.cleanup();
    }
  });

  it("回覆寫完時焦點不在任何輸入框：回到日記", () => {
    const p = livePlatform({ url: "/chat/a", convs: A });
    p.h.clock.tick(1000);
    p.h.type("第一句");
    p.h.clock.tick(1000);
    p.h.pen().blur();
    p.reply("一 答");
    p.h.clock.tick(20000);
    assert.strictEqual(p.h.doc.activeElement, p.h.pen());
    p.h.cleanup();
  });

  it("還在等送出鍵能按時闔上再翻回：文字回到輸入框，之後不會自己送出", () => {
    const p = livePlatform({ url: "/chat/a", convs: A, blocked: true });
    p.h.clock.tick(1000);
    p.h.type("第一句");
    p.h.clock.tick(60);
    p.h.click(p.h.doc.getElementById("rd-close"));
    p.h.clock.tick(20);
    p.h.click(p.h.reopenBtn());
    p.h.clock.tick(320); // 內容重鋪好，這時還在重試按送出鍵
    assert.strictEqual(p.h.pen().value, "第一句");
    p.sendable();
    p.h.clock.tick(5000);
    assert.deepEqual(p.sent, []);
    assert.strictEqual(p.h.pen().value, "第一句");
    p.h.cleanup();
  });

  it("剛寫完、平台把 / 改成 /new 並換上有舊草稿的輸入框：文字回到輸入框，不得送出舊草稿", () => {
    const p = livePlatform({ url: "/", drafts: { "/new": "舊草稿" } });
    p.h.clock.tick(1000);
    p.h.type("第一句");
    p.h.clock.tick(20);
    p.go("/new");
    p.h.clock.tick(5000);
    assert.deepEqual(p.sent, []);
    assert.strictEqual(p.h.pen().value, "第一句");
    p.h.cleanup();
  });

  for (const [what, draft] of [["換成舊草稿", "舊草稿"], ["清空", ""]]) {
    it(`剛寫完、平台沿用同一個輸入框但內容被${what}：不得送出，文字回到輸入框`, () => {
      const p = livePlatform({ url: "/", drafts: { "/new": draft }, reuse: true });
      p.h.clock.tick(1000);
      p.h.type("第一句");
      p.h.clock.tick(20);
      p.go("/new");
      p.h.clock.tick(5000);
      assert.deepEqual(p.sent, []);
      assert.strictEqual(p.h.pen().value, "第一句");
      p.h.cleanup();
    });
  }

  it("剛寫完、平台在同一個對話把舊草稿放回同一個輸入框：不得送出，等不到回覆就放回輸入框", () => {
    const p = livePlatform({ url: "/chat/a", convs: A });
    p.h.clock.tick(1000);
    p.h.type("第一句");
    p.h.win.setTimeout(() => { p.editor().textContent = "舊草稿"; }, 20);
    p.h.clock.tick(45000);
    assert.deepEqual(p.sent, []);
    assert.strictEqual(p.h.pen().value, "第一句");
    p.h.cleanup();
  });

  it("平台編輯器寫入後馬上自動整理成別的樣子（例如箭頭符號）：照常送出", async () => {
    const p = livePlatform({ url: "/chat/a", convs: A });
    p.h.doc.execCommand = (_c, _u, value) => {
      p.editor().textContent = value;
      Promise.resolve().then(() => { p.editor().textContent = value.replace("->", "→"); });
      return true;
    };
    p.h.clock.tick(1000);
    p.h.type("牛奶 -> 起司");
    await new Promise((resolve) => setImmediate(resolve));
    p.h.clock.tick(1000);
    assert.deepEqual(p.sent, [["/chat/a", "牛奶 → 起司"]]);
    p.h.cleanup();
  });

  it("送出鍵還不能按時，訊息已由別的方式送出（例如按住 Enter）：不得又放回", () => {
    const p = livePlatform({ url: "/chat/a", convs: A, blocked: true });
    p.h.clock.tick(1000);
    p.h.type("第一句");
    p.h.clock.tick(120);
    p.editor().textContent = "";
    p.h.page.addUserMsg("第一句");
    p.h.clock.tick(1000);
    p.reply("回覆");
    p.h.clock.tick(12000);
    assert.ok(p.h.feedTexts().includes("回覆"));
    assert.strictEqual(p.h.pen().value, "");
    p.h.cleanup();
  });

  for (const [chatgpt, from, to] of [[false, "/new?incognito", "/new"], [true, "/?temporary-chat=true", "/"]]) {
    it(`在 ${from} 聊過，闔上再翻開後排了一句就開新對話：不得送進新對話`, () => {
      const p = livePlatform({ url: from, chatgpt });
      p.onSend = (n) => {
        if (n > 1) return;
        p.h.win.setTimeout(() => p.h.page.addStopBtn().setAttribute("data-testid", "stop-button"), 100);
      };
      p.h.clock.tick(1000);
      p.h.type("第一句");
      p.h.clock.tick(3000);
      p.h.click(p.h.doc.getElementById("rd-close"));
      p.h.clock.tick(200);
      p.h.click(p.h.reopenBtn());
      p.h.clock.tick(500);
      p.h.type("第二句");
      p.h.clock.tick(300);
      p.go(to);
      p.h.clock.tick(30000);
      assert.deepEqual(p.sent, [[from, "第一句"]]);
      assert.strictEqual(p.h.pen().value, "第二句");
      p.h.cleanup();
    });
  }

  it("在無痕對話聊過、開新對話但平台晚 2 秒才換畫面：這時寫的字等換好才送", () => {
    const p = livePlatform({ url: "/new?incognito" });
    p.onSend = (n) => { if (n === 1) p.h.win.setTimeout(() => p.reply("回覆一"), 500); };
    p.h.clock.tick(1000);
    p.h.type("第一句");
    p.h.clock.tick(10000);
    p.go("/new", 2000);
    p.h.clock.tick(900);
    p.h.type("第二句");
    p.h.clock.tick(30000);
    assert.deepEqual(p.sent, [["/new?incognito", "第一句"], ["/new", "第二句"]]);
    p.h.cleanup();
  });

  for (const [from, to] of [["/new?incognito", "/new"], ["/new", "/new?incognito"]]) {
    it(`在 ${from} 載入中寫的字，還沒送就切到 ${to}：不得送到那裡，文字回到輸入框`, () => {
      const p = livePlatform({ url: "/chat/a", convs: A });
      p.h.clock.tick(1000);
      p.go(from);
      p.h.clock.tick(200);
      p.h.type("第一句");
      p.h.clock.tick(100);
      p.go(to);
      p.h.clock.tick(5000);
      assert.deepEqual(p.sent, []);
      assert.strictEqual(p.h.pen().value, "第一句");
      p.h.cleanup();
    });
  }

  it("無痕對話聊過後先去別的對話、馬上改開新對話，畫面還沒換：不得送進舊的無痕對話", () => {
    const p = livePlatform({ url: "/new?incognito", convs: A });
    p.h.clock.tick(1000);
    p.h.type("無痕第一句");
    p.h.clock.tick(1000);
    p.reply("無痕回答");
    p.h.clock.tick(5000);
    p.h.click(p.h.page.addHistoryLink("/chat/a", "甲")); // 使用者自己點的，不是平台轉址
    p.go("/chat/a", 3000);
    p.h.clock.tick(2000);
    p.go("/new", 3000);
    p.h.clock.tick(1000);
    p.h.type("新的一句");
    p.h.clock.tick(12000);
    assert.deepEqual(p.sent, [["/new?incognito", "無痕第一句"], ["/new", "新的一句"]]);
    p.h.cleanup();
  });

  for (const [what, leave] of [
    ["切到別的對話", (p) => p.go("/chat/b")],
    ["闔上再翻開", (p) => { p.h.click(p.h.doc.getElementById("rd-close")); p.h.clock.tick(50); p.h.click(p.h.reopenBtn()); }],
    ["平台改了新對話頁的參數", (p) => p.h.nav("/new?model=x")],
  ]) {
    for (const url of what === "平台改了新對話頁的參數" ? ["/new"] : ["/chat/a", "/new"]) {
      it(`按 Enter 後輸入框先清空、訊息晚一點才出現，這時${what}（${url}）：不得把送出的字放回`, () => {
        const p = livePlatform({ url, convs: { ...A, "/chat/b": ["b 問", "b 答"] }, button: false, onEnter: "slow" });
        p.h.clock.tick(1000);
        p.h.type("第一句");
        p.untilSent(50);
        p.h.clock.tick(200);
        leave(p);
        p.h.clock.tick(5000);
        assert.deepEqual(p.sent, [[url, "第一句"]]);
        assert.strictEqual(p.h.pen().value, "");
        p.h.cleanup();
      });
    }
  }

  for (const [what, url, to] of [["剛載入 /new", "/new"], ["剛載入既有對話", "/chat/a"], ["從 /new 換到專案頁", "/new", "/project/p1"]]) {
    it(`${what}，Enter 沒收下、幾秒後平台清空同一個輸入框：文字回到輸入框`, () => {
      const p = livePlatform({ url, convs: A, button: false, onEnter: "ignore" });
      if (to) p.h.nav(to);
      p.h.clock.tick(to ? 1000 : 500);
      p.h.type("第一句");
      p.h.clock.tick(2000);
      p.editor().textContent = "";
      p.h.clock.tick(45000);
      assert.deepEqual(p.sent, []);
      assert.strictEqual(p.h.pen().value, "第一句");
      p.h.cleanup();
    });
  }

  for (const [what, go] of [
    ["翻開新的一頁", (h) => h.click(h.doc.getElementById("rd-new"))],
    ["點連結已經消失的歷史對話", (h) => {
      const link = h.page.addHistoryLink("/chat/b", "乙");
      h.click(h.doc.getElementById("rd-bookmark"));
      link.remove();
      h.click([...h.doc.querySelectorAll(".rd-hist-item")].find((x) => x.textContent === "乙"));
    }],
  ]) {
    it(`生成中又寫一句、輸入框還有草稿就${what}（整頁重新載入）：到了那裡文字都在輸入框`, () => {
      const p = livePlatform({ url: "/chat/a", convs: A });
      p.h.clock.tick(1000);
      p.h.type("第一句");
      p.h.clock.tick(1000);
      p.h.type("第二句");
      p.h.pen().value = "寫到一半";
      go(p.h);
      const next = leavePage(p.h);
      assert.deepEqual(p.sent, [["/chat/a", "第一句"]]);
      assert.strictEqual(next.pen().value, "第二句\n寫到一半");
      assert.strictEqual(next.win.sessionStorage.length, 0, "只還一次");
      assert.strictEqual(p.h.pen().value, "", "按瀏覽器上一頁回來時不得還留著同一句");
      next.cleanup();
      p.h.cleanup();
    });
  }

  it("按了翻開新的一頁、新頁還沒載入完又繼續寫：後來寫的也帶過去", () => {
    const p = livePlatform({ url: "/chat/a", convs: A });
    p.h.clock.tick(1000);
    p.h.pen().value = "寫到一半";
    p.h.click(p.h.doc.getElementById("rd-new"));
    p.h.pen().value += "，寫完";
    const next = leavePage(p.h);
    assert.strictEqual(next.pen().value, "寫到一半，寫完");
    next.cleanup();
    p.h.cleanup();
  });

  it("按了翻開新的一頁卻沒離開（或還沒離開），照常送出：之後的頁面不得又冒出同一句", () => {
    const p = livePlatform({ url: "/chat/a", convs: A });
    p.h.clock.tick(1000);
    p.h.pen().value = "第一句";
    p.h.click(p.h.doc.getElementById("rd-new"));
    p.h.type(p.h.pen().value);
    p.h.clock.tick(1000);
    const next = leavePage(p.h);
    assert.deepEqual(p.sent, [["/chat/a", "第一句"]]);
    assert.strictEqual(next.pen().value, "");
    next.cleanup();
    p.h.cleanup();
  });

  it("送出後不碰滑鼠接著寫：焦點在日記輸入框，不在被蓋住的平台輸入框", () => {
    const p = livePlatform({ url: "/chat/a", convs: A });
    p.h.clock.tick(1000);
    p.h.type("第一句");
    p.h.clock.tick(1);
    assert.strictEqual(p.h.doc.activeElement, p.h.pen());
    p.h.clock.tick(1000);
    p.editor().focus(); // 平台送出後自己把焦點拿回去
    p.h.clock.tick(1);
    assert.strictEqual(p.h.doc.activeElement, p.h.pen());
    p.h.click(p.h.doc.getElementById("rd-close"));
    p.editor().focus();
    p.h.clock.tick(100);
    assert.strictEqual(p.h.doc.activeElement, p.editor(), "日記闔上後使用者要能在平台上打字");
    p.h.cleanup();
  });

  it("寫進平台後馬上還焦點，不等計時器：這時按的鍵不得混進送出的句子", async () => {
    const p = livePlatform({ url: "/chat/a", convs: A });
    p.h.clock.tick(1000);
    p.h.type("第一句");
    await Promise.resolve();
    assert.strictEqual(p.h.doc.activeElement, p.h.pen());
    p.h.cleanup();
  });

  it("按了送出鍵平台卻沒收（例如用量上限）：等不到回覆時連同排隊的放回輸入框，重送仍帶人設", () => {
    const p = livePlatform({ url: "/new" });
    p.h.clock.tick(5000);
    p.blocked = true; // 送出鍵還是能按
    p.h.type("第一句");
    p.h.type("第二句");
    p.h.clock.tick(45000);
    assert.strictEqual(p.h.pen().value, "第一句\n第二句");
    p.blocked = false;
    p.h.type("第一句");
    assert.notEqual(p.editor().textContent, "第一句", "人設也沒送出去，要再帶一次");
    p.h.clock.tick(1000);
    assert.deepEqual(p.sent, [["/new", "第一句"]]);
    p.h.cleanup();
  });

  for (const [how, leave] of [
    ["切走", (p, delay) => p.go("/chat/b", delay)],
    ["闔上再切走", (p, delay) => {
      p.h.click(p.h.doc.getElementById("rd-close"));
      p.h.clock.tick(500);
      p.go("/chat/b", delay);
      p.h.clock.tick(3000);
      p.h.click(p.h.reopenBtn());
    }],
    ["去設定頁再回來", (p, delay) => {
      p.go("/settings", delay);
      p.h.clock.tick(3000);
      p.go("/chat/a", delay);
    }],
  ]) {
    it(`按了送出鍵平台卻沒收，過幾秒${how}：不論平台多快換畫面，文字都回到輸入框`, () => {
      for (const reuse of [false, true]) {
        for (const delay of [0, 150, 1500]) {
          for (let at = 6000; at < 6700; at += 230) {
            const p = livePlatform({ url: "/chat/a", convs: { ...A, "/chat/b": ["b 問", "b 答"] }, reuse });
            p.h.clock.tick(1000);
            p.blocked = true;
            p.h.type("第一句");
            p.h.clock.tick(at);
            leave(p, delay);
            p.h.clock.tick(5000);
            assert.strictEqual(p.h.pen().value, "第一句", `沿用 ${reuse}、${delay}ms 換畫面、${at}ms 離開`);
            p.h.cleanup();
          }
        }
      }
    });
  }

  it("平台沒收、擴充又剛失效就切走：目的地清空輸入框、出現別的訊息，不得當成已送出", () => {
    for (const reuse of [false, true]) {
      const p = livePlatform({ url: "/new", convs: { "/chat/a": ["a 問", "a 答"] }, blocked: true, onEnter: "ignore", reuse });
      p.h.clock.tick(5000);
      p.h.type("第一句");
      p.h.clock.tick(4000);
      p.h.win.chrome.runtime.id = undefined;
      p.go("/chat/a", 0);
      p.h.clock.tick(90000);
      assert.strictEqual(p.h.pen().value, "第一句", `沿用 ${reuse}`);
      p.h.cleanup();
    }
  });

  it("平台沒收、整頁離開後按上一頁還原：那一句只還一次", () => {
    for (const elsewhere of [false, true]) { // 在另一頁已經把還回來的字送出去了
      const p = livePlatform({ url: "/chat/a", convs: A });
      p.h.clock.tick(1000);
      p.blocked = true;
      p.h.type("第一句");
      p.h.clock.tick(5000);
      p.h.win.dispatchEvent(new p.h.win.Event("pagehide"));
      assert.strictEqual(p.h.win.sessionStorage.getItem("rd_pen"), "第一句");
      if (elsewhere) p.h.win.sessionStorage.removeItem("rd_pen");
      p.h.win.dispatchEvent(Object.assign(new p.h.win.Event("pageshow"), { persisted: true }));
      p.h.clock.tick(45000);
      assert.strictEqual(p.h.pen().value, elsewhere ? "" : "第一句");
      p.h.cleanup();
    }
  });

  it("按了送出鍵平台卻沒收，切到剛好有同一句話的對話：文字回到輸入框", () => {
    for (let at = 5000; at < 5700; at += 100) {
      const p = livePlatform({ url: "/chat/a", convs: { ...A, "/chat/b": ["謝謝", "b 答"] } });
      p.h.clock.tick(1000);
      p.blocked = true;
      p.h.type("謝謝");
      p.h.clock.tick(at);
      p.go("/chat/b", 0);
      p.h.clock.tick(5000);
      assert.strictEqual(p.h.pen().value, "謝謝", `${at}ms`);
      p.h.cleanup();
    }
  });

  it("平台先顯示訊息、過幾秒才失敗並把字放回自己的輸入框：等不到回覆時還給使用者", () => {
    for (const fail of [2000, 5000, 20000]) {
      const p = livePlatform({ url: "/chat/a", convs: A });
      p.h.clock.tick(1000);
      p.h.type("第一句");
      p.h.clock.tick(fail);
      p.h.doc.querySelectorAll('[data-testid="user-message"]')[1].remove();
      p.editor().textContent = "第一句";
      p.h.clock.tick(45000);
      assert.strictEqual(p.h.pen().value, "第一句", `${fail}ms`);
      p.h.cleanup();
    }
  });

  it("只能靠 Enter 送出的平台先清空輸入框、過一會兒才失敗並把字放回：等不到回覆時還給使用者", () => {
    for (const fail of [500, 5000]) {
      const p = livePlatform({ url: "/chat/a", convs: A, button: false });
      p.h.clock.tick(1000);
      p.h.type("第一句");
      p.h.clock.tick(1500);
      assert.strictEqual(p.sent.length, 1);
      p.h.clock.tick(fail);
      p.h.doc.querySelectorAll('[data-testid="user-message"]')[1].remove();
      p.editor().textContent = "第一句";
      p.h.clock.tick(45000);
      assert.strictEqual(p.h.pen().value, "第一句", `${fail}ms`);
      p.h.cleanup();
    }
  });

  it("只能靠 Enter 送出的平台先清空、後來失敗，再切到剛好有同一句話的對話：文字回到輸入框", () => {
    const p = livePlatform({ url: "/chat/a", convs: { ...A, "/chat/b": ["謝謝", "b 答"] }, button: false });
    p.h.clock.tick(1000);
    p.h.type("謝謝");
    p.h.clock.tick(2000);
    p.h.doc.querySelectorAll('[data-testid="user-message"]')[1].remove();
    p.editor().textContent = "謝謝";
    p.h.clock.tick(3000);
    p.go("/chat/b", 0);
    p.h.clock.tick(5000);
    assert.strictEqual(p.h.pen().value, "謝謝");
    p.h.cleanup();
  });

  it("平台沒收下、之後重新掛載輸入框但字還在：等不到回覆時還給使用者", () => {
    for (const at of [1000, 5000]) {
      const p = livePlatform({ url: "/chat/a", convs: A });
      p.h.clock.tick(1000);
      p.blocked = true;
      p.h.type("第一句");
      p.h.clock.tick(at);
      p.editor().replaceWith(p.editor().cloneNode(true));
      p.h.clock.tick(45000);
      assert.strictEqual(p.h.pen().value, "第一句", `${at}ms`);
      p.h.cleanup();
    }
  });

  it("平台沒收下、闔上日記期間才收下：翻回來不得又冒出同一句", () => {
    const p = livePlatform({ url: "/chat/a", convs: A });
    p.h.clock.tick(1000);
    p.blocked = true;
    p.h.type("第一句");
    p.h.clock.tick(5000);
    p.h.click(p.h.doc.getElementById("rd-close"));
    p.h.clock.tick(500);
    p.editor().textContent = "";
    p.h.clock.tick(2000);
    p.h.click(p.h.reopenBtn());
    p.h.clock.tick(5000);
    assert.strictEqual(p.h.pen().value, "");
    p.h.cleanup();
  });

  it("平台放回的舊草稿剛好包含這一句：不得送出那份草稿，文字回到輸入框", () => {
    for (const at of [10, 45]) {
      const p = livePlatform({ url: "/chat/a", convs: A });
      p.h.clock.tick(1000);
      p.h.type("好");
      p.h.clock.tick(at);
      p.editor().textContent = "你好嗎，這是舊草稿";
      p.h.clock.tick(45000);
      assert.deepEqual(p.sent, [], `${at}ms`);
      assert.strictEqual(p.h.pen().value, "好", `${at}ms`);
      p.h.cleanup();
    }
  });

  it("平台幾秒後才收下新對話的第一則、先換網址才出現訊息：排隊的照送，不得把第一則放回", () => {
    const p = livePlatform({ url: "/new" });
    p.h.clock.tick(5000);
    p.blocked = true;
    p.h.type("第一句");
    p.h.type("第二句");
    p.h.clock.tick(4000);
    p.h.nav("/chat/x");
    p.h.clock.tick(300);
    p.blocked = false;
    p.h.doc.querySelector('[data-testid="send-button"]').click();
    p.reply("一 答");
    p.h.clock.tick(10000);
    assert.deepEqual(p.sent.map((x) => x[1]), ["第一句", "第二句"]);
    assert.strictEqual(p.h.pen().value, "");
    p.h.cleanup();
  });

  it("平台幾秒後才收下、也沒有回覆：不得把送出的字放回", () => {
    const p = livePlatform({ url: "/chat/a", convs: A });
    p.h.clock.tick(1000);
    p.blocked = true;
    p.h.type("第一句");
    p.h.clock.tick(4000);
    p.editor().textContent = "";
    p.h.clock.tick(45000);
    assert.strictEqual(p.h.pen().value, "");
    p.h.cleanup();
  });

  it("送出鍵標成 aria-disabled：等到能按才按", () => {
    const p = livePlatform({ url: "/chat/a", convs: A, onEnter: "ignore" });
    p.h.clock.tick(1000);
    const btn = p.h.doc.querySelector('[data-testid="send-button"]');
    let clicks = 0;
    btn.addEventListener("click", () => { clicks++; });
    btn.setAttribute("aria-disabled", "true");
    p.h.type("第一句");
    p.h.clock.tick(200);
    assert.equal(clicks, 0);
    btn.setAttribute("aria-disabled", "false");
    p.h.clock.tick(200);
    assert.deepEqual(p.sent, [["/chat/a", "第一句"]]);
    p.h.cleanup();
  });

  it("平台自己整頁載入、或使用者重新整理：排隊的和寫到一半的都還在", () => {
    const p = livePlatform({ url: "/chat/a", convs: A });
    p.h.clock.tick(1000);
    p.h.type("第一句");
    p.h.clock.tick(1000);
    p.h.type("第二句");
    p.h.pen().value = "寫到一半";
    const next = leavePage(p.h);
    next.win.dispatchEvent(Object.assign(new next.win.Event("pageshow"), { persisted: false })); // 一般載入也會有
    assert.strictEqual(next.pen().value, "第二句\n寫到一半");
    next.cleanup();
    p.h.cleanup();
  });

  it("離開後按上一頁，瀏覽器直接還原舊頁：寫到一半的字還在", () => {
    const p = livePlatform({ url: "/chat/a", convs: A });
    p.h.clock.tick(1000);
    p.h.pen().value = "寫到一半";
    p.h.win.dispatchEvent(new p.h.win.Event("pagehide"));
    p.h.win.dispatchEvent(Object.assign(new p.h.win.Event("pageshow"), { persisted: true }));
    assert.strictEqual(p.h.pen().value, "寫到一半");
    assert.strictEqual(p.h.win.sessionStorage.length, 0);
    p.h.cleanup();
  });

  it("選字中輸入框被改寫、瀏覽器沒通知選字結束：之後排隊的句子仍送得出去", () => {
    const p = livePlatform({ url: "/chat/a", convs: A });
    p.h.clock.tick(1000);
    p.h.pen().dispatchEvent(new p.h.win.Event("compositionstart", { bubbles: true }));
    p.h.type("第一句");
    p.h.type("第二句");
    p.reply("一 答");
    p.h.clock.tick(20000);
    assert.deepEqual(p.sent, [["/chat/a", "第一句"], ["/chat/a", "第二句"]]);
    p.h.cleanup();
  });

  it("平台只在輸入框有焦點時才收 Enter：送得出去，焦點馬上還給日記", () => {
    const p = livePlatform({ url: "/chat/a", convs: A, button: false, onEnter: "focused" });
    p.h.clock.tick(1000);
    p.h.type("第一句");
    p.h.clock.tick(700);
    assert.deepEqual(p.sent, [["/chat/a", "第一句"]]);
    assert.strictEqual(p.h.doc.activeElement, p.h.pen());
    p.h.cleanup();
  });

  it("改用 Enter 送出時使用者正在選字：等選完才送，不打斷組字", () => {
    const p = livePlatform({ url: "/chat/a", convs: A, button: false });
    p.h.clock.tick(1000);
    p.h.type("第一句");
    const ime = (type) => p.h.pen().dispatchEvent(new p.h.win.Event(type, { bubbles: true }));
    ime("compositionstart");
    p.h.clock.tick(5000);
    assert.deepEqual(p.sent, []);
    ime("compositionend");
    p.h.clock.tick(1000);
    assert.deepEqual(p.sent, [["/chat/a", "第一句"]]);
    p.h.cleanup();
  });

  it("日記出現前平台就把焦點放在自己的輸入框：開場白還在寫就能落筆", () => {
    const h = createHarness({
      url: "https://claude.ai/new",
      beforeLoad: (win, page) => {
        const ed = page.addEditor();
        ed.tabIndex = 0;
        ed.focus();
        win.sessionStorage.setItem("rd_skipcover", "1");
      },
    });
    assert.strictEqual(h.doc.activeElement, h.pen());
    h.cleanup();
  });

  it("輪到排隊的那句時使用者正在選字：等選完才送，不打斷組字", () => {
    const p = livePlatform({ url: "/chat/a", convs: A });
    p.h.clock.tick(1000);
    p.h.type("第一句");
    p.h.type("第二句");
    const ime = (type) => p.h.pen().dispatchEvent(new p.h.win.Event(type, { bubbles: true }));
    ime("compositionstart");
    p.reply("一 答");
    p.h.clock.tick(20000);
    assert.deepEqual(p.sent, [["/chat/a", "第一句"]]);
    ime("compositionend");
    p.h.clock.tick(1000);
    assert.deepEqual(p.sent, [["/chat/a", "第一句"], ["/chat/a", "第二句"]]);
    p.h.cleanup();
  });

  it("等選字的空檔切到別的對話：排隊的那句回到輸入框，不送過去", () => {
    const p = livePlatform({ url: "/chat/a", convs: { ...A, "/chat/b": ["b 問", "b 答"] } });
    p.h.clock.tick(1000);
    p.h.type("第一句");
    p.h.type("第二句");
    const ime = (type) => p.h.pen().dispatchEvent(new p.h.win.Event(type, { bubbles: true }));
    ime("compositionstart");
    p.reply("一 答");
    p.h.clock.tick(20000);
    p.go("/chat/b", 0);
    ime("compositionend");
    p.h.clock.tick(20000);
    assert.deepEqual(p.sent, [["/chat/a", "第一句"]]);
    assert.strictEqual(p.h.pen().value, "第二句");
    p.h.cleanup();
  });

  it("從有訊息的對話來到新對話頁，按 Enter 後輸入框先清空就切走：不得把送出的字放回", () => {
    const p = livePlatform({ url: "/chat/a", convs: A, button: false, onEnter: "slow" });
    p.h.clock.tick(1000);
    p.go("/new", 300);
    p.h.clock.tick(3000);
    p.h.type("第一句");
    p.untilSent(50);
    p.h.clock.tick(200);
    p.h.click(p.h.page.addHistoryLink("/chat/a", "甲"));
    p.go("/chat/a");
    p.h.clock.tick(5000);
    assert.deepEqual(p.sent, [["/new", "第一句"]]);
    assert.strictEqual(p.h.pen().value, "");
    p.h.cleanup();
  });

  it("按 Enter 後平台換掉輸入框、訊息晚一點才出現，之後才切走：不得把送出的字放回", () => {
    const p = livePlatform({ url: "/chat/a", convs: { ...A, "/chat/b": ["b 問", "b 答"] }, button: false, onEnter: "slow" });
    p.h.clock.tick(1000);
    p.onSend = () => p.editor().replaceWith(p.h.page.addEditor());
    p.h.type("第一句");
    p.h.clock.tick(3000);
    assert.strictEqual(p.sent.length, 1);
    p.h.nav("/chat/b");
    p.swap("/chat/b");
    p.h.clock.tick(5000);
    assert.strictEqual(p.h.pen().value, "");
    p.h.cleanup();
  });

  for (const [from, to] of [["/new?model=x", "/new"], ["/new", "/new?model=x"]]) {
    it(`送出後平台把 ${from} 改成 ${to}，再轉到對話頁：下一句不必空等`, () => {
      const p = livePlatform({ url: from });
      p.h.clock.tick(1000);
      p.h.type("第一句");
      p.h.clock.tick(300);
      p.h.nav(to);
      p.h.clock.tick(1000);
      p.h.nav("/chat/n1");
      p.reply("第一則回答");
      p.h.clock.tick(4000);
      p.h.type("第二句");
      p.h.clock.tick(1000);
      assert.deepEqual(p.sent.map((s) => s[1]), ["第一句", "第二句"]);
      p.h.cleanup();
    });
  }

  // 畫面上都是這一頁自己的訊息，只是上一則還沒生成完：不會送錯對話，等到逾時也照送
  it("新對話頁第一則生成超過 15 秒、中途闔上再翻回寫下一句：照樣送出，不得退回輸入框", () => {
    const p = livePlatform({ url: "/new?incognito" });
    p.h.clock.tick(1000);
    p.h.type("第一句");
    p.h.clock.tick(1000);
    const stop = p.h.page.addStopBtn();
    stop.setAttribute("data-testid", "stop-button");
    p.h.click(p.h.doc.getElementById("rd-close"));
    p.h.clock.tick(500);
    p.h.click(p.h.reopenBtn());
    p.h.clock.tick(1000);
    p.h.type("第二句");
    p.h.clock.tick(5000);
    assert.deepEqual(p.sent.map((s) => s[1]), ["第一句"], "還沒逾時就先等");
    p.h.clock.tick(13000);
    assert.deepEqual(p.sent.map((s) => s[1]), ["第一句", "第二句"]);
    assert.strictEqual(p.h.pen().value, "");
    p.h.cleanup();
  });

  it("無痕對話聊過後平台多加了參數、馬上寫下一句：分不出換頁了沒，逾時放回輸入框，再按一次就送", () => {
    const p = livePlatform({ url: "/new?incognito" });
    p.h.clock.tick(1000);
    p.h.type("第一句");
    p.h.clock.tick(1000);
    p.reply("第一則回答");
    p.h.clock.tick(5000);
    p.h.nav("/new?incognito&model=x");
    p.h.clock.tick(1000);
    p.h.type("第二句");
    p.h.clock.tick(17000);
    assert.deepEqual(p.sent.map((s) => s[1]), ["第一句"]);
    assert.strictEqual(p.h.pen().value, "第二句");
    p.h.type("第二句");
    p.h.clock.tick(1000);
    assert.deepEqual(p.sent.map((s) => s[1]), ["第一句", "第二句"]);
    p.h.cleanup();
  });

  it("等到逾時那一刻正在選字：不得改寫輸入框，選完才把排隊的字放回", () => {
    const p = livePlatform({ url: "/chat/a", convs: { ...A, "/chat/b": ["b 問", "b 答"] } });
    p.h.clock.tick(1000);
    p.go("/chat/b", 21000);
    p.h.clock.tick(1000);
    p.h.type("第一句");
    const composition = (type) => p.h.pen().dispatchEvent(new p.h.win.CompositionEvent(type, { bubbles: true }));
    composition("compositionstart");
    p.h.pen().value = "ㄋㄧˇ";
    p.h.clock.tick(17000);
    assert.strictEqual(p.h.pen().value, "ㄋㄧˇ");
    p.h.pen().value = "你";
    composition("compositionend");
    p.h.clock.tick(1000);
    assert.strictEqual(p.h.pen().value, "第一句\n你");
    assert.deepEqual(p.sent, []);
    p.h.cleanup();
  });

  for (const gap of [0, 100, 300, 600]) {
    it(`新對話第一則按 Enter 送出後闔上，平台整理過格式才收下、${gap}ms 後轉址並換輸入框：已送出的字不得再出現`, () => {
      const convs = {};
      const p = livePlatform({ url: "/new", button: false, onEnter: "ignore", convs });
      p.h.clock.tick(1000);
      p.h.type("- 牛奶");
      p.h.clock.tick(2000);
      p.h.click(p.h.doc.getElementById("rd-close"));
      p.h.clock.tick(3000);
      const shown = p.editor().textContent.replace(/- 牛奶$/, "牛奶"); // 前面帶著人設
      p.editor().textContent = "";
      p.h.page.addUserMsg(shown);
      convs["/chat/x"] = [shown];
      p.h.clock.tick(gap);
      p.go("/chat/x", 0);
      p.h.clock.tick(2000);
      p.h.click(p.h.reopenBtn());
      p.h.clock.tick(3000);
      assert.strictEqual(p.h.pen().value, "");
      p.h.cleanup();
    });
  }

  for (const wait of [0, 2000]) {
    it(`新對話第一則按 Enter 沒被收下${wait ? "、闔上日記" : ""}，不經連結就換到別的對話：那裡的訊息不是這一句，文字放回輸入框`, () => {
      const p = livePlatform({ url: "/new", button: false, onEnter: "ignore", convs: { "/chat/b": ["b 問", "b 答"] } });
      p.h.clock.tick(1000);
      p.h.type("第一句");
      p.h.clock.tick(2000);
      if (wait) p.h.click(p.h.doc.getElementById("rd-close"));
      p.h.clock.tick(wait);
      p.go("/chat/b", 0);
      p.h.clock.tick(3000);
      if (wait) p.h.click(p.h.reopenBtn());
      p.h.clock.tick(3000);
      assert.strictEqual(p.h.pen().value, "第一句");
      p.h.cleanup();
    });
  }

  for (const [text, tidied] of [["- 牛奶", "牛奶"], ["正則的 `*` 是什麼", "正則的 * 是什麼"]]) it(`既有對話按 Enter 送出「${text}」後闔上，平台整理過格式才收下、隨即換掉輸入框：已送出的字不得再出現`, () => {
    const p = livePlatform({ url: "/chat/a", convs: A, button: false, onEnter: "ignore" });
    p.h.clock.tick(1000);
    p.h.type(text);
    p.h.clock.tick(2000);
    p.h.click(p.h.doc.getElementById("rd-close"));
    p.h.clock.tick(3000);
    p.editor().remove();
    p.h.page.addEditor();
    p.h.page.addUserMsg(tidied);
    p.h.clock.tick(2000);
    p.h.click(p.h.reopenBtn());
    p.h.clock.tick(3000);
    assert.strictEqual(p.h.pen().value, "");
    p.h.cleanup();
  });

  it("新對話第一則（帶人設）按 Enter 沒被收下，不經連結就換到別的對話、那裡剛好有一樣的一句：文字放回輸入框", () => {
    const p = livePlatform({ url: "/new", button: false, onEnter: "ignore", convs: { "/chat/b": ["繼續", "b 答"] } });
    p.h.clock.tick(1000);
    p.h.type("繼續");
    p.h.clock.tick(2000);
    p.go("/chat/b", 0);
    p.h.clock.tick(6000);
    assert.strictEqual(p.h.pen().value, "繼續");
    p.h.cleanup();
  });

  for (const [text, there] of [["[報告](https://example.org)", "報告"], ["- 牛奶", "牛奶"]]) {
    for (const closed of [false, true]) {
      it(`既有對話按 Enter 沒被收下（寫「${text}」${closed ? "、闔上日記" : ""}），切到剛好有「${there}」的對話：文字放回輸入框`, () => {
        for (let at = 0; at < 700; at += 100) {
          const p = livePlatform({ url: "/chat/a", button: false, onEnter: "ignore", convs: { ...A, "/chat/b": [there, "b 答"] } });
          p.h.clock.tick(1000);
          p.h.type(text);
          p.h.clock.tick(2000);
          if (closed) p.h.click(p.h.doc.getElementById("rd-close"));
          p.h.clock.tick(at);
          p.go("/chat/b", 0);
          p.h.clock.tick(3000);
          if (closed) p.h.click(p.h.reopenBtn());
          p.h.clock.tick(3000);
          assert.deepEqual(p.sent, []);
          assert.strictEqual(p.h.pen().value, text, `${at}ms`);
          p.h.cleanup();
        }
      });
    }
  }

  // 換頁還沒被網址監看看到，或擴充已失效、根本不再看
  const missedMoves = {
    "闔上日記、擴充失效後換過去再翻開": (p) => {
      p.h.click(p.h.doc.getElementById("rd-close"));
      p.h.clock.tick(1000);
      p.h.win.chrome.runtime.id = undefined;
      p.go("/chat/b", 0);
      p.h.clock.tick(3000);
      p.h.click(p.h.reopenBtn());
      p.h.clock.tick(20000);
      return p.h.pen().value;
    },
    "日記開著、擴充失效後換過去": (p) => {
      p.h.win.chrome.runtime.id = undefined;
      p.go("/chat/b", 0);
      p.h.clock.tick(60000);
      return p.h.pen().value;
    },
    "闔上日記、換過去馬上重新整理": (p, at) => {
      p.h.click(p.h.doc.getElementById("rd-close"));
      p.h.clock.tick(at);
      p.go("/chat/b", 0);
      p.h.clock.tick(50);
      p.h.win.dispatchEvent(new p.h.win.Event("pagehide"));
      return p.h.win.sessionStorage.getItem("rd_pen");
    },
  };
  for (const [how, move] of Object.entries(missedMoves)) {
    it(`既有對話按 Enter 沒被收下，${how}，那裡剛好有只差格式的一句：文字放回`, () => {
      for (let at = 0; at < 700; at += 100) {
        const p = livePlatform({ url: "/chat/a", button: false, onEnter: "ignore", convs: { ...A, "/chat/b": ["牛奶", "b 答"] } });
        p.h.clock.tick(1000);
        p.h.type("- 牛奶");
        p.h.clock.tick(2000);
        assert.strictEqual(move(p, at), "- 牛奶", `${at}ms`);
        p.h.cleanup();
      }
    });
  }

  it("新對話第一則（沒有人設）按 Enter 沒被收下，點連結到剛好有只差格式的一句的對話：文字放回輸入框", () => {
    const p = livePlatform({ url: "/new", button: false, onEnter: "ignore", convs: { "/chat/b": ["牛奶", "b 答"] } });
    p.h.clock.tick(1000);
    p.h.chrome.fire({ rd_persona: { newValue: false } });
    const link = p.h.page.addHistoryLink("/chat/b", "乙");
    link.addEventListener("click", (e) => e.preventDefault());
    p.h.type("- 牛奶");
    p.h.clock.tick(2000);
    p.h.click(link);
    p.go("/chat/b", 0);
    p.h.clock.tick(6000);
    assert.strictEqual(p.h.pen().value, "- 牛奶");
    p.h.cleanup();
  });

  for (const [how, move] of Object.entries(missedMoves).concat([["不經連結換過去", (p) => { p.go("/chat/b", 0); p.h.clock.tick(60000); return p.h.pen().value; }]])) {
    it(`ChatGPT 專案裡的對話按 Enter 沒被收下，${how}，那裡剛好有只差格式的一句：文字放回`, () => {
      const inProject = "/g/g-p-1/c/" + "a".repeat(24);
      const other = "/c/" + "b".repeat(24);
      const p = livePlatform({ url: inProject, chatgpt: true, button: false, onEnter: "ignore", convs: { [inProject]: ["a 問", "a 答"], [other]: ["牛奶", "b 答"] } });
      p.h.clock.tick(1000);
      p.h.chrome.fire({ rd_persona: { newValue: false } });
      p.h.type("- 牛奶");
      p.h.clock.tick(2000);
      const { go } = p;
      p.go = (_path, delay) => go(other, delay);
      assert.strictEqual(move(p, 0), "- 牛奶");
      p.h.cleanup();
    });
  }

  for (const to of ["/c/", "/g/g-1/c/"]) for (const persona of [true, false]) for (const closed of [true, false]) it(`ChatGPT 的 GPT 頁第一則（${persona ? "" : "沒有"}人設）按 Enter 送出${closed ? "後闔上" : ""}，平台轉址到 ${to}…、換掉輸入框並顯示整理過格式的那句：已送出的字不得再出現`, () => {
    const p = livePlatform({ url: "/g/g-1", chatgpt: true, button: false, onEnter: "ignore" });
    p.h.clock.tick(1000);
    if (!persona) p.h.chrome.fire({ rd_persona: { newValue: false } });
    p.h.type("- 牛奶");
    p.h.clock.tick(2000);
    const wrote = p.editor().textContent;
    if (closed) p.h.click(p.h.doc.getElementById("rd-close"));
    p.h.clock.tick(closed ? 1000 : 50);
    p.h.nav(to + "b".repeat(24));
    p.editor().remove();
    p.h.page.addEditor().id = "prompt-textarea";
    p.h.page.addUserMsg(wrote.replace("- 牛奶", "牛奶")).setAttribute("data-message-author-role", "user");
    p.h.clock.tick(3000);
    if (closed) p.h.click(p.h.reopenBtn());
    p.h.clock.tick(3000);
    assert.strictEqual(p.h.pen().value, "");
    p.h.cleanup();
  });

  it("新對話聊過第一則、還沒轉址時按 Enter 送出第二則後闔上，轉址後平台才顯示整理過格式的那句：已送出的字不得再出現", () => {
    const p = livePlatform({ url: "/new", button: false, onEnter: "ignore", convs: { "/new": ["a 問", "a 答"] } });
    p.h.clock.tick(1000);
    p.h.chrome.fire({ rd_persona: { newValue: false } });
    p.h.type("- 牛奶");
    p.h.clock.tick(2000);
    p.h.click(p.h.doc.getElementById("rd-close"));
    p.h.clock.tick(1000);
    p.h.nav("/chat/b");
    p.editor().remove();
    p.h.page.addEditor();
    p.h.page.addUserMsg("牛奶");
    p.h.clock.tick(3000);
    p.h.click(p.h.reopenBtn());
    p.h.clock.tick(3000);
    assert.strictEqual(p.h.pen().value, "");
    p.h.cleanup();
  });

  it("在 ChatGPT 暫時路徑按 Enter 送出後闔上，轉址後平台才顯示整理過格式的那句：已送出的字不得再出現", () => {
    const p = livePlatform({ url: "/c/local-chatgpt%3A11111111-2222-3333-4444-555555555555", chatgpt: true, button: false, onEnter: "ignore" });
    p.h.clock.tick(1000);
    p.h.type("- 牛奶");
    p.h.clock.tick(2000);
    p.h.click(p.h.doc.getElementById("rd-close"));
    p.h.clock.tick(1000);
    p.h.nav("/c/" + "b".repeat(24));
    p.editor().remove();
    p.h.page.addEditor().id = "prompt-textarea";
    p.h.page.addUserMsg("牛奶").setAttribute("data-message-author-role", "user");
    p.h.clock.tick(3000);
    p.h.click(p.h.reopenBtn());
    p.h.clock.tick(3000);
    assert.strictEqual(p.h.pen().value, "");
    p.h.cleanup();
  });

  it("Enter 之後 0.45 秒平台才清空輸入框：還在半秒內，算收下，不得放回", () => {
    const p = livePlatform({ url: "/chat/a", convs: A, button: false, onEnter: "ignore" });
    p.h.clock.tick(1000);
    p.editor().addEventListener("keydown", () => p.h.win.setTimeout(() => { p.editor().textContent = ""; }, 450), { once: true });
    p.h.type("第一句");
    p.h.clock.tick(45000);
    assert.strictEqual(p.h.pen().value, "");
    p.h.cleanup();
  });

  it("Enter 沒被收下，平台過了半秒多才清空輸入框、沒有新訊息：不論網址監看剛好輪到什麼時候，文字都放回輸入框", () => {
    for (let at = 0; at < 700; at += 50) {
      const p = livePlatform({ url: "/chat/a", convs: A, button: false, onEnter: "ignore" });
      p.h.clock.tick(1000 + at);
      p.editor().addEventListener("keydown", () => p.h.win.setTimeout(() => { p.editor().textContent = ""; }, 510), { once: true });
      p.h.type("第一句");
      p.h.clock.tick(45000);
      assert.strictEqual(p.h.pen().value, "第一句", `${at}ms`);
      p.h.cleanup();
    }
  });

  for (const [how, options] of [["按了送出鍵平台卻沒收", {}], ["Enter 沒被收下", { button: false }]]) {
    it(`${how}、闔上日記後在平台上自己送出，馬上重新整理：已送出的字不得再出現`, () => {
      const p = livePlatform({ url: "/chat/a", convs: A, ...options });
      p.h.clock.tick(1000);
      p.blocked = true;
      p.h.type("第一句");
      p.h.clock.tick(5000);
      p.h.click(p.h.doc.getElementById("rd-close"));
      p.h.clock.tick(100);
      p.blocked = false;
      if (options.button === false) p.editor().dispatchEvent(new p.h.win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      else p.h.click(p.h.doc.querySelector('[data-testid="send-button"]'));
      p.h.clock.tick(300);
      p.h.win.dispatchEvent(new p.h.win.Event("pagehide"));
      assert.deepEqual(p.sent, [["/chat/a", "第一句"]]);
      assert.strictEqual(p.h.win.sessionStorage.getItem("rd_pen"), null);
      p.h.cleanup();
    });
  }

  // 送出鍵還不能按時會重試，每次都要比對。量 CPU 時間（比較不受機器忙不忙影響），扣掉一樣長、沒有記號的字，剩下的就是記號造成的
  for (const [mark, count] of [[" _a", 8000], ["`", 16000]]) it(`貼上很長的一行、有很多不成對的「${mark.trim()}」，平台又整理過格式：比對不得卡住分頁`, () => {
    const cost = (word) => {
      const p = livePlatform({ url: "/chat/a", convs: A, blocked: true });
      const text = word.repeat(count).trim();
      p.h.doc.execCommand = () => {
        p.editor().textContent = "- " + text;
        p.h.win.setTimeout(() => { p.editor().textContent = text; }, 20);
        return true;
      };
      p.h.clock.tick(1000);
      const before = process.cpuUsage();
      p.h.type("- " + text);
      p.h.clock.tick(700);
      const { user, system } = process.cpuUsage(before);
      p.h.cleanup();
      return (user + system) / 1000;
    };
    const plain = cost(mark.replace(/[_`]/, "a")); // 先跑：暖機的時間不算在有記號的那次
    const extra = Math.round(cost(mark) - plain);
    assert.ok(extra < 1500, `多用了 ${extra}ms`);
  });

  it("無痕對話聊過後平台多加了參數：最多等一次，之後闔上再翻開馬上能送", () => {
    const p = livePlatform({ url: "/new?incognito" });
    p.h.clock.tick(1000);
    p.h.type("第一句");
    p.h.clock.tick(1000);
    p.reply("第一則回答");
    p.h.clock.tick(5000);
    p.h.nav("/new?incognito&model=x");
    p.h.clock.tick(17000);
    p.h.click(p.h.doc.getElementById("rd-close"));
    p.h.clock.tick(500);
    p.h.click(p.h.reopenBtn());
    p.h.clock.tick(1000);
    p.h.type("第二句");
    p.h.clock.tick(1000);
    assert.deepEqual(p.sent.map((s) => s[1]), ["第一句", "第二句"]);
    p.h.cleanup();
  });

  it("Enter 沒收下，平台把 / 改成 /new 並清空同一個輸入框：文字回到輸入框", () => {
    const p = livePlatform({ url: "/", button: false, onEnter: "ignore", reuse: true });
    p.h.clock.tick(1000);
    p.h.type("第一句");
    p.h.clock.tick(2000);
    p.go("/new");
    p.h.clock.tick(5000);
    assert.deepEqual(p.sent, []);
    assert.strictEqual(p.h.pen().value, "第一句");
    p.h.cleanup();
  });

  it("Enter 沒收下，網址先變、幾秒後平台才清空同一個輸入框：文字回到輸入框", () => {
    const p = livePlatform({ url: "/", button: false, onEnter: "ignore", reuse: true });
    p.h.clock.tick(1000);
    p.go("/new", 3000);
    p.h.clock.tick(1000);
    p.h.type("第一句");
    p.h.clock.tick(45000);
    assert.deepEqual(p.sent, []);
    assert.strictEqual(p.h.pen().value, "第一句");
    p.h.cleanup();
  });

  for (const [what, wait] of [["馬上闔上", 0], ["送出鍵一直不能按、闔上", 300]]) {
    it(`寫完${what}，擴充失效後再翻開：文字回到輸入框`, () => {
      const p = livePlatform({ url: "/chat/a", convs: A, blocked: wait > 0 });
      p.h.clock.tick(1000);
      p.h.type("第一句");
      p.h.clock.tick(wait);
      p.h.click(p.h.doc.getElementById("rd-close"));
      p.h.win.chrome.runtime.id = undefined;
      p.h.clock.tick(300);
      p.h.click(p.h.reopenBtn());
      p.h.clock.tick(3000);
      assert.deepEqual(p.sent, []);
      assert.strictEqual(p.h.pen().value, "第一句");
      p.h.cleanup();
    });
  }

  it("還沒送出就闔上再翻開，跟著平台生成時擴充失效：文字回到輸入框", () => {
    const p = livePlatform({ url: "/chat/a", convs: A, blocked: true });
    p.h.clock.tick(1000);
    p.h.type("第一句");
    p.h.clock.tick(700);
    p.h.page.addStopBtn();
    p.h.click(p.h.doc.getElementById("rd-close"));
    p.h.clock.tick(300);
    p.h.click(p.h.reopenBtn());
    p.h.clock.tick(700);
    p.h.win.chrome.runtime.id = undefined;
    p.h.clock.tick(3000);
    assert.strictEqual(p.h.pen().value, "第一句");
    p.h.cleanup();
  });

  it("剛寫完、平台換掉輸入框但字有跟過去：照常送出", () => {
    const p = livePlatform({ url: "/chat/a", convs: A, drafts: { "/chat/a": "第一句" } });
    p.h.clock.tick(1000);
    p.h.type("第一句");
    p.swap("/chat/a");
    p.h.clock.tick(1000);
    assert.deepEqual(p.sent, [["/chat/a", "第一句"]]);
    p.h.cleanup();
  });

  it("送不出去時網址只多了參數：文字回到輸入框", () => {
    const p = livePlatform({ url: "/new", blocked: true });
    p.h.clock.tick(1000);
    p.h.type("第一句");
    p.h.clock.tick(1000);
    p.h.nav("/new?x=1");
    p.h.clock.tick(3000);
    assert.strictEqual(p.h.pen().value, "第一句");
    p.h.cleanup();
  });

  it("Enter 送出後平台馬上轉址、換掉輸入框：不得又放回，下一句照送", () => {
    const p = livePlatform({ url: "/new", button: false });
    p.onSend = (n) => {
      if (n > 1) return;
      p.h.win.setTimeout(() => {
        p.h.nav("/chat/n1");
        p.editor().remove();
        p.h.page.addEditor();
      }, 30);
      p.h.win.setTimeout(() => p.reply("第一句的回覆"), 2000);
    };
    p.h.clock.tick(1000);
    p.h.type("第一句");
    p.h.clock.tick(1500);
    p.h.type("第二句");
    p.h.clock.tick(12000);
    assert.strictEqual(p.h.pen().value, "");
    assert.deepEqual(p.sent[0], ["/new", "第一句"]);
    assert.ok(p.h.feedTexts().includes("第二句"));
    p.h.cleanup();
  });

  it("Enter 送出後馬上切到別的對話：不得又放回", () => {
    const p = livePlatform({ url: "/chat/a", convs: A, button: false });
    p.h.clock.tick(1000);
    p.h.type("第一句");
    p.untilSent(5);
    p.go("/chat/b");
    p.h.clock.tick(3000);
    assert.deepEqual(p.sent, [["/chat/a", "第一句"]]);
    assert.strictEqual(p.h.pen().value, "");
    p.h.cleanup();
  });

  it("Enter 沒收下，頁面上本來就有同一句話：不得當成已送出", () => {
    const p = livePlatform({ url: "/chat/a", convs: A, button: false, onEnter: "ignore" });
    p.h.clock.tick(1000);
    p.h.type("a 問");
    p.h.clock.tick(1000);
    p.h.click(p.h.doc.getElementById("rd-close"));
    p.h.clock.tick(50);
    p.h.click(p.h.reopenBtn());
    p.h.clock.tick(1000);
    assert.strictEqual(p.h.pen().value, "a 問");
    p.h.cleanup();
  });

  it("還沒按到送出鍵就切到別的對話，那裡剛好有同一句話：不得當成已送出", () => {
    const p = livePlatform({ url: "/chat/a", convs: { ...A, "/chat/b": ["繼續", "b 答"] }, blocked: true });
    p.h.clock.tick(1000);
    p.h.type("繼續");
    p.h.clock.tick(20);
    p.go("/chat/b");
    p.h.clock.tick(5000);
    assert.strictEqual(p.h.pen().value, "繼續");
    p.h.cleanup();
  });

  it("Enter 送出、平台晚一點才清空輸入框：回覆寫完後不得又放回", () => {
    const p = livePlatform({ url: "/chat/a", convs: A, button: false, onEnter: "ignore" });
    p.h.clock.tick(1000);
    p.editor().addEventListener("keydown", () => {
      p.h.win.setTimeout(() => { p.editor().textContent = ""; p.h.page.addUserMsg("第一句"); }, 200);
      p.h.win.setTimeout(() => p.reply("回覆"), 1000);
    }, { once: true });
    p.h.type("第一句");
    p.h.clock.tick(12000);
    assert.ok(p.h.feedTexts().includes("回覆"));
    assert.strictEqual(p.h.pen().value, "");
    p.h.cleanup();
  });

  it("Enter 後平台晚一點才收下、同時換掉輸入框：看不到它清空，但話已在頁面上，不得又放回", () => {
    const p = livePlatform({ url: "/chat/a", convs: A, button: false, onEnter: "ignore" });
    p.h.clock.tick(1000);
    const old = p.editor();
    old.addEventListener("keydown", () => {
      p.h.win.setTimeout(() => {
        old.remove();
        p.h.page.addUserMsg("第一句");
        p.h.page.addEditor();
      }, 30);
      p.h.win.setTimeout(() => p.reply("回覆"), 1000);
    }, { once: true });
    p.h.type("第一句");
    p.h.clock.tick(12000);
    assert.ok(p.h.feedTexts().includes("回覆"));
    assert.strictEqual(p.h.pen().value, "");
    p.h.cleanup();
  });

  it("Enter 沒收下就切走，平台沿用同一個輸入框並清空：文字回到輸入框", () => {
    const p = livePlatform({ url: "/chat/a", convs: A, button: false, onEnter: "ignore" });
    p.h.clock.tick(1000);
    p.h.type("第一句");
    p.h.clock.tick(710);
    p.h.nav("/chat/b");
    p.editor().textContent = "";
    p.h.clock.tick(5000);
    assert.strictEqual(p.h.pen().value, "第一句");
    p.h.cleanup();
  });

  for (const [chatgpt, from, home, elsewhere] of [
    [false, "/chat/a", "/new", "/project/p1"],
    [true, "/c/66666666-2222-3333-4444-555555555555", "/", "/g/g-abc"],
  ]) {
    it(`新對話頁載入中寫的字，馬上改去 ${elsewhere}：不得送到那裡`, () => {
      const p = livePlatform({ url: from, convs: { [from]: ["a 問", "a 答"] }, chatgpt });
      p.h.clock.tick(1000);
      p.go(home, 2000);
      p.h.clock.tick(900);
      p.h.type("第一句");
      p.h.clock.tick(300);
      p.go(elsewhere);
      p.h.clock.tick(20000);
      assert.deepEqual(p.sent, []);
      assert.strictEqual(p.h.pen().value, "第一句");
      p.h.cleanup();
    });
  }

  it("剛寫完就去有舊草稿的專案頁：不得按那裡的送出鍵", () => {
    const p = livePlatform({ url: "/new", drafts: { "/project/p1": "舊草稿" } });
    p.h.clock.tick(1000);
    p.h.type("第一句");
    p.h.clock.tick(20);
    p.go("/project/p1");
    p.h.clock.tick(3000);
    assert.deepEqual(p.sent, []);
    assert.strictEqual(p.h.pen().value, "第一句");
    p.h.cleanup();
  });

  it("ChatGPT 暫時路徑還在生成時排隊的字，改開新對話：不得送進新對話", () => {
    const p = livePlatform({ url: "/", chatgpt: true });
    p.onSend = () => p.h.win.setTimeout(() => {
      p.h.nav("/c/local-chatgpt%3A11111111-2222-3333-4444-555555555555");
      p.h.page.addStopBtn().setAttribute("data-testid", "stop-button");
    }, 600);
    p.h.clock.tick(1000);
    p.h.type("第一句");
    p.h.clock.tick(2500);
    p.h.click(p.h.doc.getElementById("rd-close"));
    p.h.clock.tick(200);
    p.h.click(p.h.reopenBtn());
    p.h.clock.tick(300);
    p.h.type("第二句");
    p.h.clock.tick(300);
    p.h.page.removeStopBtn();
    p.go("/");
    p.h.clock.tick(5000);
    assert.deepEqual(p.sent, [["/", "第一句"]]);
    assert.strictEqual(p.h.pen().value, "第二句");
    p.h.cleanup();
  });

  it("ChatGPT 的 GPT 對話之間切換：寫的字立刻送出，不等 15 秒", () => {
    const gpt = (n) => `/g/g-abc/c/${String(n).repeat(8)}-2222-3333-4444-555555555555`;
    const p = livePlatform({
      url: gpt(1),
      convs: { [gpt(1)]: ["一問", "一答"], [gpt(2)]: ["二問", "二答"] },
      chatgpt: true,
    });
    p.h.clock.tick(1000);
    p.go(gpt(2));
    p.h.clock.tick(3000);
    p.h.type("第一句");
    p.h.clock.tick(1000);
    assert.deepEqual(p.sent, [[gpt(2), "第一句"]]);
    p.h.cleanup();
  });

  it("剛送出就按瀏覽器上一頁、平台 2 秒後才換畫面：期間寫的字送進上一頁那個對話", () => {
    const p = livePlatform({ url: "/chat/a", convs: A });
    p.h.clock.tick(1000);
    p.go("/new");
    p.h.clock.tick(3000);
    p.h.type("第一句");
    p.h.clock.tick(100);
    p.h.win.history.back();
    p.h.clock.tick(10);
    assert.strictEqual(p.h.win.location.pathname, "/chat/a", "夾具應真的回到上一頁");
    p.swap("/chat/a", 2000);
    p.h.clock.tick(800);
    p.h.type("第二句");
    p.h.clock.tick(5000);
    assert.deepEqual(p.sent, [["/new", "第一句"], ["/chat/a", "第二句"]]);
    p.h.cleanup();
  });

  it("按瀏覽器上一頁時平台同步換好畫面：不得誤認成舊的而空等", () => {
    let onPop;
    const h = createHarness({
      url: "https://claude.ai/chat/a",
      beforeLoad: (win, page) => {
        win.addEventListener("popstate", () => onPop());
        page.addEditor();
        page.addUserMsg("a 問");
        page.addResponse("a 答");
      },
    });
    h.clock.tick(1000);
    h.nav("/chat/b");
    h.page.clearMessages();
    h.page.addUserMsg("b 問");
    h.page.addResponse("b 答");
    h.clock.tick(3000);
    onPop = () => {
      h.page.clearMessages();
      h.page.addUserMsg("a 問");
      h.page.addResponse("a 答");
    };
    h.win.history.back();
    h.clock.tick(3000);
    assert.deepEqual(h.feedTexts(), ["a 問", "a 答"]);
    h.cleanup();
  });

  it("平台用按鈕（不是連結）開新對話、剛出現的訊息還留在畫面上：不得把下一句送進上一個對話", () => {
    const p = livePlatform({ url: "/project/p1" });
    p.h.clock.tick(1000);
    p.h.type("第一句");
    p.h.clock.tick(100);
    p.h.click(p.h.doc.body);
    p.go("/project/p2", 2000);
    p.h.clock.tick(900);
    p.h.type("第二句");
    p.h.clock.tick(6000);
    assert.deepEqual(p.sent, [["/project/p1", "第一句"], ["/project/p2", "第二句"]]);
    p.h.cleanup();
  });

  for (const [what, go] of [
    ["切到別的對話，21 秒才換好畫面", (p) => p.go("/chat/b", 21000)],
    ["開新對話，21 秒才換好畫面", (p) => p.go("/new", 21000)],
    ["切到別的對話，舊訊息先消失、21 秒才換好輸入框", (p) => { p.go("/chat/b", 21000); p.h.page.clearMessages(); }],
  ]) {
    it(`${what}：等到逾時就把字還給使用者，不得送進上一個對話`, () => {
      const p = livePlatform({ url: "/chat/a", convs: { ...A, "/chat/b": ["b 問", "b 答"] } });
      p.h.clock.tick(1000);
      go(p);
      p.h.clock.tick(1000);
      p.h.type("第一句");
      p.h.clock.tick(17000);
      assert.deepEqual(p.sent, []);
      assert.strictEqual(p.h.pen().value, "第一句");
      p.h.clock.tick(5000);
      p.h.type("第一句"); // 畫面換好了，再按一次 Enter
      p.h.clock.tick(1000);
      assert.deepEqual(p.sent.map(([where]) => where), [p.h.win.location.pathname]);
      p.h.cleanup();
    });
  }

  // 書封還蓋著，輸入框裡有上一頁帶過來的草稿
  function coveredDraft() {
    const h = createHarness({
      url: "https://claude.ai/new",
      skipCover: false,
      beforeLoad: (win, page) => {
        win.sessionStorage.setItem("rd_pen", "看不見的草稿");
        page.addEditor();
        page.addSendBtn();
      },
    });
    const enter = () => h.doc.activeElement.dispatchEvent(
      new h.win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    return { h, enter };
  }

  it("書封還蓋著、平台自動聚焦自己的輸入框：按 Enter 是翻開書封，不得送出看不見的草稿", () => {
    const { h, enter } = coveredDraft();
    h.doc.querySelector(".ProseMirror").focus();
    h.clock.tick(10);
    enter();
    h.clock.tick(5000);
    assert.deepEqual(h.insertedTexts(), []);
    assert.strictEqual(h.doc.getElementById("rd-cover"), null);
    assert.strictEqual(h.pen().value, "看不見的草稿");
    assert.strictEqual(h.doc.activeElement, h.pen());
    h.cleanup();
  });

  it("書封還蓋著、用 Tab 鍵走到日記輸入框按 Enter：不得送出看不見的草稿", () => {
    const { h, enter } = coveredDraft();
    h.pen().focus();
    enter();
    h.clock.tick(5000);
    assert.deepEqual(h.insertedTexts(), []);
    assert.strictEqual(h.pen().value, "看不見的草稿");
    h.cleanup();
  });

  for (const [text, draft] of [["1+2", "1-2"], ["a<b", "a>b"], ["-5 度", "5 度"], ["2*3", "23"], ["2*3*4", "234"], ["可以？", "可以！"], ["***", "*"], ["___", "_"], ["*_*", "_"]]) {
    it(`只差符號的舊草稿（寫「${text}」、草稿「${draft}」）：不得當成同一句`, () => {
      const convs = { ...A, "/chat/b": ["b 問", "b 答"] };
      let p = livePlatform({ url: "/chat/a", convs });
      p.h.doc.execCommand = (_c, _u, value) => {
        p.editor().textContent = value;
        p.h.win.setTimeout(() => { p.editor().textContent = draft; }, 20);
        return true;
      };
      p.h.clock.tick(1000);
      p.h.type(text);
      p.h.clock.tick(45000);
      assert.deepEqual(p.sent, []);
      assert.strictEqual(p.h.pen().value, text);
      p.h.cleanup();

      // 已經收下、訊息還沒出現，平台把舊草稿放回輸入框
      p = livePlatform({ url: "/chat/a", convs });
      p.onSend = () => {
        Array.from(p.h.doc.querySelectorAll('[data-testid="user-message"]')).pop().remove();
        p.editor().textContent = draft;
      };
      p.h.clock.tick(1000);
      p.h.type(text);
      p.h.clock.tick(5000);
      p.go("/chat/b", 100);
      p.h.clock.tick(3000);
      assert.strictEqual(p.sent.length, 1);
      assert.strictEqual(p.h.pen().value, "");
      p.h.cleanup();
    });
  }

  for (const [text, tidied] of [
    ["> 牛奶", "牛奶"],
    ["- [ ] 牛奶", "牛奶"],
    ["牛奶\n---\n起司", "牛奶起司"],
    ["# **牛奶**", "**牛奶**"],
    ["這是**重點**，用 `npm` 裝", "這是重點，用 npm 裝"],
    ["~~牛奶~~ _起司_", "牛奶 起司"],
    ["正則的 `*` 是什麼", "正則的 * 是什麼"],
    ["`*`和`a`差在哪", "*和a差在哪"],
    ["用 `**` 還是 ``a`b``", "用 ** 還是 a`b"],
    ["**`npm`** 是什麼", "npm 是什麼"],
    ["他說 \"好\"...", "他說 “好”…"],
    ["牛奶 -- 2 * 3 != 5", "牛奶 — 2 × 3 ≠ 5"],
  ]) {
    it(`平台晚一點才把「${text.replace(/\n/g, " ")}」整理成「${tidied}」：照樣送得出去`, () => {
      const p = livePlatform({ url: "/chat/a", convs: A });
      p.h.doc.execCommand = (_c, _u, value) => {
        p.editor().textContent = value;
        p.h.win.setTimeout(() => { p.editor().textContent = tidied; }, 20);
        return true;
      };
      p.h.clock.tick(1000);
      p.h.type(text);
      p.h.clock.tick(1000);
      assert.deepEqual(p.sent, [["/chat/a", tidied]]);
      p.h.cleanup();
    });
  }

  for (const [what, options] of [["Enter 沒被理會", { button: false, onEnter: "ignore" }], ["按了送出鍵平台卻沒收", {}]]) {
    for (const dead of [false, true]) {
      it(`${what}就闔上日記${dead ? "、擴充又失效" : ""}：不得一直輪詢，翻開後字還在`, () => {
        const p = livePlatform({ url: "/chat/a", convs: A, ...options });
        p.h.clock.tick(1000);
        p.blocked = true;
        p.h.type("第一句");
        p.h.clock.tick(5000);
        p.h.click(p.h.doc.getElementById("rd-close"));
        if (dead) p.h.win.chrome.runtime.id = undefined;
        p.h.clock.tick(60000);
        assert.strictEqual(p.h.clock.pendingCount(), dead ? 0 : 1, "闔上後只剩網址監看，失效後連它也停");
        p.h.click(p.h.reopenBtn());
        p.h.clock.tick(3000);
        assert.deepEqual(p.sent, []);
        assert.strictEqual(p.h.pen().value, "第一句");
        p.h.cleanup();
      });
    }
  }

  it("Enter 送出後馬上闔上日記，平台過幾秒才收下、畫面上的訊息又和原文不同：翻開後不得又冒出同一句", () => {
    const p = livePlatform({ url: "/chat/a", convs: A, button: false, onEnter: "ignore" });
    p.h.clock.tick(1000);
    p.h.type("牛奶 :)");
    p.h.clock.tick(2000);
    p.h.click(p.h.doc.getElementById("rd-close"));
    p.h.clock.tick(3000);
    p.editor().textContent = "";
    p.h.page.addUserMsg("牛奶 🙂"); // 換成表情符號，不在認得的格式整理裡
    p.h.clock.tick(1000);
    p.h.click(p.h.reopenBtn());
    p.h.clock.tick(3000);
    assert.strictEqual(p.h.pen().value, "");
    p.h.cleanup();
  });

  it("Enter 沒被收下就馬上闔上日記，平台 0.7 秒時才清空輸入框（換上新內容）：翻開後字還在", () => {
    const p = livePlatform({ url: "/chat/a", convs: A, button: false, onEnter: "ignore" });
    p.h.clock.tick(1000);
    p.h.type("第一句");
    p.h.clock.tick(600);
    p.h.click(p.h.doc.getElementById("rd-close"));
    p.h.clock.tick(650);
    p.editor().textContent = "";
    p.h.clock.tick(2000);
    p.h.click(p.h.reopenBtn());
    p.h.clock.tick(3000);
    assert.strictEqual(p.h.pen().value, "第一句");
    p.h.cleanup();
  });

  it("Enter 沒被收下，切走又馬上切回來（網址監看還沒輪到）、平台清空了同一個輸入框：文字回到輸入框", () => {
    for (let at = 2000; at < 2700; at += 100) {
      const p = livePlatform({ url: "/chat/a", convs: A, button: false, onEnter: "ignore", reuse: true });
      p.h.clock.tick(1000);
      p.h.type("第一句");
      p.h.clock.tick(at);
      p.go("/new", 100);
      p.h.clock.tick(300);
      p.go("/chat/a", 100);
      p.h.clock.tick(45000);
      assert.strictEqual(p.h.pen().value, "第一句", `${at}ms`);
      p.h.cleanup();
    }
  });

  for (const closed of [false, true]) {
    it(`回合${closed ? "進行中闔上日記、換到別的對話" : "結束後平台換掉整批訊息節點"}：不得還抓著舊的節點`, async () => {
      const p = livePlatform({ url: "/chat/a", convs: { ...A, "/chat/b": ["b 問", "b 答"] } });
      p.h.clock.tick(1000);
      p.h.type("第一句");
      p.h.clock.tick(500);
      p.reply("第一則回答");
      p.h.clock.tick(10000);
      const userMessages = () => p.h.doc.querySelectorAll(claudePlatform.selectors.userMsg);
      const old = new WeakRef(Array.from(userMessages()).pop());
      p.h.type("第二句");
      p.h.clock.tick(500);
      if (closed) p.h.click(p.h.doc.getElementById("rd-close"));
      else p.reply("第二則回答");
      p.h.clock.tick(10000);
      assert.strictEqual(p.sent.length, 2);
      if (closed) p.go("/chat/b", 0);
      else p.swap("/chat/a");
      p.h.clock.tick(10000);
      userMessages(); // jsdom 會留著每個選擇器上一次的結果，再查一次換掉
      for (let i = 0; i < 10 && old.deref(); i++) {
        await new Promise((resolve) => setImmediate(resolve)); // deref 過的物件到這一輪結束前不會被回收
        collectGarbage();
      }
      assert.ok(!old.deref());
      p.h.cleanup();
    });
  }
});

describe("闔上／翻回 與 staleness 生命週期", () => {
  it("同一對話闔上→翻回：立即重鋪（不得誤判 stale 等 15 秒）", () => {
    const h = createHarness({
      beforeLoad: (win, page) => page.addUserMsg("同一段對話"),
    });
    h.clock.tick(400);
    assert.ok(feedIncludes(h, "同一段對話"));
    h.click(h.doc.getElementById("rd-close"));
    assert.ok(h.isHidden());
    h.click(h.reopenBtn());
    assert.ok(!h.isHidden(), "翻回應立即重現");
    h.clock.tick(350); // introPoll 第一拍就該渲染
    assert.ok(feedIncludes(h, "同一段對話"), "翻回後第一拍即應重鋪，不得空白等待");
    h.cleanup();
  });

  it("翻回後 URL 監看必須重啟：翻回→導航到 /settings 應隱藏、不得蓋住頁面", () => {
    const h = createHarness({
      beforeLoad: (win, page) => page.addUserMsg("內容"),
    });
    h.clock.tick(400);
    h.click(h.doc.getElementById("rd-close"));
    h.clock.tick(50); // 先讓 close 的 self-echo 落地——它會無條件 re-hide，殘留到斷言時會造成假綠
    h.click(h.reopenBtn()); // 翻回：resetState 清了 urlWatchId，兩條重啟路徑（click 直接／echo）都要驗
    h.clock.tick(3000); // 等內容鋪好：鋪設中的輪詢也會檢查網址，太早換頁會替網址監看擋掉
    assert.ok(!h.isHidden());
    h.nav("/settings");
    h.clock.tick(1400);
    assert.ok(h.isHidden(), "翻回後監看必須繼續運作：到 /settings 應隱藏（否則 overlay 蓋死頁面）");
    h.cleanup();
  });

  it("popup 重新啟用後 URL 監看必須重啟：啟用→導航到 /settings 應隱藏", () => {
    const h = createHarness({
      beforeLoad: (win, page) => page.addUserMsg("內容"),
    });
    h.clock.tick(400);
    h.chrome.fire({ rd_enabled: { newValue: false } });
    h.chrome.fire({ rd_enabled: { newValue: true } });
    h.clock.tick(3000);
    assert.ok(!h.isHidden());
    h.nav("/settings");
    h.clock.tick(1400);
    assert.ok(h.isHidden(), "重新啟用後監看必須繼續運作：到 /settings 應隱藏");
    h.cleanup();
  });

  it("staleness 保護：換對話後舊 DOM 未卸載前不鋪、換新後才鋪", () => {
    const h = createHarness({
      beforeLoad: (win, page) => page.addUserMsg("上一段對話"),
    });
    h.clock.tick(400);
    h.nav("/chat/next");
    h.clock.tick(700); // 重置 + 排 startIntro
    h.clock.tick(500 + 300 * 3); // 舊節點仍在 DOM：introPoll 應持續等待
    assert.deepEqual(h.feedTexts(), [], "舊 DOM 未換新前不得鋪上（防鋪錯對話）");
    h.page.clearMessages();
    h.page.addUserMsg("新一段對話");
    h.clock.tick(300);
    assert.ok(feedIncludes(h, "新一段對話"), "DOM 換新後應立即鋪上");
    assert.ok(!feedIncludes(h, "上一段對話"));
    h.cleanup();
  });

  it("慢速載入容忍：訊息 10 秒後才出現仍應鋪上（輪詢不得提早收攤）", () => {
    const h = createHarness(); // 對話頁、一開始沒有任何訊息
    h.clock.tick(10000); // 慢網路：10 秒後內容才到（約第 33 拍，仍在 50 拍內）
    h.page.addUserMsg("遲到的內容");
    h.clock.tick(600);
    assert.ok(feedIncludes(h, "遲到的內容"), "10 秒內到達的內容仍應鋪上");
    assert.ok(!feedIncludes(h, zh.load_fail), "不得提早判定載入失敗");
    h.cleanup();
  });

  it("載入逾時：對話頁 15 秒仍無訊息 → 顯示明確載入失敗，而非空白開場白", () => {
    const h = createHarness(); // 對話頁、無任何訊息節點
    h.clock.tick(300 * 52); // 超過 MAX_TRIES=50
    assert.ok(feedIncludes(h, zh.load_fail), "應顯示 load_fail 錯誤");
    assert.ok(!feedIncludes(h, zh.intro_line), "不得顯示誤導的空白頁開場白");
    h.cleanup();
  });
});

describe("送出與回應", () => {
  it("insertText 失敗 fail-fast：立即提示、busy 立刻釋放（不卡 36 秒）", () => {
    const h = createHarness({
      execCommand: "fail",
      beforeLoad: (win, page) => {
        page.addEditor();
        page.addSendBtn();
        page.addUserMsg("既有訊息");
      },
    });
    h.clock.tick(400); // 初始渲染完成（introPoll 收攤），之後才進使用者回合
    h.type("寫不進去的訊息");
    assert.ok(feedIncludes(h, zh.insert_fail), "應立即顯示 insert_fail");
    assert.equal(h.pen().placeholder, zh.pen_placeholder, "placeholder 應立即還原（busy 已釋放）");
    assert.strictEqual(h.pen().value, "寫不進去的訊息", "文字還給輸入框，不留在一換頁就清掉的畫面上");
    assert.ok(!feedIncludes(h, "寫不進去的訊息"));
    h.type("第二則");
    assert.strictEqual(h.feedTexts().filter((x) => x === zh.insert_fail).length, 2, "busy 已釋放：第二則應直接進入新回合，不得卡佇列");
    assert.strictEqual(h.pen().value, "第二則");
    h.cleanup();
  });

  it("無編輯器保護：先驗編輯器再清輸入框，使用者文字不被吞", () => {
    const h = createHarness(); // 不加 editor 夾具
    const pen = h.pen();
    pen.value = "辛苦打的字";
    pen.dispatchEvent(new h.win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    assert.ok(feedIncludes(h, zh.no_editor), "應提示無法連到輸入框");
    assert.equal(pen.value, "辛苦打的字", "輸入框內容必須保留");
    h.cleanup();
  });

  it("IME 組字守門：組字中的 Enter 不送出；Shift+Enter 不送出（換行）", () => {
    const h = createHarness({
      beforeLoad: (win, page) => {
        page.addEditor();
        page.addSendBtn();
        page.addUserMsg("既有訊息");
      },
    });
    h.clock.tick(400);
    const pen = h.pen();
    pen.value = "組字中的字";
    pen.dispatchEvent(new h.win.KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true }));
    assert.ok(!feedIncludes(h, "組字中的字"), "組字中（isComposing）的 Enter 不得送出");
    assert.equal(pen.value, "組字中的字", "組字中輸入框內容不得被清");
    pen.dispatchEvent(new h.win.KeyboardEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true, cancelable: true }));
    assert.ok(!feedIncludes(h, "組字中的字"), "keyCode 229 的 Enter 不得送出");
    pen.dispatchEvent(new h.win.KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true }));
    assert.ok(!feedIncludes(h, "組字中的字"), "Shift+Enter 是換行，不得送出");
    h.cleanup();
  });

  it("死送保護：回應與串流都沒出現 → 120 拍收尾提示、busy 釋放", () => {
    const h = createHarness({
      beforeLoad: (win, page) => {
        page.addEditor();
        page.addSendBtn();
        page.addUserMsg("既有訊息");
      },
    });
    h.clock.tick(400);
    h.type("石沉大海的訊息"); // 之後不加任何回應節點、也無 stop 鈕
    h.clock.tick(300 * 125);
    h.clock.tick(2500); // no_echo 墨水動畫 + after()
    assert.ok(feedIncludes(h, zh.no_echo), "死送應在 ~120 拍收尾提示無回音");
    assert.equal(h.pen().placeholder, zh.pen_placeholder, "busy 應釋放，不得永遠卡住");
    h.cleanup();
  });

  it("載入串流中的對話：串流結束後整段重渲染成最終內容", () => {
    const h = createHarness({
      beforeLoad: (win, page) => {
        page.addUserMsg("提問");
        page.addStopBtn(); // 載入當下平台仍在生成
      },
    });
    const { inner } = (() => {
      const r = h.page.addResponse("部分");
      return r;
    })();
    h.clock.tick(400); // renderExisting 鋪上部分內容 → trackIfStreaming 開始追
    assert.ok(feedIncludes(h, "部分"));
    inner.textContent = "部分之後補完的完整內容";
    h.clock.tick(800); // 追蹤輪詢觀察到文字還在長
    h.page.removeStopBtn(); // 串流結束
    h.clock.tick(400 * 6); // stable >= 3 → 重渲染
    assert.ok(feedIncludes(h, "部分之後補完的完整內容"), "串流結束後應重渲染為最終內容");
    h.cleanup();
  });

  // 平台還在生成上一則時就寫：等它寫完、重鋪好才送。先送的話，按不到送出鍵、或同一則回覆寫兩次。
  for (const canSend of [false, true]) {
    it(`回覆還在生成時闔上再翻回、接著寫一句（生成中${canSend ? "可以" : "不能"}送出）：等生成完才送，回覆只出現一次`, () => {
      let send;
      const h = createHarness({
        beforeLoad: (win, page) => {
          page.addEditor();
          page.addUserMsg("問");
          send = page.addSendBtn();
          send.disabled = !canSend;
          send.addEventListener("click", () => {
            page.addUserMsg("追問");
            page.addStopBtn();
            win.setTimeout(() => {
              page.addResponse("追答");
              page.removeStopBtn();
            }, 2000);
          });
          page.addStopBtn();
          win.setTimeout(() => {
            page.addResponse("答");
            page.removeStopBtn();
            send.disabled = false;
          }, 6000);
        },
      });
      h.clock.tick(2000);
      h.click(h.doc.getElementById("rd-close"));
      h.clock.tick(1000);
      h.click(h.reopenBtn());
      h.clock.tick(1500);
      h.type("追問");
      h.clock.tick(1000);
      assert.deepEqual(h.insertedTexts(), []);
      h.clock.tick(30000);
      assert.deepEqual(h.feedTexts(), ["問", "答", "追問", "追答"]);
      assert.strictEqual(h.pen().placeholder, zh.pen_placeholder);
      h.cleanup();
    });
  }

  // a 還在生成；6 秒後生成完。
  const streamingInA = () => {
    const h = createHarness({
      url: "https://claude.ai/chat/a",
      beforeLoad: (win, page) => {
        page.addEditor();
        page.addSendBtn();
        page.addUserMsg("問");
        page.addStopBtn();
        win.setTimeout(() => {
          page.addResponse("答");
          page.removeStopBtn();
        }, 6000);
      },
    });
    return h;
  };

  it("回覆還在生成時切走、700ms 內又切回來：生成完仍重鋪並送出", () => {
    for (let at = 1000; at < 2400; at += 50) {
      const h = streamingInA();
      h.clock.tick(at);
      h.type("追問");
      h.nav("/chat/b");
      h.clock.tick(450);
      h.nav("/chat/a");
      h.clock.tick(20000);
      const back = h.pen().value === "追問"; // 網址監看剛好輪到：照切走處理
      assert.ok(back || h.insertedTexts().includes("追問"), `${at}ms`);
      assert.deepEqual(h.feedTexts().slice(0, 2), ["問", "答"], `${at}ms`);
      h.type("再一句");
      h.clock.tick(60000);
      assert.ok(h.insertedTexts().some((x) => x.includes("再一句")), `${at}ms`);
      h.cleanup();
    }
  });

  for (const stale of [false, true]) {
    it(`回覆還在生成時寫了一句就切到別的對話${stale ? "、擴充這時更新" : ""}：不得送過去，文字放回輸入框`, () => {
      for (let at = 1000; at < 2400; at += 50) {
        const h = streamingInA();
        h.clock.tick(at);
        h.type("追問");
        if (stale) h.win.chrome.runtime.id = undefined;
        h.nav("/chat/b");
        h.clock.tick(20000);
        assert.deepEqual(h.insertedTexts(), [], `${at}ms`);
        assert.strictEqual(h.pen().value, "追問", `${at}ms`);
        h.cleanup();
      }
    });
  }

  it("回覆還在生成時寫了一句、擴充這時更新：提示重新整理，文字放回輸入框", () => {
    const h = createHarness({
      beforeLoad: (win, page) => {
        page.addEditor();
        page.addSendBtn();
        page.addUserMsg("問");
        page.addStopBtn();
      },
    });
    h.clock.tick(1000);
    h.type("追問");
    h.win.chrome.runtime.id = undefined;
    h.clock.tick(3000);
    assert.deepEqual(h.insertedTexts(), []);
    assert.strictEqual(h.pen().value, "追問");
    assert.strictEqual(h.pen().placeholder, zh.pen_placeholder);
    assert.deepEqual(h.feedTexts(), ["問", zh.stale_tab]);
    h.cleanup();
  });

  // 追蹤串流的重鋪會清空畫面，正在逐字浮現的那一行跟著不見，但回合並沒有被放棄。
  for (const length of [1, 5, 15]) {
    it(`載入時還在串流、期間又寫了一句（回覆 ${length} 字）：重鋪之後仍寫得出下一句`, () => {
      for (let wait = 0; wait < 1200; wait += 200) {
        let reply;
        const h = createHarness({
          beforeLoad: (win, page) => {
            page.addEditor();
            page.addSendBtn();
            page.addUserMsg("問");
            reply = page.addResponse("。").inner;
            page.addStopBtn();
          },
        });
        h.clock.tick(1000 + wait);
        h.type("追問");
        h.clock.tick(3000);
        reply.textContent = "字".repeat(length);
        h.page.removeStopBtn();
        h.clock.tick(120000);
        h.type("第三句");
        h.clock.tick(200);
        assert.ok(h.insertedTexts().includes("第三句"), `載入 ${1000 + wait}ms 後寫下`);
        h.cleanup();
      }
    });
  }

  it("正常回合：回應渲染完成後 busy 釋放、焦點回到日記輸入框", () => {
    const h = createHarness({
      beforeLoad: (win, page) => {
        page.addEditor();
        page.addSendBtn();
        page.addUserMsg("既有訊息");
      },
    });
    h.clock.tick(400); // 初始渲染完成
    h.type("問題");
    assert.ok(feedIncludes(h, zh.ink_waiting), "送出後等待線應存在");
    h.page.addResponse("答案內容");
    h.clock.tick(300 * 12); // watchResponse stableTicks >= 8 → finish
    h.clock.tick(2000); // 墨水動畫 + after()
    assert.ok(feedIncludes(h, "答案內容"), "回應應渲染");
    assert.ok(!feedIncludes(h, zh.ink_waiting), "等待線應移除");
    assert.equal(h.pen().placeholder, zh.pen_placeholder, "busy 應釋放");
    assert.equal(h.doc.activeElement, h.pen(), "焦點應回到日記輸入框（防輸入打進底層編輯器）");
    h.cleanup();
  });

  it("!streaming 逾時保護：串流中 220+ 拍不得誤判無回應；串流結束才收尾", () => {
    const h = createHarness({
      beforeLoad: (win, page) => {
        page.addEditor();
        page.addSendBtn();
        page.addUserMsg("既有訊息");
      },
    });
    h.clock.tick(400); // 初始渲染完成
    h.type("長思考的問題");
    h.page.addStopBtn(); // 進入串流（thinking 中，回應文字被雜訊過濾成空）
    h.clock.tick(300 * 230); // 遠超 220 拍
    assert.ok(feedIncludes(h, zh.ink_waiting), "串流中不得逾時收尾（等待線仍在）");
    assert.ok(!feedIncludes(h, zh.no_echo), "串流中不得誤判為無回音");
    h.page.removeStopBtn(); // 串流結束、仍無內容
    h.clock.tick(300 * 3);
    h.clock.tick(2000);
    assert.ok(feedIncludes(h, zh.no_echo), "非串流後才允許逾時收尾");
    h.cleanup();
  });

  it("長文生成安全網：串流中文字持續變長，不得在 400 拍被腰斬", () => {
    const h = createHarness({
      beforeLoad: (win, page) => {
        page.addEditor();
        page.addSendBtn();
        page.addUserMsg("既有訊息");
      },
    });
    h.clock.tick(400);
    h.type("超長的請求");
    h.page.addStopBtn(); // 串流中
    const { inner } = h.page.addResponse("開頭");
    for (let i = 0; i < 45; i++) { // 45 × 10 拍 = 450 拍，全程文字持續變長
      h.clock.tick(3000);
      inner.textContent += "更多內容";
    }
    assert.ok(feedIncludes(h, zh.ink_waiting), "串流中持續生成不得被 400 拍安全網腰斬");
    h.page.removeStopBtn(); // 串流結束
    h.clock.tick(300 * 5);
    h.clock.tick(70 * 130 + 1500); // 渲染動畫
    assert.ok(!feedIncludes(h, zh.ink_waiting), "串流結束後應正常收尾");
    h.cleanup();
  });

  it("busy 中的第二則訊息進佇列，回合結束自動依序送出", () => {
    const h = createHarness({
      beforeLoad: (win, page) => {
        page.addEditor();
        page.addSendBtn();
        page.addUserMsg("既有訊息");
      },
    });
    h.clock.tick(400);
    h.type("第一問");
    h.type("排隊訊息"); // busy 中 → 進佇列，不立即上畫面
    assert.ok(!feedIncludes(h, "排隊訊息"), "busy 中的訊息應排隊、不得立即送出");
    h.page.addResponse("第一答");
    h.clock.tick(300 * 12); // 第一回合 finish
    h.clock.tick(3000); // 動畫 + after() → 佇列自動送出
    assert.ok(feedIncludes(h, "第一答"));
    assert.ok(feedIncludes(h, "排隊訊息"), "回合結束後佇列訊息應自動送出（免再按 Enter）");
    h.page.addResponse("第二答");
    h.clock.tick(300 * 12 + 2500); // 第二回合 finish
    assert.ok(feedIncludes(h, "第二答"), "佇列回合應正常完成");
    h.cleanup();
  });

  // 2026-12-23 owner 裁決 B：人設只在「新對話」的第一則前置；既有對話（重新整理、換對話）
  // 不再前置，否則原平台的對話裡每重載一次就多一段重複人設。
  it("persona 只在新對話的第一則訊息前置一次", () => {
    const personaZh = claudePlatform.personaLocales.zh_TW;
    const h = createHarness({
      url: "https://claude.ai/new",
      beforeLoad: (win, page) => {
        page.addEditor();
        page.addSendBtn();
      },
    });
    h.clock.tick(400);
    h.type("訊息一");
    const inserts = h.insertedTexts();
    assert.equal(inserts.length, 1);
    assert.ok(inserts[0].startsWith(personaZh), "第一則應前置 persona（依 locale 選 zh_TW）");
    assert.ok(inserts[0].endsWith("訊息一"), "persona 後應接使用者文字");
    h.page.addResponse("回一");
    h.clock.tick(300 * 12);
    h.clock.tick(2000);
    h.type("訊息二");
    assert.equal(h.insertedTexts()[1], "訊息二", "第二則不得再前置 persona");
    h.cleanup();
  });

  // 100ms：網址輪詢（700ms）還沒輪到就翻回
  for (const [how, wait] of [["日記開著", 3000], ["闔上", 3000], ["闔上", 100], ["popup 停用", 3000], ["popup 停用", 100]]) {
    it(`同一頁換到另一個新對話（換頁時${how}，${wait}ms 後繼續）：第一則重新前置 persona`, () => {
      const h = createHarness({
        url: "https://claude.ai/new",
        beforeLoad: (win, page) => {
          page.addEditor();
          page.addSendBtn();
        },
      });
      h.clock.tick(3000);
      h.type("甲");
      h.nav("/chat/n1");
      h.page.addResponse("甲的回覆");
      h.clock.tick(20000);
      if (how === "闔上") h.click(h.doc.getElementById("rd-close"));
      if (how === "popup 停用") h.chrome.fire({ rd_enabled: { newValue: false } });
      h.clock.tick(1000); // 讓闔上時寫入設定的回音先到，不然它會順便觸發網址檢查
      h.nav("/new");
      h.page.clearMessages();
      h.clock.tick(wait);
      if (how === "闔上") h.click(h.reopenBtn());
      if (how === "popup 停用") h.chrome.fire({ rd_enabled: { newValue: true } });
      h.clock.tick(3000);
      h.type("乙");
      h.clock.tick(200);
      const [first, second] = h.insertedTexts();
      assert.ok(first.endsWith("甲") && first.length > 1, "第一個對話應有 persona");
      assert.strictEqual(second, first.slice(0, -1) + "乙");
      h.cleanup();
    });
  }

  it("既有對話（重新整理後）送出：不前置 persona", () => {
    const h = createHarness({
      beforeLoad: (win, page) => {
        page.addEditor();
        page.addSendBtn();
        page.addUserMsg("既有訊息");
      },
    });
    h.clock.tick(400);
    h.type("接續的訊息");
    assert.deepEqual(h.insertedTexts(), ["接續的訊息"], "既有對話不得再前置 persona");
    h.cleanup();
  });

  // 獨立審查 12-23：原本先標記 personaSent 才送出，第一則送失敗（insertText 失敗）重送就不帶人設，
  // 對話建立後依裁決 B 也不會再補 → 整段對話沒有人設。
  it("新對話第一則送出失敗：重送時仍前置 persona", () => {
    const personaZh = claudePlatform.personaLocales.zh_TW;
    const h = createHarness({
      url: "https://claude.ai/new",
      execCommand: "failOnce", // 第一次寫入輸入框失敗（sendToClaude 回 false）
      beforeLoad: (win, page) => {
        page.addEditor();
        page.addSendBtn();
      },
    });
    h.clock.tick(400);
    h.type("第一次");
    assert.ok(feedIncludes(h, zh.insert_fail), "第一次應顯示寫入失敗");
    assert.deepEqual(h.insertedTexts(), [], "失敗的那次不應記錄寫入");
    h.type("第二次");
    const inserts = h.insertedTexts();
    assert.equal(inserts.length, 1);
    assert.ok(inserts[0].startsWith(personaZh), "送出失敗後重送仍應前置 persona");
    h.cleanup();
  });

  it("停在暫時對話路徑時送出：不前置 persona（該對話已由前一則帶過人設）", () => {
    const h = createHarness({
      url: "https://claude.ai/project/local-abc",
      beforeLoad: (win, page) => {
        page.addEditor();
        page.addSendBtn();
      },
      patchPlatforms: (platforms) => {
        platforms.claude.isPendingConversationPath = (p) => /^\/project\/local-/.test(p);
      },
    });
    h.clock.tick(400);
    h.type("暫時路徑上的訊息");
    assert.deepEqual(h.insertedTexts(), ["暫時路徑上的訊息"], "暫時路徑不得前置 persona");
    h.cleanup();
  });

  it("ink 長文動畫結束後合併回純文字（不殘留上百個 span）", () => {
    const long = "很長的回覆".repeat(60); // 300 字
    const h = createHarness({
      beforeLoad: (win, page) => {
        page.addEditor();
        page.addSendBtn();
        page.addUserMsg("既有訊息");
      },
    });
    h.clock.tick(400); // 初始渲染完成
    h.type("問");
    h.page.addResponse(long);
    h.clock.tick(300 * 12); // finish → ink(long)
    h.clock.tick(65 * 110 + 1000); // 分批動畫（≤~120 拍）+ 500ms 合併
    const line = Array.from(h.feed().querySelectorAll(".rd-line")).find((l) => l.textContent === long);
    assert.ok(line, "長回覆應完整渲染");
    assert.equal(line.querySelectorAll("span").length, 0, "動畫後 span 應合併回純文字");
    h.cleanup();
  });
});

describe("渲染保護", () => {
  it("多段落回應：段落邊界保留換行，不得黏成一行（cleanText 依賴 innerText 語意）", () => {
    const h = createHarness({
      beforeLoad: (win, page) => page.addResponseParas(["第一段內容", "第二段內容"]),
    });
    h.clock.tick(400);
    const line = Array.from(h.feed().querySelectorAll(".rd-line")).find((l) =>
      l.textContent.includes("第一段內容")
    );
    assert.ok(line, "多段落回應應渲染");
    assert.ok(
      line.textContent.includes("第一段內容\n第二段內容"),
      "段落之間必須保留換行（textContent=" + JSON.stringify(line.textContent) + "）"
    );
    h.cleanup();
  });

  it("正文以 You said、Claude said 開頭：原樣保留，只拿掉平台自己加的標籤", () => {
    const h = createHarness({
      beforeLoad: (win, page) => {
        page.addUserMsg("You said the moon was full.");
        page.addResponse("Claude said nothing.");
        page.addUserMsg("You said:\n甲");
        page.addResponse("Claude responded: 乙");
        page.addUserMsg("You said\n丙");
      },
    });
    h.clock.tick(400);
    assert.deepEqual([...h.doc.querySelectorAll("#rd-feed .rd-line")].map((x) => x.textContent),
      ["You said the moon was full.", "Claude said nothing.", "甲", "乙", "丙"]);
    h.cleanup();
  });

  it("平台對訊息用 content-visibility：auto 的整則與其中一段都要取得到文字，hidden 的不得帶進來", () => {
    const h = createHarness({
      beforeLoad: (win, page) => {
        const style = win.document.createElement("style");
        style.textContent = ".cv-auto { content-visibility: auto; } .cv-hidden { content-visibility: hidden; }";
        win.document.head.appendChild(style);
        page.addUserMsg("問").classList.add("cv-auto");
        const reply = page.addResponseParas(["第一段", "第二段", "平台藏起來的"]);
        reply.firstChild.classList.add("cv-auto");
        reply.lastChild.classList.add("cv-hidden");
      },
    });
    h.clock.tick(400);
    assert.deepEqual(h.feedTexts(), ["問", "第一段\n第二段"]);
    assert.equal(h.doc.querySelectorAll('[style*="content-visibility"]').length, 0, "不得改到平台自己的節點");
    h.cleanup();
  });

  it("outermost 去巢狀：容器與子元素同時命中選擇器時只渲染一次", () => {
    const h = createHarness({
      beforeLoad: (win, page) => {
        page.addResponse("同一則訊息", { nestedInStreamingContainer: true });
      },
    });
    h.clock.tick(400);
    const lines = h.feedTexts().filter((t) => t.includes("同一則訊息"));
    assert.equal(lines.length, 1, "巢狀命中不得重複渲染");
    h.cleanup();
  });

  it("開書動畫防連點：連點書封只產生一條開場白", () => {
    const h = createHarness({ url: "https://claude.ai/", skipCover: false });
    const cover = h.doc.getElementById("rd-cover");
    assert.ok(cover, "書封應存在");
    h.click(cover);
    h.click(cover); // 動畫中連點
    h.clock.tick(900 + 3000);
    const intros = h.feedTexts().filter((t) => t.includes(zh.intro_line));
    assert.equal(intros.length, 1, "開場白只能有一條");
    h.cleanup();
  });
});

describe("歷史清單（書籤翻頁）", () => {
  it("開面板：標題去重砍半、「哈哈哈哈」不誤切、同 href 去重、超長截斷", () => {
    const h = createHarness({
      beforeLoad: (win, page) => {
        page.addUserMsg("內容");
        page.addHistoryLink("/chat/1", "我的對話 我的對話"); // 可見＋無障礙複本（有空白）→ 砍半
        page.addHistoryLink("/chat/2", "哈哈哈哈"); // 合法重複字樣（無空白）→ 不得誤切
        page.addHistoryLink("/chat/1", "我的對話 我的對話"); // 重複 href → 去重
        page.addHistoryLink("/chat/3", "很".repeat(50)); // 超長 → 40 字＋…
      },
    });
    h.clock.tick(400);
    h.click(h.doc.getElementById("rd-bookmark"));
    assert.ok(h.overlay().classList.contains("rd-hist-open"), "書籤應滑出歷史面板");
    const items = Array.from(h.overlay().querySelectorAll(".rd-hist-item")).map((b) => b.textContent);
    assert.deepEqual(items, ["我的對話", "哈哈哈哈", "很".repeat(40) + "…"]);
    h.cleanup();
  });

  it("點擊項目：重新查找最新錨點做 SPA 軟導航並收起面板", () => {
    let anchorClicks = 0;
    const h = createHarness({
      beforeLoad: (win, page) => {
        page.addUserMsg("內容");
        page.addHistoryLink("/chat/9", "目標對話");
      },
    });
    h.clock.tick(400);
    h.click(h.doc.getElementById("rd-bookmark"));
    // 模擬側邊欄重渲染：舊錨點失效、換上同 href 的新錨點
    h.doc.querySelector('#hist-nav a[href="/chat/9"]').remove();
    const fresh = h.page.addHistoryLink("/chat/9", "目標對話");
    fresh.addEventListener("click", (e) => { e.preventDefault(); anchorClicks++; });
    h.click(h.overlay().querySelector(".rd-hist-item"));
    assert.equal(anchorClicks, 1, "應點擊「重新查到的最新錨點」做 SPA 軟導航");
    assert.ok(!h.overlay().classList.contains("rd-hist-open"), "面板應收起");
    h.cleanup();
  });

  it("錨點消失的 fallback：經 safeSameOriginPath 驗證後才 hard-reload（skipcover 有設）", () => {
    const h = createHarness({
      beforeLoad: (win, page) => {
        page.addUserMsg("內容");
        page.addHistoryLink("/chat/7", "孤兒對話");
      },
    });
    h.clock.tick(400);
    h.click(h.doc.getElementById("rd-bookmark"));
    h.doc.querySelector('#hist-nav a[href="/chat/7"]').remove(); // 錨點消失且無同 href 替代
    h.click(h.overlay().querySelector(".rd-hist-item"));
    assert.equal(h.win.sessionStorage.getItem("rd_skipcover"), "1",
      "fallback 應通過同源驗證並設定 skipcover 後 hard-reload");
    h.cleanup();
  });
});

describe("擴充重載殘留清理", () => {
  it("boot 前殘留的 #rd-overlay / #rd-fontface：重建而不疊層", () => {
    const h = createHarness({
      beforeLoad: (win, page) => {
        const stale = win.document.createElement("div");
        stale.id = "rd-overlay";
        stale.setAttribute("data-stale", "1");
        win.document.documentElement.appendChild(stale);
        const staleFont = win.document.createElement("style");
        staleFont.id = "rd-fontface";
        staleFont.setAttribute("data-stale", "1");
        win.document.documentElement.appendChild(staleFont);
        page.addUserMsg("內容");
      },
    });
    const overlays = h.doc.querySelectorAll("#rd-overlay");
    assert.equal(overlays.length, 1, "只能有一層 overlay");
    assert.ok(!overlays[0].hasAttribute("data-stale"), "殘留的舊 overlay 應被移除重建");
    assert.equal(h.doc.querySelectorAll("#rd-fontface").length, 1, "字型樣式不得重複注入");
    h.cleanup();
  });

  it("boot 前殘留的 #rd-reopen（舊世代 closure）：移除重建，翻回功能不失效", () => {
    const h = createHarness({
      enabled: false,
      beforeLoad: (win) => {
        const staleBtn = win.document.createElement("button");
        staleBtn.id = "rd-reopen";
        staleBtn.setAttribute("data-stale", "1");
        win.document.documentElement.appendChild(staleBtn);
      },
    });
    const btns = h.doc.querySelectorAll("#rd-reopen");
    assert.equal(btns.length, 1, "只能有一顆翻回按鈕");
    assert.ok(!btns[0].hasAttribute("data-stale"), "殘留舊按鈕應被移除重建（舊 closure 已死）");
    h.click(btns[0]);
    assert.ok(h.overlay(), "新按鈕的 click handler 應為本世代：點擊要能建 overlay");
    h.cleanup();
  });
});

describe("窺視鈕防護", () => {
  it("右鍵不觸發窺視；左鍵按住以 opacity 隱藏、視窗失焦自動還原", () => {
    const h = createHarness({
      beforeLoad: (win, page) => page.addUserMsg("內容"),
    });
    h.clock.tick(400);
    const peek = h.doc.getElementById("rd-peek");
    const ov = h.overlay();
    peek.dispatchEvent(new h.win.MouseEvent("pointerdown", { button: 2, bubbles: true, cancelable: true }));
    assert.equal(ov.style.opacity, "", "右鍵不得觸發窺視（context menu 會吃掉 pointerup → 永久隱藏）");
    peek.dispatchEvent(new h.win.MouseEvent("pointerdown", { button: 0, bubbles: true, cancelable: true }));
    assert.equal(ov.style.opacity, "0", "左鍵按住應以 opacity 隱藏");
    assert.equal(ov.style.pointerEvents, "none");
    h.win.dispatchEvent(new h.win.Event("blur")); // alt-tab / 視窗外放開
    assert.equal(ov.style.opacity, "", "視窗失焦應自動還原，不得永久隱藏");
    h.cleanup();
  });
});

describe("popup 語言切換", () => {
  it("language 變更：UI 字串即時切換語言", () => {
    const en = messages.en;
    const h = createHarness({
      beforeLoad: (win, page) => page.addUserMsg("內容"),
    });
    h.clock.tick(400);
    assert.equal(h.pen().placeholder, zh.pen_placeholder, "初始應為 zh_TW");
    h.chrome.fire({ language: { newValue: "en" } });
    assert.equal(h.pen().placeholder, en.pen_placeholder, "placeholder 應切換為英文");
    const caption = Array.from(h.overlay().querySelectorAll("[data-i18n]"))
      .find((el) => el.getAttribute("data-i18n") === "caption");
    assert.ok(caption, "caption 元素應存在");
    assert.equal(caption.textContent, en.caption, "data-i18n 元素應重套英文字串");
    h.cleanup();
  });
});

describe("popup 開關（storage.onChanged）", () => {
  it("停用→啟用：隱藏後重新啟用立即重鋪目前對話", () => {
    const h = createHarness({
      beforeLoad: (win, page) => page.addUserMsg("目前對話"),
    });
    h.clock.tick(400);
    h.chrome.fire({ rd_enabled: { newValue: false } });
    assert.ok(h.isHidden(), "popup 停用應隱藏");
    assert.ok(h.reopenBtn().classList.contains("rd-visible"), "停用後翻回按鈕應可見");
    h.chrome.fire({ rd_enabled: { newValue: true } });
    assert.ok(!h.isHidden(), "重新啟用應重現");
    h.clock.tick(350);
    assert.ok(feedIncludes(h, "目前對話"), "重新啟用第一拍即應重鋪（不等 stale 逾時）");
    h.cleanup();
  });

  it("於 /settings 重新啟用：overlay 維持隱藏、不蓋住頁面", () => {
    const h = createHarness({
      beforeLoad: (win, page) => page.addUserMsg("內容"),
    });
    h.clock.tick(400);
    h.nav("/settings");
    h.clock.tick(700);
    assert.ok(h.isHidden());
    h.chrome.fire({ rd_enabled: { newValue: false } });
    h.chrome.fire({ rd_enabled: { newValue: true } });
    assert.ok(h.isHidden(), "非 overlay 路由上重新啟用不得重現 overlay");
    h.cleanup();
  });
});

describe("重載既有對話：剝除隱藏人設前綴", () => {
  it("首則使用者訊息帶當下語系人設：剝除後只顯示使用者親寫內容", () => {
    const persona = claudePlatform.personaLocales.zh_TW;
    const h = createHarness({
      beforeLoad: (win, page) => {
        page.addUserMsg(persona + "我的第一問");
        page.addResponse("回覆內容");
        page.addUserMsg("普通第二問");
      },
    });
    h.clock.tick(400);
    assert.deepEqual(
      h.feedTexts(),
      ["我的第一問", "回覆內容", "普通第二問"],
      "人設前綴應剝除；未帶前綴的訊息不得誤剝"
    );
    h.cleanup();
  });

  it("跨語系：對話以英文人設建立、UI 已切回中文，仍應剝除", () => {
    const personaEn = claudePlatform.personaLocales.en;
    const h = createHarness({
      beforeLoad: (win, page) => {
        page.addUserMsg(personaEn + "Dear diary, first entry");
        page.addResponse("Reply");
      },
    });
    h.clock.tick(400);
    assert.deepEqual(
      h.feedTexts(),
      ["Dear diary, first entry", "Reply"],
      "非當下語系的人設前綴也應剝除（使用者可能已切換語言）"
    );
    h.cleanup();
  });

  it("平台把人設中的空白渲染成 NBSP：cleanText 正規化後仍應剝除", () => {
    // 對話平台常把連續空白（或行首空白）序列化成 &nbsp;。人設候選清單已把 NBSP
    // 正規化成一般空白，若 cleanText 沒做同樣正規化，startsWith 就對不上，
    // 隱藏人設指令會整段外洩到日記裡。此測試把兩邊的正規化綁在一起。
    const persona = claudePlatform.personaLocales.zh_TW;
    const personaWithNbsp = persona.replace(/ /g, "\u00A0"); // 一般空白 → NBSP（用逸出序列，字面 NBSP 在編輯器裡看不出來）
    const h = createHarness({
      beforeLoad: (win, page) => {
        page.addUserMsg(personaWithNbsp + "帶 NBSP 的第一問");
        page.addResponse("回覆");
      },
    });
    h.clock.tick(400);
    assert.deepEqual(
      h.feedTexts(),
      ["帶 NBSP 的第一問", "回覆"],
      "NBSP 版本的人設前綴也應剝除（cleanText 與候選清單須做同一套正規化）"
    );
    h.cleanup();
  });
});

describe("trackIfStreaming 換頁競態守門", () => {
  it("追蹤中換對話：400ms 追蹤輪詢應自我取消，不得把新對話 DOM 誤渲染成本回合結果", () => {
    // 時間軸設計：url 監看於 t=0 註冊（700ms 一拍：700/1400/2100）、追蹤輪詢於
    // t=400 起跑（400ms 一拍：800/1200/1600/2000）。在 t=1400（url 監看剛檢查完、
    // URL 未變）之後換頁＋換 DOM，則 t=1600/2000 兩拍追蹤輪詢都落在 url 監看
    // 察覺換頁（t=2100）之前——無守門時 t=2000 stable>=3 會把新對話渲染進 feed。
    const h = createHarness({
      beforeLoad: (win, page) => {
        page.addUserMsg("舊提問");
        page.addStopBtn(); // 載入當下平台仍在生成
      },
    });
    h.page.addResponse("部分");
    h.clock.tick(400); // t=400：renderExisting ＋ trackIfStreaming 起跑
    assert.deepEqual(h.feedTexts(), ["舊提問", "部分"]);
    h.clock.tick(400); // t=800：追蹤一拍（串流中，記下 last）
    h.page.removeStopBtn(); // 串流結束
    h.clock.tick(400); // t=1200：stable=1
    h.clock.tick(200); // t=1400：url 監看檢查（URL 未變，無動作）
    h.nav("/chat/other"); // 使用者從歷史面板切到別的對話
    h.page.clearMessages();
    h.page.addUserMsg("新對話的提問");
    h.page.addResponse("部分"); // 回應文字恰與舊對話相同 → 無守門時 stable 會持續累積
    h.clock.tick(200); // t=1600：守門應察覺路徑已變 → 自我取消
    h.clock.tick(400); // t=2000：無守門時此拍 stable>=3 → 誤渲染新對話
    assert.ok(
      !feedIncludes(h, "新對話的提問"),
      "換頁後、url 監看重鋪之前，追蹤輪詢不得搶先把新對話渲染進 feed"
    );
    assert.deepEqual(h.feedTexts(), ["舊提問", "部分"], "feed 應維持舊對話內容不變");
    h.cleanup();
  });
});

describe("歷史標題 ReDoS 防護", () => {
  it("超長週期性標題：先設掃描長度上限再去重，不卡主執行緒", () => {
    // 去重用的 /^(.{2,}?)\s+\1$/ 帶反向參照＋惰性量詞，對「週期性＋大量空白切點」的
    // 標題呈近二次方回溯：本機實測 15 萬字 ~470ms、30 萬字 ~1.9s；套上 200 字掃描上限
    // 後降到 ~0.03ms。門檻取 500ms——距未設上限的 ~1.9s 仍有約 4 倍餘裕（抓得到退化），
    // 又遠高於守門後的實際耗時，不會因 CI 機器負載或 GC 抖動而偽紅。
    // 計時用 process.hrtime.bigint()（單調時鐘），不受系統時間調整影響；
    // 假時鐘只攔截 setTimeout/setInterval，不影響這裡量到的真實 CPU 耗時。
    const huge = "哈哈 ".repeat(100000).trim();
    const h = createHarness({
      beforeLoad: (win, page) => {
        page.addUserMsg("內容");
        page.addHistoryLink("/chat/big", huge);
      },
    });
    h.clock.tick(400);
    const t0 = process.hrtime.bigint();
    h.click(h.doc.getElementById("rd-bookmark"));
    const elapsed = Number(process.hrtime.bigint() - t0) / 1e6;
    const items = Array.from(h.overlay().querySelectorAll(".rd-hist-item")).map((b) => b.textContent);
    assert.equal(items.length, 1, "超長標題項目仍應顯示");
    assert.ok(items[0].endsWith("…") && items[0].length === 41, "應截為 40 字＋…");
    assert.ok(elapsed < 500, `去重不得發生災難性回溯（實測 ${elapsed.toFixed(1)}ms，應遠低於 500ms）`);
    h.cleanup();
  });

  it("emoji 標題：截斷點落在代理對中間時不得切碎（不出現孤兒 surrogate）", () => {
    // 「💩」是 U+1F4A9，UTF-16 佔 2 個編碼單元。前面刻意墊 1 個 BMP 字元讓後續 emoji
    // 落在奇數位移上——顯示上限 40 才會切在第 20 個 emoji 的正中間；若不墊這個字元，
    // 40 恰好是 emoji 邊界，天真的 slice(0, 40) 也不會出錯，測試就變成假綠。
    // 未修正前 slice(0, 40) 會留下孤兒 high surrogate（瀏覽器渲染成 U+FFFD）。
    const title = "日" + "💩".repeat(25) + "結尾";
    const h = createHarness({
      beforeLoad: (win, page) => {
        page.addUserMsg("內容");
        page.addHistoryLink("/chat/emoji", title);
      },
    });
    h.clock.tick(400);
    h.click(h.doc.getElementById("rd-bookmark"));
    const shown = h.overlay().querySelector(".rd-hist-item").textContent;
    const lone = [...shown].some((ch) => {
      const c = ch.charCodeAt(0);
      return c >= 0xd800 && c <= 0xdfff && ch.length === 1;
    });
    assert.ok(!lone, `截斷後不得留下孤兒 surrogate：${JSON.stringify(shown)}`);
    assert.ok(!shown.includes("�"), "不得出現 U+FFFD 取代字元");
    assert.ok(shown.endsWith("…"), "超長標題仍應以「…」收尾");
    h.cleanup();
  });
});
