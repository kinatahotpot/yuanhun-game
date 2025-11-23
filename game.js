/* =========================================================
   柳河案卷 · 引擎层（读取文本脚本 + BGM/BGS + 物品提示）
   ========================================================= */

/* ========== 全局数据：由外部文本解析填充 ========== */

// 从 items.txt 解析得到
let ITEMS = {};
// 从 story.txt 解析得到
let story = {};

// 玩家状态
let inventory = {}; // { itemId: true }
let flags = {};     // 预留标记

// 当前节点
let currentNodeId = "start";

// 打字机 / 文本段状态
let typingSpeed = 32;
let isTyping = false;
let currentSegments = [];
let currentSegmentIndex = 0;

// DOM
let gameBox = null;

// 音频相关
let bgmAudio = null;
const bgsAudios = {};

// 存档键前缀
const SLOT_KEY_PREFIX = "lh_yuanhun_slot_";

// BGM/BGS 文件路径约定
const BGM_BASE_PATH = "audio/bgm_"; // + id + ".mp3"
const BGS_BASE_PATH = "audio/bgs_"; // + id + ".mp3"

/* =========================================================
   工具：时间与存档键名
   ========================================================= */

function formatNow() {
  const d = new Date();
  const pad = n => (n < 10 ? "0" + n : "" + n);
  return (
    d.getFullYear() +
    "-" +
    pad(d.getMonth() + 1) +
    "-" +
    pad(d.getDate()) +
    " " +
    pad(d.getHours()) +
    ":" +
    pad(d.getMinutes()) +
    ":" +
    pad(d.getSeconds())
  );
}

/* =========================================================
   读取 items.txt
   ========================================================= */

async function loadItems() {
  try {
    const res = await fetch("items.txt");
    if (!res.ok) throw new Error("items.txt 读取失败");
    const text = await res.text();
    parseItems(text);
  } catch (e) {
    console.error(e);
    alert("无法读取 items.txt，请确认文件存在且通过服务器访问（不要用 file:// 打开）。");
  }
}

function parseItems(text) {
  ITEMS = {};

  // 按行拆分，兼容 Windows 的 \r\n 和 Unix 的 \n
  const lines = text.split(/\r?\n/);

  let currentLines = [];

  function flushBlock() {
    const trimmedLines = currentLines
      .map(l => l.trim())
      .filter(l => l.length > 0);
    currentLines = [];
    if (!trimmedLines.length) return;

    const obj = {};
    trimmedLines.forEach(line => {
      const idx = line.indexOf("=");
      if (idx === -1) return;
      const key = line.slice(0, idx).trim();
      const val = line.slice(idx + 1).trim();
      obj[key] = val;
    });

    if (obj.id) {
      ITEMS[obj.id] = {
        id: obj.id,
        name: obj.name || obj.id,
        tag: obj.tag || "",
        desc: obj.desc || ""
      };
    }
  }

  lines.forEach(raw => {
    const t = raw.trim();
    if (t === "---") {
      // 遇到分隔线，提交当前物品块
      flushBlock();
    } else {
      currentLines.push(raw);
    }
  });

  // 文件最后一块也要解析
  flushBlock();

  console.log("items.txt 解析完成，ITEMS =", ITEMS);
}

/* =========================================================
   读取 story.txt（自定义脚本）
   ========================================================= */

async function loadStory() {
  try {
    const res = await fetch("story.txt");
    if (!res.ok) throw new Error("story.txt 读取失败");
    const text = await res.text();
    parseStory(text);
  } catch (e) {
    console.error(e);
    alert("无法读取 story.txt，请确认文件存在且通过服务器访问（不要用 file:// 打开）。");
  }
}

/*
 格式概要：

 # NODE start
 TEXT:
 @BGM=main
 第一行文字……
 第二行文字……
 @BGS=rain
 又一行文字……
 @GAIN=cloth
 ENDTEXT
 CHOICE:
 text=去查看尸身
 next=p1_body
 gain=cloth
 CHOICE:
 text=去查看古井
 next=p1_well
 need=cloth,symbol

 - @命令行不会显示在文本中，但会在打字机播到这一行时执行
*/

function parseStory(text) {
  story = {};
  const lines = text.split("\n");

  let current = null;
  let mode = null; // null | "text" | "choice"
  let choices = [];
  let currentChoice = null;

  function flushChoice() {
    if (currentChoice) {
      choices.push(currentChoice);
      currentChoice = null;
    }
  }

  function flushNode() {
    if (!current) return;
    flushChoice();
    if (!current.segments) current.segments = [];
    // 用于备用：所有文本段拼一起
    const textLines = current.segments
      .filter(seg => seg.type === "text")
      .map(seg => seg.text);
    current.text = textLines.join("\n");
    current.choices = choices;
    story[current.id] = current;

    current = null;
    mode = null;
    choices = [];
    currentChoice = null;
  }

  lines.forEach(rawLine => {
    const line = rawLine.replace(/\r$/, "");
    const trimmed = line.trim();

    // 新节点
    if (trimmed.startsWith("# NODE ")) {
      flushNode();
      const id = trimmed.slice("# NODE ".length).trim();
      if (id) {
        current = { id, segments: [], choices: [] };
      }
      return;
    }

    if (!current) return;

    if (trimmed === "TEXT:") {
      mode = "text";
      return;
    }
    if (trimmed === "ENDTEXT") {
      mode = null;
      return;
    }
    if (trimmed === "CHOICE:") {
      flushChoice();
      currentChoice = {
        text: "",
        next: "",
        gainItems: [],
        requiresItems: []
      };
      mode = "choice";
      return;
    }

    // 文本模式：普通行 / 指令行
    if (mode === "text") {
      if (!current.segments) current.segments = [];
      if (trimmed.startsWith("@")) {
        const cmdLine = trimmed.slice(1); // 去掉@
        const eqIdx = cmdLine.indexOf("=");
        let cmd = cmdLine;
        let arg = "";
        if (eqIdx !== -1) {
          cmd = cmdLine.slice(0, eqIdx).trim();
          arg = cmdLine.slice(eqIdx + 1).trim();
        } else {
          cmd = cmdLine.trim();
        }
        current.segments.push({ type: "cmd", cmd, arg });
      } else {
        // 保留原始行（含缩进）
        current.segments.push({ type: "text", text: line });
      }
      return;
    }

    // 选项模式
    if (mode === "choice" && currentChoice) {
      const idx = trimmed.indexOf("=");
      if (idx === -1) return;
      const key = trimmed.slice(0, idx).trim();
      const val = trimmed.slice(idx + 1).trim();
      if (key === "text") currentChoice.text = val;
      else if (key === "next") currentChoice.next = val;
      else if (key === "gain") {
        currentChoice.gainItems = val
          ? val.split(",").map(s => s.trim()).filter(Boolean)
          : [];
      } else if (key === "need") {
        currentChoice.requiresItems = val
          ? val.split(",").map(s => s.trim()).filter(Boolean)
          : [];
      }
    }
  });

  flushNode();
}

/* =========================================================
   存档系统
   ========================================================= */

function getSlotInfo(slot) {
  const raw = localStorage.getItem(SLOT_KEY_PREFIX + slot);
  if (!raw) return null;
  try {
    const data = JSON.parse(raw);
    if (data && data.nodeId) {
      return {
        nodeId: data.nodeId,
        savedAt: data.savedAt || "时辰不详",
        inventory: Array.isArray(data.inventory) ? data.inventory : [],
        flags: data.flags && typeof data.flags === "object" ? data.flags : {}
      };
    }
  } catch (e) {
    return null;
  }
  return null;
}

function updateSlotLabels() {
  for (let slot = 1; slot <= 3; slot++) {
    const metaEl = document.getElementById("slot" + slot + "Meta");
    if (!metaEl) continue;
    const info = getSlotInfo(slot);
    if (!info) {
      metaEl.textContent = "尚未记载";
    } else {
      metaEl.textContent = "已有笔录   " + info.savedAt;
    }
  }
}

function saveToSlot(slot) {
  const data = {
    nodeId: currentNodeId,
    savedAt: formatNow(),
    inventory: Object.keys(inventory),
    flags: flags
  };
  localStorage.setItem(SLOT_KEY_PREFIX + slot, JSON.stringify(data));
  updateSlotLabels();
  alert("此时案情已经记入第 " + slot + " 格。");
}

function loadFromSlot(slot) {
  const info = getSlotInfo(slot);
  if (!info) {
    alert("第 " + slot + " 格尚无记载。");
    return;
  }
  inventory = {};
  info.inventory.forEach(id => {
    inventory[id] = true;
  });
  flags = info.flags || {};
  renderInventory();
  currentNodeId = info.nodeId;
  render(currentNodeId);
  updateSlotLabels();
  alert("已启阅第 " + slot + " 格旧案。记录时辰为 " + info.savedAt + "。");
}

function restartGame() {
  inventory = {};
  flags = {};
  renderInventory();
  currentNodeId = "start";
  render(currentNodeId);
  alert("已自首复理柳河冤魂案，一切自头开始。");
}

/* 新开一案（用于标题页“开案”按钮） */
function startNewGame() {
  inventory = {};
  flags = {};
  renderInventory();
  currentNodeId = "start";
  render("start");
}

/* =========================================================
   BGM / BGS 控制
   ========================================================= */

function playBGM(id) {
  if (!id) return;
  const src = BGM_BASE_PATH + id + ".mp3";
  if (bgmAudio) {
    if (bgmAudio.dataset && bgmAudio.dataset.id === id) {
      return; // 已在播放同一首
    }
    bgmAudio.pause();
    bgmAudio = null;
  }
  const audio = new Audio(src);
  audio.loop = true;
  audio.volume = 0.7;
  audio.dataset.id = id;
  audio
    .play()
    .then(() => {
      bgmAudio = audio;
    })
    .catch(err => {
      console.warn("BGM 播放被浏览器阻止或失败：", err);
    });
}

function stopBGM() {
  if (bgmAudio) {
    bgmAudio.pause();
    bgmAudio = null;
  }
}

function playBGS(id) {
  if (!id) return;
  if (bgsAudios[id]) {
    if (bgsAudios[id].paused) {
      bgsAudios[id]
        .play()
        .catch(err => {
          console.warn("BGS 播放失败：", err);
        });
    }
    return;
  }
  const src = BGS_BASE_PATH + id + ".mp3";
  const audio = new Audio(src);
  audio.loop = true;
  audio.volume = 0.6;
  audio
    .play()
    .then(() => {
      bgsAudios[id] = audio;
    })
    .catch(err => {
      console.warn("BGS 播放失败：", err);
    });
}

function stopBGS(id) {
  const audio = bgsAudios[id];
  if (audio) {
    audio.pause();
    delete bgsAudios[id];
  }
}

function stopAllBGS() {
  Object.keys(bgsAudios).forEach(id => {
    bgsAudios[id].pause();
  });
  for (const id in bgsAudios) {
    delete bgsAudios[id];
  }
}

/* =========================================================
   物品栏逻辑 + 获得物品提示框
   ========================================================= */

function addItem(id) {
  if (!ITEMS[id]) {
    console.warn("未知物品 id:", id);
    return;
  }
  if (inventory[id]) {
    return;
  }
  inventory[id] = true;
  renderInventory();

  if (window.markInventoryHasItems) {
    window.markInventoryHasItems();
  }

  showItemToast(ITEMS[id]);
}

function hasItem(id) {
  return !!inventory[id];
}

function renderInventory() {
  const listEl = document.getElementById("inventoryList");
  if (!listEl) return;

  listEl.innerHTML = "";
  const ids = Object.keys(inventory);

  if (ids.length === 0) {
    const empty = document.createElement("div");
    empty.className = "inventory-empty";
    empty.innerHTML =
      "目前案牍中尚未登录任何证物或笔录。<br>随着调查深入，你所得的白布、符咒、书信、供状等均会记入此处。";
    listEl.appendChild(empty);
    return;
  }

  if (window.markInventoryHasItems) {
    window.markInventoryHasItems();
  }

  ids.forEach(id => {
    const item = ITEMS[id];
    const card = document.createElement("div");
    card.className = "inventory-item";

    const header = document.createElement("div");
    header.className = "inventory-item-header";

    const nameSpan = document.createElement("div");
    nameSpan.className = "inventory-item-name";
    nameSpan.textContent = item ? item.name : id;

    const tagSpan = document.createElement("div");
    tagSpan.className = "inventory-item-tag";
    tagSpan.textContent = item && item.tag ? item.tag : "记载";

    header.appendChild(nameSpan);
    header.appendChild(tagSpan);

    const desc = document.createElement("div");
    desc.className = "inventory-item-desc";
    desc.textContent = item && item.desc ? item.desc : "尚未补全此物的案牍说明。";

    card.appendChild(header);
    card.appendChild(desc);

    listEl.appendChild(card);
  });
}

/* 获得物品提示框（右侧 Toast） */

function showItemToast(item) {
  if (!item) return;
  let container = document.getElementById("toastContainer");
  if (!container) {
    container = document.createElement("div");
    container.id = "toastContainer";
    container.className = "toast-container";
    document.body.appendChild(container);
  }

  const toast = document.createElement("div");
  toast.className = "item-toast";
  toast.innerHTML =
    '获得 <span class="toast-item-name">' +
    (item.name || item.id) +
    "</span>";

  container.appendChild(toast);

  setTimeout(() => {
    toast.classList.add("fade-out");
    setTimeout(() => {
      if (toast.parentNode) {
        toast.parentNode.removeChild(toast);
      }
    }, 300);
  }, 5000);
}

/* =========================================================
   标记状态（预留）
   ========================================================= */

function setFlag(key, value) {
  flags[key] = value;
}

function getFlag(key) {
  return !!flags[key];
}

/* =========================================================
   打字机 + 脚本段执行
   ========================================================= */

// 打一整行（包括结尾换行）
function typeLine(text, callback) {
  const textBox = document.getElementById("textBox");
  if (!textBox) return;
  let i = 0;
  isTyping = true;

  function step() {
    if (i >= text.length) {
      isTyping = false;
      if (typeof callback === "function") callback();
      return;
    }
    textBox.innerHTML += text.charAt(i++);
    setTimeout(step, typingSpeed);
  }

  step();
}

// 顺序执行当前节点的所有段（文本/命令）
function playNextSegment(node) {
  if (currentSegmentIndex >= currentSegments.length) {
    renderChoices(node);
    return;
  }
  const seg = currentSegments[currentSegmentIndex++];

  if (seg.type === "cmd") {
    runCommandSegment(seg);
    playNextSegment(node);
  } else if (seg.type === "text") {
    const lineText = seg.text || "";
    typeLine(lineText + "\n", function () {
      playNextSegment(node);
    });
  } else {
    playNextSegment(node);
  }
}

// 执行脚本段命令
function runCommandSegment(seg) {
  const rawCmd = (seg.cmd || "").trim();
  const arg = (seg.arg || "").trim();
  const cmd = rawCmd.toUpperCase();

  switch (cmd) {
    case "BGM":
      if (arg) playBGM(arg);
      break;
    case "STOP_BGM":
      stopBGM();
      break;
    case "BGS":
      if (arg) playBGS(arg);
      break;
    case "STOP_BGS":
      if (arg) stopBGS(arg);
      else stopAllBGS();
      break;
    case "GAIN":
      if (arg) {
        arg
          .split(",")
          .map(s => s.trim())
          .filter(Boolean)
          .forEach(id => addItem(id));
      }
      break;
    case "FLAG": {
      if (!arg) break;
      const idx = arg.indexOf(":");
      if (idx === -1) {
        setFlag(arg, true);
      } else {
        const key = arg.slice(0, idx).trim();
        const vStr = arg.slice(idx + 1).trim();
        let val = vStr;
        if (vStr === "true") val = true;
        else if (vStr === "false") val = false;
        setFlag(key, val);
      }
      break;
    }
    default:
      console.warn("未知脚本命令：", cmd, " 参数：", arg);
  }
}

/* =========================================================
   节点渲染（入口）
   ========================================================= */

function render(nodeId) {
  const node = story[nodeId];
  if (!node) {
    console.warn("未找到节点：", nodeId);
    return;
  }
  currentNodeId = nodeId;

  if (!gameBox) {
    gameBox = document.getElementById("game");
  }
  if (!gameBox) return;

  gameBox.innerHTML =
    '<div class="title">柳河案卷 · 冤魂试牍</div><div id="textBox"></div>';
  const textBox = document.getElementById("textBox");
  if (!textBox) return;

  currentSegments = node.segments && node.segments.length
    ? node.segments
    : [{ type: "text", text: node.text || "" }];
  currentSegmentIndex = 0;

  textBox.innerHTML = "";
  playNextSegment(node);
}

// 渲染选项按钮
function renderChoices(node) {
  const container = document.createElement("div");
  (node.choices || []).forEach(choice => {
    if (choice.requiresItems && Array.isArray(choice.requiresItems)) {
      let ok = true;
      for (let i = 0; i < choice.requiresItems.length; i++) {
        if (!hasItem(choice.requiresItems[i])) {
          ok = false;
          break;
        }
      }
      if (!ok) return;
    }
    const btn = document.createElement("button");
    btn.className = "choice";
    btn.innerText = choice.text || "……";
    btn.onclick = function () {
      handleChoice(choice);
    };
    container.appendChild(btn);
  });

  gameBox.appendChild(container);
}

// 处理选项点击
function handleChoice(choice) {
  if (isTyping) return;

  if (choice.gainItems && Array.isArray(choice.gainItems)) {
    choice.gainItems.forEach(id => {
      addItem(id);
    });
  }

  if (choice.setFlags && typeof choice.setFlags === "object") {
    Object.keys(choice.setFlags).forEach(k => {
      setFlag(k, choice.setFlags[k]);
    });
  }

  render(choice.next);
}

/* =========================================================
   初始化：加载文本后等待标题页开始
   ========================================================= */

async function initGame() {
  gameBox = document.getElementById("game");
  await Promise.all([loadItems(), loadStory()]);
  renderInventory();
  updateSlotLabels();
  // 不在这里 render("start")，由标题页“开案”按钮调用 startNewGame()
}

window.addEventListener("load", initGame);

// 暴露给 HTML 按钮使用
window.saveToSlot = saveToSlot;
window.loadFromSlot = loadFromSlot;
window.restartGame = restartGame;
window.startNewGame = startNewGame;
