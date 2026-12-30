# WORKLOG

## 2026-12-29 — Codex 再審的 5 條意見，版號 0.4.7

5 條都先寫測試、在 0.4.6（`5809852`）的程式上看到紅，確認成立才改：

- **目的地 15 秒沒載好，排隊的字送進上一個對話**：`startIntro()` 等到逾時仍照常送下一則，眼前的輸入框卻可能還是上一個對話的
  （`/chat/a` → `/chat/b` 要 21 秒時，字送進 a）。改成逾時就把排隊的字放回日記輸入框。
  切到另一個既有對話時，不論舊訊息有沒有先消失都會放回；開新對話時，只有舊訊息還在畫面上才會（見已知限制）。
  沒有換頁、只是新對話頁上一則生成超過 15 秒（途中闔上再翻開、接著寫）的，畫面上都是這一頁自己的訊息，逾時後照送，和 0.4.6 一樣。
  逾時那一刻使用者正在選字的，等選完才放回，免得改寫輸入框打斷選字。
- **書封還蓋著就送出看不見的草稿**：平台自動聚焦輸入框時，焦點被移到書封底下的日記輸入框，按 Enter 就把上一頁帶過來的草稿送出。
  改成焦點給書封（按 Enter 是翻開）；書封還在時 `submit()` 也不送，用 Tab 鍵走到輸入框也一樣。
- **只差符號的句子當成同一句**：`sameText()` 原本只比文字與數字，`1+2` 和 `1-2` 會被當成同一句，送出別的草稿，或把平台已收下的又放回來。
  改成列出認得的格式整理（程式碼圍欄、分隔線、連結、引言／清單／標題／待辦、成對的粗體等記號、箭頭與引號等排版符號），
  每一種可能做、可能沒做，各種組合都比；其他符號都算內容。
  取捨：沒列到的整理（例如表格、自動連結的 `<>`），原本只差符號時認得，現在要靠「剛寫入後的樣子」認；晚一點才整理的就不送、還給使用者（再按一次也一樣，要改寫法才送得出去），
  按過送出鍵才整理、平台又沒收下的則還不回來。每一種整理是整段一起做或不做（引言、清單、標題、待辦算同一種），巢狀的記號（`**粗 *斜* 體**`）、超過 200 字的粗體也算沒列到。
  成對記號的內文限長 200 字、重複的組合只比一次：貼上很長的一行、又有很多不成對的 `_`、`*` 時（例如單行 JSON），
  沒有這兩樣會讓整個分頁卡住好幾秒。限長有測試守著；去重只量過時間（單獨呼叫時多數長字串快 4 倍以上），沒有測試。
- **闔上日記後每 0.1 秒一直檢查平台收下了沒**：Enter 沒被理會、或按了送出鍵平台卻沒收時，闔上後檢查不會停，擴充失效後也是。
  改成只在回合進行中每 0.1 秒看一次；闔上後由原本就在跑的網址監看（0.7 秒一次，擴充失效就停）順便看，翻開後字仍會放回，
  闔上期間平台才收下的也仍認得（例外見已知限制）。兩次查看之間輸入框可能已經換掉（例如新對話的第一則送出後平台轉址），
  看不出它清空過，所以改成頁面上的訊息整理過格式也認得是同一句（原本要逐字相同）。不能只看頁面多出訊息：可能是換到了別的對話。
  按下送出鍵不到 3 秒就闔上、平台又沒收的不會放回，字留在平台的輸入框，0.4.6 也一樣。
- **上面這些修正自己帶出來的問題**（推送前 Codex 複審第一版找到 4 個，再獨立審查找到其中 2 個沒修完，都先寫測試看到紅才改）：
  - 在既有對話按 Enter 沒被收下，切到別的對話、那裡剛好有一句只差格式記號的（寫「- 牛奶」、那裡有「牛奶」），被當成已送出而丟字。
    改成使用者點連結切走、或已經不在寫的那個網址時，不認整理過格式的，只認頁面上的訊息以這句原文結尾（和 0.4.6 一樣）。
    在已經有訊息的對話裡寫的（含 ChatGPT 專案、GPT 裡的；之後還會轉址的新對話頁、無痕對話、暫時路徑除外），每一句都記下寫在哪個網址，歸還前自己比：
    擴充已失效、或換過去馬上重新整理時，網址監看看不到換頁；從專案裡的對話換到一般對話，看起來又和平台轉址一樣。
  - Enter 後「0.5 秒內清空就是收下」的時限，因為網址監看也會順便看一次，被延長到將近 0.6 秒。改成第 5 次看完就截止。
  - 闔上日記後使用者自己在平台把那一句送出、0.7 秒內重新整理，已送出的字又存成草稿。改成整頁離開前再看一次。
    新對話的第一則例外（見已知限制 (c)）：平台轉址後網址已經不同，不拿眼前的頁面判斷。
  - 整串都是記號時（寫 `***`、舊草稿 `*`）被當成斜體的 `*`。改成成對記號裡面要有其他字才算格式。
    行內程式碼另列一條，裡面可以只有記號（`` `*` ``），不然「正則的 `` `*` `` 是什麼」被平台整理過就認不得；
    很長一串連續的反引號只從開頭找一次，否則 5 萬個要好幾秒。
- **回合結束後還抓著上一個對話的節點**：`current` 留到下一則才換掉，連帶抓著送出前的使用者訊息與平台輸入框。改成回合結束或放棄時就清掉。
  測試用 `WeakRef` 加強制回收，看平台換掉畫面後，舊訊息的節點能不能被回收。

**已知限制**：

- 等到逾時、字放回輸入框之後，使用者若在平台換好畫面之前又按一次 Enter（或等到這時才第一次寫），仍會送進上一個對話。平台一直沿用同樣的節點時，
  看起來和「還沒換好」一模一樣，一律不送的話那種情形會永遠送不出去，所以沒有擋。
- 開新對話時，平台若先清掉舊訊息、過一陣子才換輸入框，這段時間寫的字會送進上一個對話（0.4.6 也一樣）。空白的新對話頁看不出
  輸入框換了沒；三個平台會不會這樣換，沒有查證。
- 這次改動新增的：無痕對話聊過後平台改了網址參數，這時寫的字 15 秒後放回輸入框，要再按一次 Enter（0.4.6 是 15 秒後自動送出）。
  舊訊息記在改之前的網址名下，看起來和「換了頁、畫面還沒換好」一樣。平台會不會這樣改參數，沒有查證。
  切到別的對話等到逾時、又回到原來那個時也一樣：逾時當下畫面上的訊息已經改記成那個對話的。
  其他「網址換了、畫面還是同一個對話」的（例如 ChatGPT 的 GPT／專案頁送出第一則後轉址、把對話移進專案），以及既有對話頁認不出任何訊息的
  （例如平台改版），也是 15 秒後放回、要再按一次。
- 這次改動新增的：還沒看出平台收下就闔上日記，之後 (a) 平台收下後約 0.7 秒內又切到別的對話（例如用快速鍵；點連結的會先看一次，不算，但新對話第一則剛轉址時點連結也來不及看；畫面上的字被改成認不得的樣子時，
  平台換掉輸入框也算），或 (b) 擴充在平台收下之前失效，或 (c) 新對話第一則按了送出鍵沒被收下、闔上後使用者自己在平台送出，
  轉址後 0.7 秒內又重新整理（0.4.6 只有送出與轉址幾乎同時才會），翻開後已送出的那句可能再出現在日記輸入框，再按一次 Enter 就會送兩次。0.4.6 每 0.1 秒看一次，
  同樣的 jsdom 情境都認得。
- 按 Enter 沒被收下，切到別的對話、那裡剛好有一則訊息以這句結尾，會被當成已送出、文字不放回（0.4.6 也一樣）。寫「好」「繼續」這種短句最容易碰到；
  平台會在訊息前面加標籤（例如「You said:」），所以只能比結尾。
  這次改動新增的，只差格式記號也會當成已送出的情形：那一句沒有帶人設（只有新對話的第一則會帶），而且
  (a) 寫在還沒有訊息的 GPT 或專案頁、新對話頁（含聊了還沒轉址的、一直停在這裡的無痕對話）、或 ChatGPT 的暫時路徑，之後不經連結（例如快速鍵）換過去、
  換到專案或 GPT 裡的對話、擴充已失效、或換過去馬上重新整理（看起來都和平台轉址一樣）；
  或 (b) 沒有換頁，但平台把整串訊息重新放上來，裡面剛好有這樣一句（一字不差的話 0.4.6 也會）。

**驗證**：`npm test` 513 條全過（0.4.6 是 438 條），新增的 75 條裡 30 條在 0.4.6 的程式上是紅的，另外 45 條守的是原本就對、這次容易改壞的行為；lint 通過。
突變登錄從 204 條增為 242 條，最後的程式全部重跑一輪，242 條都轉紅。
repo 裡沒有收先前用的隨機模擬腳本，這次另寫一支（沒有收進 repo），拿同樣的種子比較修改前後：
- 有平台拒收、也有 21 秒才換好畫面的（種子 0–2999）：丟字 215 組對 204 組、送錯 75 組對 46 組。只有修改後才出現的有 1 組（丟字）：
  逾時放回後又按一次 Enter，平台沒理會、又剛好在 0.5 秒內換好畫面清空輸入框，被當成已送出。
- 沒有拒收、有 21 秒的（30000–31999）：丟字都是 0、送錯 101 組對 75 組，沒有只在修改後才出現的。
- 有拒收、最慢 5 秒換好的（10000–12499）：丟字都是 158 組、送錯都是 25 組；兩樣都沒有的（20000–21999）：丟字都是 0、送錯都是 40 組。
  這兩批只有 2 組不同，都是修改後變好（重複送出各少 1 組）。
  這支模擬比 0.4.6 那次粗略：平台一拒收就切走或闔上（3 秒內分不出來，見 0.4.6 的說明）算丟字，在沒有訊息的頁面之間切換也算送錯，
  所以數字不能和那次相比，只看前後差異；剩下的每一組沒有逐一查原因。
都是 jsdom 測試與模擬，沒有在三個平台上實機驗證。

## 2026-12-22 — 修三站日記都顯示不出回覆（Chrome 159 innerText＋ChatGPT 改版）

**症狀**（Claude in Chrome 三站實測，Chrome 159）：三站「寫字→送出」都成功、AI 也照人設回覆，
但日記都卡在「墨水正在紙頁上凝聚……」後逾時（no_echo）；ChatGPT 首訊轉到 `/c/<id>` 後顯示 load_fail。

**根因 1（三站共通）**：`cleanText` 把 clone 掛進 `visibility:hidden` 的 `#rd-text-holder` 再取 `innerText`。
innerText 依規範略過 visibility 非 visible 的文字，Chrome 159 實測連 `<div style="visibility:hidden"><p>abc</p></div>`
都取出空字串 → 每則回覆都被當成空的。改為移出畫面＋`opacity:0; pointer-events:none`＋`aria-hidden`；
同一則回覆在頁面上實測：hidden 版 0 字、新版 249 字。

**根因 2（ChatGPT）**：chatgpt.com 已無 `data-message-author-role`，改用
`data-transcript-key="user-message-…"`／`"assistant-message-N"`。selectors 補上新屬性、舊的留作 fallback。

**測試**：jsdom 沒有 innerText，harness 的近似版原本不管 visibility，所以這個 bug 測試抓不到。
harness 改成略過 visibility:hidden 文字（最近一個有明確 visibility 的祖先決定）：換回舊 content.js
有 20 項轉紅、新版全綠。新增 chatgpt 新 DOM 的 selector 測試 2 條（舊 selectors 下轉紅）。

**換載修正版複測（同日）再找到三個問題，一併修正：**

- **ChatGPT 中文介面停止鍵**：aria-label 是「停止」、沒有 data-testid，原 selector 只認 `Stop` → 偵測不到串流。
  三站 stopBtn 都補 `aria-label*="停止"`；claude 另補實測的 `data-testid="chat-input-stop"`。
- **ChatGPT 首訊轉址經過暫時路徑**：實測 `/` →（約 1.6 秒）`/c/local-chatgpt%3A<uuid>` →（約 5.6 秒）`/c/<id>`。
  暫時路徑不被 `isExistingConversationPath` 認得，busy 中的首訊轉址保護失效，日記被清空、回覆遺失。
  平台檔新增選用的 `isPendingConversationPath`（目前只有 chatgpt 宣告），content.js 把「進入／離開暫時路徑」
  都視為同一回合。harness 新增 `patchPlatforms` 選項，以 claude 夾具模擬兩段跳轉。
- **開場白重複兩行**（Gemini 開頁、claude 按翻回後都重現）：書封還沒翻開時，換頁監看或翻回按鈕就先呼叫
  `startIntro`，翻開書封又呼叫一次。`startIntro` 開頭改為「書封還在就不動作」，交給 openBook。

- **ChatGPT 助理訊息 key 會變**（12-23 再測）：外層 `data-transcript-key` 從前一天的 `assistant-message-0`
  變成 `assistant-item`，selector 又對不到。改以兩次都存在的內層 `data-chatgpt-assistant-response` 為主，
  外層 key 只比對 `assistant-`／`user-` 前綴；巢狀命中由 content.js 的 outermost() 去重。

- **Claude 回覆尾端多出時間戳**（12-23）：回覆元素內含訊息工具列 `data-testid="message-actions"`，
  其中 `<time>` 印出「just now」「4 hours ago」，跟著寫進日記。claude noise 補上工具列與 `time`。

**人設只在新對話前置**（owner 12-23 裁決 B）：原本頁面重新載入或換對話後，下一則訊息會再前置一次人設
（`personaSent` 每次載入重置，v0.3.1 起如此），原平台的既有對話因此累積重複人設。改為目前路徑是既有對話
（或暫時對話路徑）就不前置；三站新對話路徑（/new、/、/app）皆確認不被誤判為既有對話。

**版號規則**（owner 12-23）：每次修改都改版號（本 PR 0.4.0 → 0.4.1 → 0.4.2）。`package-extension.sh`
打包時在 ZIP 內的 manifest 寫入 `version_name`＝「版號 (commit)」，工作區不乾淨加 `-dirty`；
Chrome 的 `version` 只收純數字，commit 只能放 version_name。repo 裡的 manifest 不含 version_name。

**12-23 22:20 實機驗收（v0.4.2 (fe35e57)）**：Claude 既有對話追加一則，新訊息不前置人設（使用者訊息 3 則、含人設仍 2 則）；
新對話第一則前置人設恰一次；回覆尾端不再有時間戳。同輪發現：Claude 開延伸思考／工具時，回覆開頭有
`data-testid="TurnStatus"` 狀態列（「Working out the solstice date in Taipei time.」）被寫進日記，
加進 Claude noise（測試先紅後綠），版號 0.4.3。

**12-23 獨立審查（子代理，Codex 額度用完代替）後的修正，版號 0.4.4**：
- 翻書動畫（900ms）期間換網址：resetState 只清計時器，書封停在透明 rd-open 狀態不移除、仍吃點擊，
  開場白又被書封守門擋下 → 空白頁。改為 resetState 遇到動畫中就直接完成翻開（移除書封）。
- 原「暫時路徑」測試只守到「來源是暫時路徑」那半段；ChatGPT 實際靠的是「目的地是暫時路徑」那半段，
  拿掉它全套照樣綠。補上目的地測試與暫時路徑上送出不前置人設的測試，兩條突變都登錄。
- 第一則寫入失敗（insertText 回 false）時 personaSent 已先設為 true，重送不帶人設、對話建立後也補不上
  → 改成寫入成功才標記。harness 新增 execCommand: "failOnce"。
- ChatGPT response 拿掉外層 data-transcript-key 前綴（outermost() 會留外層，外層若有非回覆項目會被寫進日記）；
  12-23 實機量過外層與內層文字目前一致，屬預防。
- Claude 停止鍵拿掉「停止」子字串比對（中文字樣沒實機確認過，常駐的「停止錄音」類按鈕會讓回覆一直判為串流中）。
- 未處理：ChatGPT 的 GPT／專案對話路徑（審查者推測是 /g/…/c/<id>，未查證）不符合 /c/ 開頭的判斷，
  首訊轉址保護與人設 B 都照顧不到；先列已知問題。
**12-24 再一輪審查（子代理）後的修正**：
- ChatGPT、Gemini 的中文停止鍵原本用「停止」子字串比對，和上面 Claude 那條是同一個問題；兩站的字樣有實測
  （「停止」「停止回覆」），改成整個 aria-label 相等，「停止朗讀」之類的按鈕不再被當成串流中。
- 上面「換回舊 content.js 有 20 項轉紅」原寫「10 多項」，照 `269f22e` 的檔案重跑是 168 項裡 20 項失敗，更正。
- 未處理：第一則寫進輸入框但沒送出去（送出鍵一直不能按、Enter 後備也無效）時 personaSent 已是 true，下一則不帶人設
  （重新整理可救回）。試過「等不到任何回覆就重設」，但訊息其實已送出、只是 36 秒內沒偵測到回覆而網址又沒變時，
  下一則會重複前置人設，已還原；要分得出「沒送出」得看輸入框裡的字還在不在，留待實機確認。
- 未處理：停在暫時路徑且忙碌中點進另一個舊對話，會被當成同一回合（「在 / 忙碌中點舊對話」本來就有同樣的洞）；
  GPT／專案對話路徑仍照上面列為已知問題，網址形式沒有實機確認前不改。
**12-26 版號 0.4.5**：12-24 那輪改了 ChatGPT、Gemini 的停止鍵比對，版號卻停在 0.4.4，和 12-23 的 0.4.4 分不出來；補進版號並在商店版本表加一列。程式沒有再改。
**12-27 Codex 與 Gemini 意見，版號 0.4.6**：
- 回合進行中（`/` 或 ChatGPT 暫時路徑）從日記的歷史面板點別的對話：首訊轉址保護只看網址，會當成同一回合，
  舊對話的最後一則被當成本回合回覆，排隊中的訊息接著送進那個對話。改成點歷史面板時記下目標路徑，網址真的變成
  目標才放棄本回合與佇列；平台沒換頁、或自己改網址，本回合照常。上面 12-24 列為未處理的「點進另一個舊對話」，
  從歷史面板點的這條路已修；瀏覽器上一頁／下一頁也用 `popstate` 事件認出來（平台自動轉址走 `pushState`，不會有）。
- 網址監看每 700ms 才看一次，剛切走的空檔裡，送出重試會去按新對話的送出鍵（那裡有草稿就會送出）、排隊訊息會寫進
  新對話、剛寫的訊息會跟著舊佇列被清掉。監看的內容抽成 `checkUrl()`，寫新訊息、按送出鍵、回合收尾之前都先呼叫一次；
  若這時已離開對話頁就不送；還沒開始送的，文字留在輸入框。
  （前幾版是在各處分別判斷，獨立審查每輪都找到漏掉的時間點，才改成這樣。）
- 修正版再給 Codex 複審，又找到 5 條，前四條同一個原因：平台先換網址、過一陣子才換掉畫面，這段空檔裡眼前的輸入框、
  送出鍵、訊息都還是上一個對話的。改成目的地鋪好之前寫的訊息先排隊，鋪好才送；還沒送出就又切到
  別的對話、離開對話頁、闔上或停用日記，就不送，文字放回輸入框（排在上一回合後面的訊息也一樣，原本會無聲消失）。目的地遲遲沒有訊息時最久等約 15 秒，與原本的載入逾時相同。第五條是離開對話後舊節點一直被記著，
  改成每次網址監看都整批重記，不在頁面上的就放掉。
  （這批修正的第一版另外弄壞三件事，獨立審查找到後補上：在平台上聊了第一則才翻回，日記會空白約 15 秒；經過 /settings
  再到別的對話，前一個對話會留在畫面上；載入中寫的訊息，闔上日記就不見。）
- 從平台自己的側邊欄（不經日記的歷史面板）點既有對話，也用同一個 `click` 監聽記下目標。原本閒置的新對話頁上已有訊息時
  （例如網址不變的臨時對話），會被當成首訊轉址，前一段對話鋪進既有對話。用鍵盤快捷鍵切換的仍認不出來，列為已知限制。
- 排隊的訊息送出失敗、或切走後 700ms 內就按 Enter，也一樣放回輸入框；放回好幾句時輸入框跟著長高
  （高度補算框線的 1px，不然在會一直顯示捲軸的環境裡，空白輸入框旁也有捲軸）。
- 擴充更新後沒有重新整理的分頁，闔上再翻回後寫的訊息會一直排隊、不送出。這種分頁收不到回覆，
  回合原本也不會收尾，第二句起無聲消失。這種分頁也認不出換頁，照送可能送進別的對話。改成擴充失效後一律不送，
  提示重新整理（新字串 `stale_tab`），文字留在輸入框。
- 逐字寫上去的回合沒有記進 `lastRenderedNodes`，平台若先換網址、過幾秒才換訊息，會把前一段對話鋪在新對話底下且不會
  更正。改成網址監看時（與點歷史面板時）記下眼前的訊息節點，並記住各節點屬於哪個對話、當時的文字：切走又切回來、或平台沿用節點
  只換文字，都不必等到約 15 秒的過期放行。原本在闔上、停用、離開對話頁時清空紀錄的四處程式因此沒有作用，已刪掉。
  真實平台會慢多久沒有量過。
- 載入時對話還在串流、期間又寫了一句：串流結束的重鋪會蓋掉浮現中的回覆，回合沒有收尾，之後寫的每一句都不會送出。
  這是原本就有的洞（回覆較長時才會遇到）。生成中按不到送出鍵時，那句話還會從日記與輸入框一起消失；按得到時，同一則回覆會
  寫兩次。改成等平台寫完、重鋪好才送。三站生成中能不能按送出鍵沒有實機查證。
- 已知限制（真實平台會不會遇到沒有查證）：停在暫時路徑時，從面板點同一個對話的正式網址，日記會空白約 15 秒才
  鋪上；點擊當下頁面還沒有任何訊息節點、之後舊對話的訊息才冒出來，仍會鋪進新對話；新對話頁上已有訊息時，用平台的
  鍵盤快捷鍵（或不是 `<a>` 連結的按鈕）切到既有對話、平台又晚幾秒才換畫面，前一段對話會鋪進去。
- `cleanText` 會沿用頁面上殘留的同 id 容器：舊版留下的是 `visibility:hidden`，取出來又是空字串。改成先移除再新建
  （跟 `buildOverlay` 處理殘留 overlay 的做法一致）。這是預防性處理，沒有觀察到實際發生過。
- 平台若對訊息用 `content-visibility:auto`，剛放進取字容器的複本還沒被判定可見，`innerText` 是空字串，整則訊息會
  消失。離線 headless Chromium 對照：修正前三則訊息全部空白，修正後完整。三站目前有沒有用這個樣式沒有查證。
- 闔上或停用日記期間換到新對話，翻回後的第一則沒有前置人設；裁決 B 之後連重新整理都補不回來。改成闔上期間換頁也重設；
  翻回按鈕與 popup 重新啟用時也先檢查網址，換頁後立刻翻回也算數。
- 對話路徑判斷抽成 `isConversationPath` 共用（Gemini 指出兩處重複）。
- `content-spa` 新增 241 條測試；其中 160 條在 `43e636a` 的程式上是紅的，另外 81 條守的是原本就對、這次修改途中容易弄壞的行為
  （例如平台沒換頁、平台自己改網址、已經寫進平台輸入框的訊息，闔上日記仍照樣送出）。突變登錄加 164 條、刪 7 條，現共 204 條。
- 突變登錄變多後，全部跑一輪要半小時以上，超過 CI 的 15 分鐘上限；改成分 4 份平行跑（`node scripts/mutation-check.js 1/4`）。
- 測試裡「等到送出為止」的迴圈原本沒有上限：程式退步到送不出去時，測試不會轉紅，只會一直跑到 CI 逾時（完整突變第 48 條實際卡住）。改成等不到就失敗。
- 「現在能不能送」原本由兩個旗標各自開關，漏關一處就永遠送不出去。收斂成一個 `phase`（`idle`／`loading`／`turn`）、
  兩個出口（`settle` 送下一則、`giveBack` 放回輸入框）。行為不變：模擬平台跑 1000 組隨機操作，改寫前後的畫面文字與送出紀錄完全相同。
- 這套模擬也找到還會丟字、送錯的路徑，都改成走「放回輸入框」：已寫進平台輸入框、還沒按到送出鍵就切走、闔上再翻開、或平台換掉
  輸入框（記在 `unsent`，下一則能送之前一定先收回）；平台輸入框比訊息晚出現而送不出去（原本字只留在畫面上，換頁就沒了）；
  改用 Enter 送出而平台沒收下（看輸入框清空了沒；過了約 0.5 秒才清空、或剛從空白頁來到新對話頁時，分不出是不是平台換上新內容，頁面上還要多出
  使用者的訊息才算收下）。沒送出去的那一則若帶了人設，
  下一則會重新帶（12-24 列為未處理的那條）。平台換上有舊草稿的輸入框時也不再去按送出鍵。另外，剛出現的訊息還沒記下就開新對話，會把下一句送回上一個對話；
  新對話頁第一則還在生成時闔上再翻開，第二句按不到送出鍵就遺失。
- 「平台自己改網址，不算切走」原本涵蓋所有還沒成為對話的頁面，排隊的字會被帶到 GPT、專案頁送出；改成只有新對話頁之間
  （`/` 與 `/new`）、而且參數相同才算。在 ChatGPT 的 GPT 對話之間切換，也不再把剛換好的訊息當成舊的而空等 15 秒。
- 同一組種子 0–699 在主線、`43e636a`、修正前、修正後，字不見的組數是 277、125、9、0，送錯對話是 65、77、1、0；修正後再換 1300 組沒用過的種子（700–1999），兩者也都是 0。
  模擬後來加上只能用 Enter 送出、送出鍵暫時按不到、專案頁、只改參數、`/` 轉 `/new`，以及 ChatGPT 的 GPT 頁與暫時路徑，
  Claude、ChatGPT 各 2000 組（種子 0–1999）修正後也都是 0。
  模擬的是平台行為的假設（換畫面的快慢、草稿、送出鍵何時能按），不是真實平台。
- 之後的獨立審查再找到三條模擬沒走到的：平台沿用同一個輸入框、只把內容換成舊草稿時仍按下送出鍵，改成按之前核對內容（要整句相同，只是包含這一句的舊草稿也不送）
  （編輯器自動整理格式後的樣子也算自己寫的）；無痕、臨時對話整段都停在新對話頁、只差參數，從那裡開新對話沒被當成切走，
  排隊的字送進新對話，或趕在畫面換好前送進舊的；失效分頁翻開時，已寫進平台輸入框的那一則沒收回。模擬另加一套，涵蓋沿用輸入框
  與無痕對話，又找到兩個問題，也改了：換頁時清空輸入框被誤認成已送出（丟字）；舊的無痕訊息被當成新對話頁自己的
  （送進舊的無痕對話）。修正後 2000 組沒有丟字；送錯的 7 組裡有 6 組是兩邊都空白、平台換網址 3 秒後才換畫面（見已知限制），另 1 組是不到 1 秒內連換三次網址、而且沒有經過滑鼠點擊。
  再加一套「按 Enter 後先清空輸入框、訊息晚一點才出現」的平台，2000 組也沒有丟字，但有 97 組會把已送出的字
  放回輸入框（見已知限制）。無痕頁的網址形式（`/new?incognito`、`/?temporary-chat=true`）是憑一般認知，沒有實機查證。
- 生成中又寫一句就按「翻開新的一頁」（或歷史對話的連結已經消失），整頁重新載入會把排隊的字和輸入框裡的草稿都弄丟。
  這是原本就有的洞，常見流程就會遇到。改成離開那一刻把字存進 `sessionStorage`，同一個分頁下次打開日記時放回輸入框後刪除；平台自己整頁載入、使用者重新整理也一樣。
  隱私說明已補上這一點。
- 送出後焦點一直留在被日記蓋住的平台輸入框，接著寫的字打進看不見的地方，下一次送出時被蓋掉；輪到排隊的那句時還會
  混進正在寫的字、打斷輸入法選字。這也是原本就有的洞，回覆期間接著寫就會遇到。日記出現前平台就聚焦自己的輸入框時，
  開場白寫完前打的字也會不見。改成日記一出現就拿焦點，寫進平台後與平台自己拿走時都馬上還給日記輸入框，
  排隊的那句等選完字才送；改用 Enter 送出時再短暫借一次焦點，免得只在有焦點時才收 Enter 的平台送不出去。這一條和上一條都用離線的 Chromium（自製的平台頁面）對照過修改前後；三站實機沒有驗證。
- ChatGPT、Gemini 的英文停止鍵也改成整個 aria-label 相等（12-24 只改了中文）。子字串 `Stop` 會對到標題含 Stop 的對話選單鈕，
  而這支 PR 讓「生成中」會擋住送出，於是訊息一直排隊送不出去。英文字樣沒有實機確認，先列 Stop、Stop response、
  Stop generating、Stop streaming；漏列的後果是認不出還在生成，回覆可能提早收尾、排隊的那句送不出去而放回輸入框。
- 正文以「You said」「Claude said」開頭時，日記會少掉那幾個字（原本就有，只影響顯示）。改成後面接冒號或換行才當成平台標籤。
- 按下送出鍵就當成已送出，平台沒收（例如用量上限、離線）時那句只剩一行畫面，下一句又把平台輸入框裡的蓋掉（原本就有）。
  改成 3 秒後起一路看到回合結束（不到 3 秒就回完時，例如只回一句錯誤，收尾前看一次）：那句還原封不動留在平台輸入框、頁面上也沒有新訊息，就在等不到回覆或切走時還給使用者（用換網址之前的畫面判斷，換過之後看不準）。
  按送出鍵與改用 Enter 兩條路都適用。3 秒內切走或闔上分不出來，仍當成已送出；平台先顯示訊息、使用者離開後才失敗的，或失敗前同一對話的網址參數剛好變了的，也還不回來。
  「平台先收下、事後才失敗並把字放回」是假設，沒有在三站查證，列入實測清單。
- 另外用一套會整頁離開、按上一頁、平台拒收或事後失敗、選字、搶焦點的隨機操作，拿同一批種子（6000 組）比較主線與這個分支：
  丟字 1211 組對 38 組、送錯對話 91 組對 0 組、送出舊草稿 6 組對 0 組，重複送出兩邊都是 0。那 38 組的每一句在主線同樣會丟：34 組是使用者離開或闔上時
  平台還顯示已送出、之後才失敗；1 組是平台沒收下、3 秒內就切走；2 組是失敗前同一對話的網址參數剛好變了；1 組是書封還沒翻開就寫字（真人做不到）。
  只有這個分支才出現的有 1 組：剛轉到 ChatGPT 的暫時網址就重新整理，模擬假設那裡會變成空白對話，下一句沒有帶人設（既有對話不再前置人設的結果，不丟字）。
  只留寫字、拒收、離開、上一頁四種操作再跑 2000 組，這個分支 0 組出事。過程中另外修掉：還給使用者的字在按上一頁還原後又還一次
  （這次修改途中帶進來的）；擴充剛失效就切走時，拿目的地的畫面判斷成已送出（原本就有）。
- 平台編輯器若把剛寫進去的字又改回原樣，日記照樣按送出鍵：那句不見，輸入框裡有舊草稿時還會把草稿送出去（原本就有）。
  改成輸入框是空的、或還是寫之前的樣子就不送，最多等 0.5 秒，仍沒寫進去就在等不到回覆或切走時還給使用者。
  平台會把清單、連結、程式碼圍欄、箭頭等記號整理成別的樣子，所以只比文字與數字；認不出的（例如 (c) 變成 ©），看是不是上次寫入這一句之後的樣子。
  按下之後判斷平台沒收下，也用同一套比對。
  還有三種情形顧不到：認不出、又晚一點才整理的，這一句送不出去（會還給使用者），若已按過送出鍵、平台又沒收下就還不回來；平台沒收下後自己清空輸入框，也還不回來；
  寫入當下平台換成原本不在輸入框裡的另一份草稿，會被當成整理過的這一句送出。三站會不會這樣改回去、晚一點才整理，都沒有查證。
- ChatGPT 的送出鍵用子字串 `Send` 比對，側邊欄有標題含 Send 的對話時會按到那顆選單鈕（原本就有）；改成整個字串相等。
  Gemini 送出鍵的位置若換成字樣沒列到的停止鍵，會被當成送出鍵按下去、中斷回覆；改成那個位置含 Stop、停止的一律算停止鍵。
- 已知限制（可能送錯）：在兩個都沒有訊息的頁面之間切換（新對話、無痕、專案頁），平台換了網址、幾秒後才換畫面，這段時間寫的字
  會送進前一頁；兩頁看起來一樣，分不出換好了沒。
- 已知限制（已送出的字又回到輸入框，再按一次 Enter 就會送兩次）：只能用 Enter 送出、而且訊息晚一點才出現的平台，若送出前後
  約 1 秒內剛好換了網址、在清空輸入框後 0.1 秒內闔上或翻開，或平台超過約 0.5 秒才清空而訊息出現前就切走。這時看不出送成功了沒，寧可放回也不丟掉。
  平台若在送出後約 1.5 秒內就寫完整則回覆，使用者的訊息卻更晚才出現、輸入框也更晚才清空，結果也一樣。
- 已知限制（不丟字、不送錯）：第一則轉址後 0.7 秒內就開新對話，下一句要等前一回合逾時（最久約 66 秒）才送，而且不帶人設；
  擴充失效的分頁換頁後，畫面停在舊對話；上一則的回覆還沒出現就闔上再翻開（或切走再回來）又寫下一句，日記只補上新的那一則回覆，
  重新整理才看得到全部；只能用 Enter 送出的平台，若稍後才收下、同時換掉輸入框、又把清單符號渲染掉，已送出的那句會再放回輸入框。
  除了上面註明的離線 Chromium 對照，都是 jsdom 測試，沒有在三個平台上實機驗證。
**偶發未重現**：Gemini 新對話第一則曾只浮現前 7 字（完整 60 字），同條件再測一次正常，原因未確定。

新增測試都先確認在舊程式碼下轉紅。版號 0.4.0 → **0.4.1**（0.4.0 未上架，但已做過一份壞的朋友測試包，
改版號以便區分）。

## 2026-08-09 — CI 加上突變驗證 job

PR #4 留下的 follow-up：CI 只跑 lint + test，不跑 `npm run test:mutation`，
突變登錄的 `find` 字串會隨重構默默失效——PR #4 的 review loop 中就實際發生兩次
（重構 `content.js` 後 `find` 對不上，`process.exit(2)`，都是本機跑才發現）。

新增 `mutation` job。**刻意獨立成 job、不併進 `build`**：

1. `build` 會先跑 `npm run fix`（`eslint --fix`），那會改動工作樹；而 `mutation-check.js`
   要求 `content.js` 在 git 工作樹中乾淨（它靠 `git checkout` 還原每隻突變），
   同 job 執行會直接卡在前置檢查。
2. 與 `build` 平行跑，不拖長 lint/test 這個快速訊號的回饋時間。

### 附帶修好一個長期空轉的 CI step

CodeRabbit 在本 PR 抓到：workflow 寫 `npm run lint:fix --if-present`，但 PR #2 已把該腳本
改名為 `fix`，`--if-present` 又把「腳本不存在」靜默吞掉——**那個 auto-fix step 在 main 上
長期空轉**。這同時打穿了上面理由 1 原本的寫法（工作樹其實沒被弄髒），故一併修正
（owner 裁決：修回 `npm run fix`，而非刪除該 step）。

已知取捨：修好後可自動修復的 lint 問題不會再讓 CI 轉紅（先 `--fix` 再 `lint`，
修復不會被 commit，只影響該次 run）。這是恢復該 step 的原始意圖，屬刻意行為。

教訓：`--if-present` 會把腳本改名的斷裂變成靜默 no-op。`lint` / `test` 兩步目前也帶著
`--if-present`，同類風險仍在（本 PR 未擴張 scope 處理，待後續決定）。

其他決定：

- `timeout-minutes: 15`：本機實測約 85 秒（39 隻突變 × 逐次跑 SPA 測試檔），
  上限留寬裕但擋得住失控。
- 不套用 `build` 那組 `hashFiles('package.json')` 條件——那是通用模板的防禦，
  而本 job 的存在意義就是跑 npm script，沒有 `package.json` 時本來就該紅、
  不該靜默跳過。
- action SHA pin 與註解慣例沿用 `build`（寫確切版本，非浮動 `v4`）。

## 2026-07-17 — PR#2 合併後 worktree 稽核：補回四項遺落加固

PR #2 合併後清理本機時，發現兩個 fix-loop 舊 worktree 有未提交改動；逐項與 main 比對後，兩項已被後續輪次以不同解法涵蓋（SPA 自轉場改用 `wasNonConvo && busy` 判斷、lint:fix 遮蔽改 package.json 改名 `fix`），四項真的遺落，本分支補回：

1. **重載既有對話剝除隱藏人設前綴**：送出時前置的人設指令被平台原樣存下，重載後會像使用者親寫。適配 personaLocales 架構——比對「本平台所有語系」（對話建立後可能已切換語言），正規化（nbsp、trim）與 cleanText 輸出一致。
2. **trackIfStreaming 換頁競態守門**：記住 `trackedPath`，400ms 追蹤輪詢在 700ms url 監看察覺換頁前若讀到新對話 live DOM，自我取消不渲染。
3. **歷史標題 ReDoS 防護**：去重 regex `/^(.{2,}?)\s+\1$/` 對週期性＋多空白切點標題近二次方回溯（30 萬字實測破秒）；去重前先 200 字上限（標題本就截 40 字，不影響顯示）。
4. **CI 供應鏈防禦**：`permissions: contents: read` 最小權限＋actions 以 commit SHA 釘選（SHA 經 gh api 對官方 v4 tag 重新驗證）。

測試 164 全過（+4：雙語系剝除、競態時間軸、ReDoS 計時門檻）；突變驗證 37/37 killed（+3 條登錄）。

### 2026-08-09 — 本機 Gemini-grade review 收斂（PR #4）

推 PR 前依 `.gemini/styleguide.md` 逐條自審，四項加固的**行為不變**，收斂如下：

- **門檻常數化**（§2 不要硬編碼）：歷史標題的 `200` / `40` 抽成
  `HISTORY_TITLE_SCAN_MAX` / `HISTORY_TITLE_MAX`，去重 regex 抽成 `DUP_TITLE_RE`，
  並在宣告處註明 `SCAN_MAX >= MAX` 的不變式。
- **型別防禦去重複**（§1 DRY、§5 型別防禦）：`personaLocales` 的物件檢查抽成
  `personaLocaleMap()`，`getPersona()` 與 `PERSONA_PREFIXES` 共用同一份判斷；
  候選清單改為只收字串、去重（`persona` 後備字串多半就等於 `personaLocales.zh_TW`）
  並由長到短排序，避免日後某語系人設恰為另一語系前綴時短者先命中而留下殘字。
- **SHA pin 註解寫確切版本**（§8 供應鏈）：`# v4` 改為 `# v4.3.1`（checkout）與
  `# v4.4.0`（setup-node）。兩個 SHA 以 `git ls-remote --tags` 對官方 repo 重新核對
  屬實；浮動的 `v4` 註解看不出實際釘在哪一版，Dependabot / Renovate 也靠它判斷升版。
- **計時斷言去 flake**（§9 測試）：ReDoS 測試改用 `process.hrtime.bigint()` 單調時鐘，
  門檻由 150ms 放寬到 500ms。實測未設上限時 15 萬字 ~470ms、30 萬字 ~1.9s，
  設上限後 ~0.03ms；500ms 距退化仍有約 4 倍餘裕，又不會因 CI 負載/GC 抖動偽紅。
- 同步更新 `scripts/mutation-check.js` 兩條受重構影響的 `find` 字串（長度上限、去重 regex）。

驗證：lint 綠、`npm test` 164/164、`npm run test:mutation` 37/37 killed。

**待辦（不在本 PR scope）**：CI 只跑 lint + test，不跑 `test:mutation`，
突變登錄的 `find` 字串會隨重構默默失效（本輪就實際發生過一次）。可另開 PR 加 CI job。

### 2026-08-09 — Gemini review 第二輪：挖出 cleanText 的 NBSP 正規化早已失效

Gemini 建議把 `PERSONA_PREFIXES` 那行的字面 NBSP 改成 ` ` 逸出序列。查證時發現
`cleanText` 的同款寫法 `(clone.innerText || "").replace(/ /g, " ")` **兩側都是一般空白
U+0020**——在 `main` 上就已經是 space→space 的 no-op，字面 NBSP 想必在某次編輯中被
悄悄換成一般空白（兩者在編輯器裡長得一模一樣，這正是 Gemini 那條建議的價值所在）。

後果不是理論問題：對話平台常把空白序列化成 `&nbsp;`，此時 `cleanText` 留著 NBSP、
而 `PERSONA_PREFIXES` 已把 NBSP 正規化成一般空白，`startsWith` 對不上 →
隱藏人設指令整段外洩到日記，正是本 PR 第 1 項要修的東西。已用逸出序列修回，
並補一個「NBSP 版人設前綴」測試把兩邊的正規化綁在一起（突變登錄同步 +1 條）。

同輪一併處理：

- `.replace(/^\s+/, "")` → `trimStart()`（Gemini medium；MV3 原生支援）。
- **標題截斷不切碎代理對**（承接 7/20 尚未處理的那條 review）：新增
  `sliceKeepingSurrogates()`，掃描上限與顯示上限兩處截斷都改走它。未採用建議的
  `Array.from(...).slice(...)`——那會先把整串展開成陣列，對超長標題（正是這裡要防的
  攻擊面）多付一次 O(n)，與長度上限初衷相斥；改為切完檢查尾字是否為 high surrogate，O(1)。

驗證：lint 綠、`npm test` 166/166、`npm run test:mutation` 39/39 killed。

## 2026-06-20 — T0：解耦平台設定 + 立起 CI

### 做了什麼
把 `content.js` 裡寫死的 claude.ai 平台相關常數（SELECTORS、PERSONA、onOverlayPath 邏輯、isExistingConversationPath 邏輯）抽成 `platforms/claude.cjs`，並建立 `platforms/registry.cjs` 依 hostname 選取平台設定。同步建立 `package.json`、`eslint.config.js`（ESLint v9 flat config）、`tests/platforms.test.cjs`（node:test 30 個測試全過）。

### 關鍵決策：為何用 UMD 而非裸 ES export

content.js 由 manifest MV3 `content_scripts.js` 陣列以**傳統 script**（非 ES module）載入到瀏覽器頁面：若在 platforms/*.js 使用裸 `export`，Chrome 會報 `Unexpected token 'export'`，擴充完全失效。

本專案 T0 沒有打包步驟（Webpack/Rollup/esbuild 留給 T4），因此平台檔必須能「雙棲」：
- **瀏覽器**：由 manifest 依序注入，掛全域 `globalThis.RiddleDiary`
- **Node.js 測試**：以 `require()` 載入，透過 `module.exports` 回傳物件

UMD 包裝（`if (typeof module !== "undefined" && module.exports) module.exports = ...`）可同時滿足兩種載入，不需任何構建工具。

副檔名改為 `.cjs` 的原因：`package.json` 設了 `"type": "module"`（為了 eslint.config.js 能用 ES import 語法），在此環境下 `.js` 副檔名的檔案被 Node 當成 ESM 執行，導致 `module.exports` 失效。`.cjs` 副檔名強制 Node 以 CommonJS 執行，瀏覽器不受影響（Chrome 只看 manifest 路徑，忽略副檔名語意）。

### 放寬的 ESLint 規則（均有理由，不影響行為）
1. `no-unused-vars: { caughtErrors: "none" }`：content.js 有大量 `catch (e)` 靜默忽略例外（擴充 context 失效時的降級策略），這是刻意設計，不應報錯。
2. `no-irregular-whitespace: "off"`：content.js 的 `cleanText` 函式裡 `replace(/ /g, " ")` 的 regex 含 U+00A0 NBSP，這是業務邏輯（把不換行空格換成一般空格），不能改動。

### 2026-06-21 — Gemini PR #2 review 回應
- 測試清理改用 node:test 原生 `after()` hook（取代假的清理 `it`，前面測試失敗也保證清理）。
- `registry.selectPlatform` 開頭加 `typeof hostname !== "string"` 防禦，並補非字串（null/undefined/number）回傳 null 的測試。
- `content.js` 取 PLATFORM 時改用 `typeof selectPlatform === "function"` 嚴格檢查。
- 測試數維持 30 個全過，lint 綠。

### 2026-06-21 — Gemini PR #2 review r2
- `@eslint/js` 顯式加入 devDependencies（eslint.config.js 有 import，避免 pnpm/Yarn PnP 嚴格解析失敗）。
- 平台網域比對改為資料驅動：各平台設定宣告 `domains` 陣列，`registry.selectPlatform` 動態走訪比對（完全相等或子網域）。日後新增 ChatGPT/Gemini 平台不必再改 `registry.cjs`，呼應 DEVPLAN「各平台只動自己的設定檔」。
- 補 `domains` schema 測試；測試數 31 個全過。

### 2026-07-09 — v0.4.0：rebrand + i18n + 多平台（T4）
- 品牌改為「墨水日記（Ink Diary）」；新增 i18n（zh_TW/en 字典、in-page 即時切換、popup 語言選單）；平台擴充 ChatGPT（chatgpt.com / chat.openai.com）與 Gemini（gemini.google.com），selectors／路徑判斷各自集中於 platforms/*；新增上架文案 CHROMEWEBSTORE.md 與打包腳本 package-extension.sh。
- ChatGPT／Gemini 的 live selector 驗證與 Gemini Quill 寫入路徑留在 T4-E（⛔ 待辦）；writeStrategy／features 仍為預留欄位（content.js 未接線），見 TODO-t4-multiplatform.md R8 defer 清單。

### 2026-07-09 — fix(mv3)：content script 副檔名 .cjs → .js（09be4b8）
- Chrome MV3 拒載 .cjs 副檔名的 content script——推翻本檔 T0 段「Chrome 只看 manifest 路徑，忽略副檔名語意」的假設（勘誤）。全部平台／i18n／測試檔 git mv 改 .js；package.json 移除 "type": "module" 讓 .js 回 CJS；eslint.config.js → eslint.config.mjs（副檔名強制 ESM，與 package.json 解耦）。
- 當時漏更新 GEMINI.md／CHROMEWEBSTORE.md／TODO-i18n.md 內的 .cjs 路徑（2026-07-12 fix-loop 已校正）。

### 2026-07-12 — PR #2（v0.4.0）最後掃描 fix-loop（Claude 深審 + Codex 交叉審）
審查規模：Codex + 4 個獨立審查代理 + 對抗式驗證；19 條候選 → 17 條確認（3 high）、2 條打掉（Gemini quill 寫入與 features.history 未接線＝已文件化的 T4-E 定案延後，不重審）。修正如下：
- **SPA 導航回歸 ×2（Codex 發現、對 main 實碼驗證）**：(1) 首訊送出後 / 或 /new 或 /app → 對話路徑的轉址，busy 中不再被無條件重置（v0.4.0 重寫時遺失 main 的保護，第一則回應會凍成靜態快照）；(2) boot() 恢復無條件啟動 watchUrlChanges，初載於 /settings 等非 overlay 路由後導回對話頁可補建 overlay（同樣是重寫時遺失），並保留翻回按鈕語意。
- **CI lint gate**：package.json 的 lint:fix 改名 fix——ci.yml 會在 lint 前跑 `npm run lint:fix --if-present`，原名使 auto-fixable 違規在 CI 永遠綠（實證重現 ×2）；改名後該步驟 no-op。
- **manifest-load.test.js 改讀真正的 manifest.json**：斷言 content.js 最後、platforms/ 每檔與 i18n 檔都列入且存在、依宣告順序載入後三平台 selectPlatform 可用（舊版硬編 require 順序守不到 manifest 漂移）。
- **選擇器鍵同步測試**：REQUIRED_SELECTOR_KEYS 提為模組常數＋「content.js 實際消費的 SELECTORS.<key> ⊆ 清單」測試（runtime 守衛唯一委派的防線）。
- **registry 防禦分支補測**：仿冒後綴（evilclaude.ai／notclaude.ai／evilchatgpt.com → null；退化裸 endsWith 會紅）與畸形平台 skip（domains 字串／[""]／undefined 不誤配不丟例外）。
- **打包洩漏**：package-extension.sh 補 -x ".git"——worktree 的 .git 是指標檔非目錄，原樣式擋不到，實測 zip 會夾帶本機絕對路徑。
- **lockfile 版本**：npm install 重生 package-lock.json 的 0.3.1 → 0.4.0 殘留欄位。
- **文件同步**：09be4b8 漏改的 .cjs 路徑（GEMINI／CHROMEWEBSTORE／TODO-i18n）；GEMINI.md 改指各平台檔的 selectors；README／PRIVACY 行數 730 → 830、驗證 grep 與 less 涵蓋 platforms/ i18n/；TODO-i18n key 數 20 → 28；TODO-chromewebstore-launch 目標改 v0.4.0 並加 T4-E 閘門；CHROMEWEBSTORE 支援平台段補「ChatGPT／Gemini 仍在實測驗證」中英 caveat（對外文案原本是唯一沒 hedge 的地方）；gemini.js features 註解改為如實描述「尚未接線」。
驗證：123 個測試全過、lint 綠；新測試均紅過一次（manifest 打亂→紅、content.js 消費未列鍵→紅、registry 退化裸 endsWith→紅）；打包 zip 復驗零 .git 條目。
事前預測：後續審查輪 ≤1 條 medium、0 high（信心六成）。

#### R2 補充（同日）
- 事前預測落空（實際 1 high・3 medium）：**第三條 SPA 回歸**——導航離開對話頁（/chat/x → /settings）時 main 會把 overlay 加 rd-hidden 並 resetState，v0.4.0 重寫時同樣遺失，結果日記全螢幕蓋死設定頁、startIntro 還在上面跑動畫。已補回隱藏分支＋「自動隱藏（仍 enabled）回到對話頁自動重現」分支，保留翻回按鈕與 busy guard 語意。※ content.js 的 SPA 行為無單元測試覆蓋，此類修正屬 unvalidated-by-tests，合併前建議 live 手測三站換頁。
- README 權限表中英兩處補列 `web_accessible_resources: icons/*`（manifest 有宣告、content.js:239 翻回按鈕在用，表格卻宣稱「這就是全部」）。
- licenses/README.md 的 jf7000 開放疑問與 TODO-chromewebstore-launch §S4 的「已排除」結論矛盾——已依 S4 結論更新（jf7000 為字集規格，CC BY-SA 只管規格文件，字型本體 OFL 1.1）。

#### R3+R4 補充（2026-07-12）——根因確立：merge 49e8bb8 用 `--ours` 輾掉 main 的加固
v0.4.0 分支開發早於 main 上多輪 review 加固；合併時以 `--ours` 解衝突、誤以為「HEAD 是 main 的自然超集」，把 main 中有理由註解的保護整批清掉。本兩輪以 origin/main 為對照逐條驗證後補回 **16 條**（多數帶回 main 原註解）：
- **R3（6 條）**：停用路徑（popup toggle／闔上鈕）resetState 後未重啟 URL 監看＋stale 翻回鈕可把 overlay 蓋到非對話頁（補 onOverlayPath guard ×3 與 watchUrlChanges 重啟 ×2）；sendToClaude insertText 失敗恢復 fail-fast（不再合成 beforeinput 假成功）＋startTurn 失敗同步重置 busy/佇列＋no_editor 競態修正；startIntro 補回 lastRenderedNodes staleness 檢查；載入輪詢 24→50 tries、逾時改明確 load_fail 訊息（新增 i18n key）；outermost() 去巢狀（responseNodes/renderExisting）；openBook 防連點（openBookTimer 進 resetState）。
- **R4（10 條，Opus tracer 驗證全數成立）**：watchResponse 兩處逾時補回 `!streaming`（思考型模型 66 秒被誤判、長生成 2 分鐘被腰斬）；diary.css 補回 `.rd-line{white-space:pre-wrap}`（多段落/列表被擠成一行——merge 在 css 唯一輾掉的規則）；窺視鈕整組防護（opacity+pointer-events、右鍵 guard、window blur 還原、鍵盤支援）；submit 先驗 editor 再清輸入框（不吞字）；buildOverlay/injectFonts 清擴充重載殘留（防雙層 overlay）；trackIfStreaming 整函式移植（串流中載入的對話完成後重渲染）；finish 後 pen.focus()（防輸入打進底層編輯器）；selectAll → Selection API（防誤選整頁）；歷史標題去重 regex 恢復 \s+（「哈哈哈哈」不誤切）；ink 分批浮現＋動畫後合併 span、cleanText WeakMap 快取（效能）。
- 新增 i18n key：insert_fail、load_fail（zh_TW/en 同步，字典 30 keys）。文件行數描述改為抗漂移寫法（以 wc -l 為準）。
- 驗證：123 測試全過、lint 綠。※ content.js 的 SPA/DOM 行為無單元測試，本兩輪 16 條移植均屬 unvalidated-by-tests——**merge 前務必三站 live 手測**（換頁、首訊轉址、闔上/翻回、窺視、長回覆、串流中載入）。
#### R5+R6 補充（2026-07-12）
- R5：翻回鈕 #rd-reopen 補「擴充重載殘留清理」（同 #rd-overlay/#rd-fontface 第三例，改用模組變數區分本世代）；TODO 維護備忘 .cjs→.js ×3＋selectors 大小寫＋功能 2 完成式；WORKLOG 簡體「竞态」勘誤為「競態」。
- R6：Claude 綜合審查 clean；Codex 交叉查核抓到**跨輪移植接縫**——r3 移植 staleness 檢查但 main 配套的 lastRenderedNodes 生命週期（四站點）沒跟上：同一對話闔上→翻回會被誤判 stale 空白等 ~15s。已補齊：watcher 離開對話頁清空、resetState 停用時清（含刻意不在 chat→chat 清的 Gemini-review 註解）、re-enable/翻回立即清、close 鈕同步設 state.enabled=false。教訓＝成套機制要一次移植完整生命週期，不能只搬用到的那半。

#### R8 補充（2026-07-12）
- Opus tracer 抓到 .cjs 殘留的**原始碼註解**版（四輪 doc sweep 都只掃 .md）：content.js 載入順序註解（:6-9）與 registry.js 自我描述（:1-4）共 6 處已改 .js。MV3 會拒載 .cjs content script，照舊註解加平台檔會重蹈 09be4b8 的無聲失效。
- Codex 重提 cleanText in-memory 走訪（見下方定案備忘，維持不採用）。

#### 收斂（2026-07-12）
R9-R13：r10/r11 僅剩 TODO 檔 .cjs 殘留與標註格式 nit（已修、該類別做過機械式全量封閉）；R12 Opus tracer（三條高風險 flow 端到端追蹤）與 R13 最終關卡連續兩輪 clean → **fix-loop 收斂**。共 13 輪、61 條 finding 全數處理（3 high 類：CI lint gate、SPA 首訊回應遺失、store 文案無 hedge；主體為 --ours merge 輾掉的 21 條 main 加固回歸）。123 測試全過、lint 綠、打包 zip 乾淨。**Merge 前必做**：三站 live 手測（換頁、首訊轉址、闔上/翻回、窺視、長回覆、串流中載入）。（收斂後已補 jsdom 單元測試與突變驗證，見文末「測試補課」；live 手測閘門不變。）

#### 定案備忘：cleanText 不移植 main 的 in-memory 走訪（R4 定案、R8 Codex 重提，維持不採用）
main 的純記憶體走訪（避免 innerText 強制 layout）只在 claude.ai（單平台）live 驗證過；v0.4.0 要吃三平台的未知 DOM 結構，innerText-on-pre-wrap 的文字抽取語意較保險。已以 WeakMap 快取把重複呼叫成本壓到每節點一次；renderExisting 首次載入的 per-message 強制 layout 屬一次性成本。效能優化（含 in-memory 走訪移植）留待 T4-E live QA 有實測數據再決定——屆時請一併驗證換行/空白抽取在三平台的等價性。

- 校準記錄：R3 事前預測「≤1 medium、0 high」落空（實際 R3 6 條、R4 10 條）——低估了 `--ours` merge 的系統性影響；教訓＝發現一條「重寫遺失」時要立刻假設同類還有一批，先做全量對照掃描再預測。

#### 測試補課（2026-07-12，Bruce 指示）：SPA/DOM 行為單元測試＋突變驗證
- 新增 `tests/helpers/content-harness.js`：jsdom（devDependency）＋ vm 依 manifest 順序載入全部 content script、假時鐘（tick 決定性推進，不 sleep）、chrome.* 同步 stub、claude.ai DOM 夾具——每測試全新隔離環境。
- 新增 `tests/content-spa.test.js` 的行為測試（條數以 `npm test` 輸出為準）：啟動/監看、SPA 換頁（含首訊轉址 busy 保護、hide-on-leave、自動重現、翻回按鈕跟路由、stale 按鈕防護、翻回/重新啟用後監看重啟）、闔上→翻回 staleness 生命週期、慢載容忍與載入逾時、fail-fast/吞字保護/!streaming 逾時×2/焦點搶回、outermost 去巢狀、多段落換行、ink 動畫後 span 合併、佇列 flush、persona 前置、開書防連點、重載殘留清理×2、窺視鈕防護、歷史清單（去重砍半/哈哈哈哈不誤切/截斷/軟導航重查錨點/fallback 守門）、IME 組字與 Shift+Enter 守門、死送 120 拍逾時、trackIfStreaming 載入中串流補渲染、popup 開關與語言切換。
- 新增 `scripts/mutation-check.js`（`npm run test:mutation`）：目標式突變逐一把 fix-loop 補回的保護改壞、確認測試轉紅，**全數 killed**（條數以腳本輸出為準——先前兩度在本檔手寫數字造成 off-by-one，改為不重複數字）。過程發現兩處 lastRenderedNodes 顯式 clear 與 resetState 條件 clear 互為雙保險（單行突變倖存＝冗餘防禦、非漏洞），改以複合突變驗整組機制，並補列 watcher 離開對話頁 clear（獨立承重）之突變。
- 初版測試曾有三個送出類測試靠「boot introPoll 尚未收攤」的非預期路徑通過——已改為先完成初始渲染再進使用者回合（突變驗證就是為了抓這種假綠）。
- GEMINI.md「DOM 橋接無法被單元測試覆蓋」聲明同步更新。**jsdom ≠ 真站**：merge 前三站 live 手測仍必要（清單見上方收斂註記）。
- **測試工程自身的 gemini-grade fix-loop（2026-07-12，11 輪收斂）**：Codex＋多代理審測試工程本身，共 22 條 finding 全處理。除首輪 8 條外的重點：翻回/重新啟用後監看重啟零覆蓋（審查者實測拔掉兩條重啟呼叫全綠才立案，補測試＋複合突變）；R2 新測試被 close self-echo 干擾成假綠（tick 讓 echo 先落地）；歷史清單整塊零覆蓋（含 \s+ 去重 regex 實測倖存，補測試×3＋突變×2）；Opus tracer 獵出 IME 組字/Shift+Enter 守門、死送 120 拍逾時、trackIfStreaming、語言切換四塊缺口（全部雙向實證後補齊）；scripts/ 漏進上架 zip（打包排除補上）；scripts/ 不在 eslint glob 內（lint 對其完全不作用，實測注入違規照綠——「lint gate 設定疏漏」同類再現，已納入並紅檢）。教訓：把 stub 修得更像真實環境（self-echo）會讓部分突變「復活」——那是揭露真實世界的雙保險，照例改複合突變驗機制。最終：160 測試全綠、34/34 突變 killed、打包乾淨、R10+R11 連續兩輪 clean＋Codex 兩度交叉皆淨。
- **審後補強（本段完成後又跑了一輪 gemini-grade fix-loop，8 條 finding 全修）**：mutation 腳本補「綠色基準」前置檢查（套件本來就紅時每隻突變都假 killed——Codex 抓到）＋例外/SIGINT/SIGTERM 還原保證（實測 Ctrl-C 會把突變留在工作樹）；harness 的 innerText polyfill 從 textContent 純別名升級為區塊元素換行語意（否則 cleanText 改壞成 textContent、多段落黏成一行也測不出——已加多段落測試＋對應突變）；假時鐘加 10 萬次迭代上限（防 0ms 遞迴計時器讓 CI 無聲卡死）；chrome stub 的 set() 補真 Chrome 的 self-echo 語意（0ms 假時鐘送達，開闔測試自然演練 onChanged 冪等性）；補佇列 flush 與 persona 前置測試（原本零覆蓋、後者因 stub 丟參數而結構性不可測——已改為捕捉插入文字）。

