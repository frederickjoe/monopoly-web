// 入口：连接服务器、消息分发、状态应用
import { net } from "./net.js"
import { sound } from "./sound.js"
import { board, tileXY, fmtMoney, sleep } from "./board.js"
import { enqueueFx, isBusy, onDrain, bindFx } from "./fx.js"
import * as ui from "./ui.js"

const $ = ui.$

let myPid = localStorage.getItem("mono_pid") || null
let roomCode = localStorage.getItem("mono_room") || null
let S = null                 // 最新状态
let deadlineLeft = 0
let inRoom = false
let leavingRoom = false      // 主动退出后忽略仍在途的房间消息
let lastSeq = 0

window.__TILES = {}
window.__GROUPS = {}
const HOUSE_COST = { brown: 500, lightblue: 500, pink: 1000, orange: 1000, red: 1500, yellow: 1500, green: 2000, darkblue: 2000 }

// ---------------- 消息处理 ----------------
net.on("welcome", (msg) => {
  if (leavingRoom) return
  myPid = msg.pid
  localStorage.setItem("mono_pid", myPid)
  if (msg.board) {
    window.__TILES = Object.fromEntries(msg.board.tiles.map(t => [String(t.id), t]))
    window.__GROUPS = msg.board.groups
    board.buildBoard(msg.board.tiles, msg.board.colors)
  }
  inRoom = true
  $("#conn-mask").classList.add("hidden")
})

net.on("state", (msg) => {
  if (leavingRoom) return
  const st = msg.state
  if (msg.seq < lastSeq) return
  lastSeq = msg.seq
  if (st.phase === "lobby") {
    if (st.code !== roomCode) {
      roomCode = st.code
      localStorage.setItem("mono_room", roomCode)
    }
    ui.showRoomPanel(roomCode)
    ui.renderLobby(st, myPid)
    return
  }
  S = st
  deadlineLeft = st.deadline_left
  showGame()
  applyState(st)
})

net.on("fx", (msg) => {
  if (msg.seq < lastSeq) return
  lastSeq = msg.seq
  if (msg.kind === "move" && msg.pid) board.holdToken(msg.pid) // 移动前冻结棋子，防止快照瞬移
  enqueueFx(msg)
})

net.on("log", (msg) => ui.logLine(msg.entry))

net.on("log_batch", (msg) => {
  for (const e of msg.entries || []) ui.logLine(e)
})

net.on("error", (msg) => {
  ui.toast(msg.msg || "操作无效", "bad")
  sound.error()
  if (!inRoom) {
    // 加入被拒（房间已满/对局已开始/服务重启导致房间丢失）：回大厅
    net.close()
    $("#conn-mask").classList.add("hidden")
    localStorage.removeItem("mono_pid")
    localStorage.removeItem("mono_room")
    myPid = null; roomCode = null
    showLobby()
  }
})

net.on("__disconnect", () => {
  if (inRoom) $("#conn-mask").classList.remove("hidden")
})

onDrain(() => {
  // 动画播完后再刷新控制区（按钮 / 行动指示器）
  if (controlsStale && S) renderControls(S)
})
bindFx(() => S, () => myPid)

// ---------------- 状态应用 ----------------
let controlsStale = false
let controlsStaleAt = 0

function applyState(st) {
  board.syncTokens(st.players)
  board.syncBuildings(st.tiles)
  ui.renderPlayers(st, myPid, $("#players-left"))
  applyTiles(st)
  // HUD 数字即时更新
  $("#hud-code").textContent = st.code
  $("#hud-round").textContent = st.round
  const potEl = $("#hud-pot")
  if (potEl.textContent !== String(st.pot)) {
    potEl.textContent = st.pot
    const wrap = $("#hud-pot-wrap")
    wrap.classList.remove("bump"); void wrap.offsetWidth; wrap.classList.add("bump")
  }
  $("#hud-pot-wrap").style.display = st.pot > 0 ? "" : "none"
  // 控制区（按钮/行动方）等动画播完再切换
  renderControls(st)
}

function renderControls(st) {
  if (isBusy()) {
    if (!controlsStale) { controlsStale = true; controlsStaleAt = Date.now() }
    return
  }
  controlsStale = false
  ui.renderActions(st, myPid, handlers)
}

// 看门狗：动画队列异常积压时 6 秒后强制刷新控制区
setInterval(() => {
  if (controlsStale && Date.now() - controlsStaleAt > 6000 && S) {
    controlsStale = false
    ui.renderActions(S, myPid, handlers)
  }
}, 1000)

function applyTiles(st) {
  const canManage = st.turn_pid === myPid && ["turn", "buy", "debt", "jail"].includes(st.phase)
  for (const [tidStr, ts] of Object.entries(st.tiles)) {
    const el = board.tileEl(Number(tidStr))
    if (!el) continue
    if (ts.owner) {
      const p = st.players.find(p => p.pid === ts.owner)
      el.classList.add("owned")
      el.style.setProperty("--oc", p ? p.color : "#fff")
    } else {
      el.classList.remove("owned")
    }
    el.classList.toggle("mortgaged", ts.mortgaged)
    el.classList.toggle("hl-buy", st.phase === "buy" && Number(tidStr) === st.buy_tile && st.turn_pid === myPid)
    // 轮到自己时，绿色脉冲提示哪些地块已满足盖房条件
    el.classList.toggle("can-build", canManage && ui.canBuildTile(st, myPid, tidStr))
  }
}

function showGame() {
  if ($("#game").style.display !== "") {
    $("#game").style.display = ""
    $("#lobby").style.display = "none"
    fitBoard()
  }
}

function showLobby() {
  $("#game").style.display = "none"
  $("#lobby").style.display = ""
}

// ---------------- 操作 ----------------
const handlers = {
  roll: () => net.send({ type: "roll" }),
  buy: () => net.send({ type: "buy", val: true }),
  decline: () => net.send({ type: "buy", val: false }),
  settle: () => net.send({ type: "settle" }),
  endTurn: () => net.send({ type: "end_turn" }),
  jail: (choice) => net.send({ type: "jail", choice }),
  manageOverview: () => {
    const mine = Object.entries(S.tiles).filter(([, ts]) => ts.owner === myPid)
    if (!mine.length) { ui.toast("你名下还没有地产", "warn"); return }
    for (const [tid] of mine) board.tileEl(Number(tid))?.classList.add("sel")
    const buildable = ui.countBuildable(S, myPid)
    if (buildable) {
      ui.toast(`绿色闪烁地块可盖房，点击地块操作（${buildable} 处可建）`, "info", 4000)
    } else {
      const groupComplete = mine.some(([tid]) => {
        const t = window.__TILES[tid]
        const members = (t && t.group && window.__GROUPS[t.group]) || []
        return members.length > 0 && members.every(x => S.tiles[String(x)].owner === myPid)
      })
      ui.toast(
        groupComplete ? "同色系已集齐，但本组有抵押或现金不足，点击地块查看原因" : "盖房需先集齐同色系全部地块，点击地块查看详情",
        "info", 4500
      )
    }
    setTimeout(() => mine.forEach(([tid]) => board.tileEl(Number(tid))?.classList.remove("sel")), 5000)
  },
}

// ---------------- 棋盘交互 ----------------
$("#board-surface").parentElement.addEventListener("click", async (e) => {
  if (board.justDragged()) return   // 拖动视角后不要误触发地块弹窗
  const tileEl = e.target.closest(".tile")
  if (!tileEl || !S || S.phase === "lobby") return
  const tid = Number(tileEl.dataset.id)
  const t = window.__TILES[String(tid)]
  if (!t) return
  const ts = S.tiles[String(tid)]
  const me = S.players.find(p => p.pid === myPid)
  if (!me) return
  const tdef = t.group ? (window.__GROUPS[t.group] || []) : []
  ui.showTileModal(t, ts, {
    state: S, myPid, myMoney: me.money,
    canBuy: S.phase === "buy" && S.turn_pid === myPid && S.buy_tile === tid,
    groupComplete: tdef.length > 0 && tdef.every(x => S.tiles[String(x)].owner === myPid),
    groupOwned: tdef.filter(x => S.tiles[String(x)].owner === myPid).length,
    groupSize: tdef.length,
    groupMortgaged: tdef.some(x => S.tiles[String(x)].mortgaged),
    houseCost: t.group ? HOUSE_COST[t.group] : 0,
    onAct: (act, tile) => {
      if (act === "buy") net.send({ type: "buy", val: true })
      else if (act === "decline") net.send({ type: "buy", val: false })
      else net.send({ type: "manage", act, tile })
    },
  })
})

$("#tile-modal").addEventListener("click", (e) => { if (e.target.id === "tile-modal") ui.hideTileModal() })
// 点击玩家卡片查看详情
$("#players-left").addEventListener("click", (e) => {
  const card = e.target.closest(".pcard")
  if (!card || !S || S.phase === "lobby") return
  ui.showPlayerModal(S, card.dataset.pid)
})
$("#player-modal").addEventListener("click", (e) => { if (e.target.id === "player-modal") ui.hidePlayerModal() })

// ---------------- 自适应缩放 ----------------
function fitBoard() {
  const stage = $("#stage")
  if (!stage) return
  const w = stage.clientWidth, h = stage.clientHeight
  // 默认俯仰 50°（比旧版 60° 更接近正对棋盘），透视投影后纵向占用更高
  const needW = 968 * 1.52, needH = 968 * 1.24
  const scale = Math.min(w / needW, h / needH, 1.15)
  board.setFit(scale)
  // 手机等小屏基础缩放很低，跟随行动时额外放大镜头，保证棋子/地块可读
  board.zoomBoost = scale < 0.42 ? 1.4 : 1
}
window.addEventListener("resize", fitBoard)
window.addEventListener("orientationchange", () => setTimeout(fitBoard, 250))

// ---------------- 顶部按钮 ----------------
$("#btn-sound").onclick = () => {
  sound.enabled = !sound.enabled
  $("#btn-sound").textContent = sound.enabled ? "🔊" : "🔇"
}
// 镜头跟随开关 + 拖动/缩放视角
function syncCamBtn() { $("#btn-cam").textContent = board.camEnabled ? "🎥" : "📷" }
board.camEnabled = localStorage.getItem("mono_cam") !== "0"
syncCamBtn()
// 玩家一旦拖动/缩放，就切到手动视角，直到再次点 🎥 恢复跟随
board.onCamDisabled = () => {
  syncCamBtn()
  localStorage.setItem("mono_cam", "0")
  ui.toast("手动视角：拖动平移 · 缩放用滚轮/双指 · 旋转俯仰用右键/Shift 拖动或双指扭转/上下拖 · 点 🎥 恢复", "info", 3600)
}
board.enableDrag()
$("#btn-cam").onclick = () => {
  board.setCamEnabled(!board.camEnabled)
  localStorage.setItem("mono_cam", board.camEnabled ? "1" : "0")
  syncCamBtn()
  ui.toast(board.camEnabled ? "镜头跟随：开（视角已复位）" : "镜头跟随：关，可自由拖动/缩放/旋转视角", "info", 1800)
}
$("#btn-log").onclick = () => ui.toggleLog()
$("#log-close").onclick = () => ui.toggleLog(false)
$("#btn-help").onclick = () => ui.showHelp()
$("#btn-exit").onclick = () => {
  if (!confirm("确定退出房间吗？")) return
  net.send({ type: "leave" })
  localStorage.removeItem("mono_pid")
  localStorage.removeItem("mono_room")
  net.close()
  location.reload()
}
$("#btn-again").onclick = () => {
  net.send({ type: "leave" })
  localStorage.removeItem("mono_pid")
  localStorage.removeItem("mono_room")
  net.close()
  location.reload()
}

// ---------------- 计时器 ----------------
setInterval(() => {
  if (!S || S.phase === "lobby" || S.phase === "ended") return
  deadlineLeft = Math.max(0, deadlineLeft - 1)
  const wrap = $("#hud-timer-wrap")
  const ring = $("#timer-ring")
  wrap.style.visibility = "visible"
  $("#hud-timer").textContent = deadlineLeft
  ring.style.strokeDashoffset = String(97.4 * (1 - deadlineLeft / 60))
  wrap.classList.toggle("warn", deadlineLeft <= 10)
}, 1000)

// ---------------- 大厅回调 ----------------
ui.initLobby({
  myPid,
  onCreate: (name) => {
    if (!name) { ui.toast("先给自己起个响亮的名字吧", "warn"); return }
    leavingRoom = false
    roomCode = null
    net.connect({ type: "hello", room: null, name, pid: null })
    waitWelcome()
  },
  onJoin: (name, code) => {
    if (!name) { ui.toast("先给自己起个响亮的名字吧", "warn"); return }
    leavingRoom = false
    roomCode = code
    net.connect({ type: "hello", room: code, name, pid: null })
    waitWelcome()
  },
  onCopy: (code) => {
    navigator.clipboard?.writeText(code).then(() => ui.toast("房间号已复制 " + code, "good"))
  },
  onAddBot: () => net.send({ type: "add_bot" }),
  onReady: () => {
    const me = S?.players.find(p => p.pid === myPid)
    net.send({ type: "ready", val: !(me && me.ready) })
  },
  onStart: () => net.send({ type: "start" }),
  onSetting: (k, v) => net.send({ type: "settings", settings: { [k]: v } }),
  onLeaveRoom: () => {
    if (!confirm("确定退出房间吗？")) return
    leavingRoom = true
    net.send({ type: "quit" })   // 主动退出，服务端立即释放座位
    net.close()
    localStorage.removeItem("mono_pid")
    localStorage.removeItem("mono_room")
    myPid = null
    roomCode = null
    inRoom = false
    S = null
    lastSeq = 0
    deadlineLeft = 0
    ui.showLobbyEntry()
    showLobby()
    ui.toast("已退出房间", "info")
  },
})
ui.setRemoveBotHandler((pid) => net.send({ type: "remove_bot", bot: pid }))

function waitWelcome() {
  // 等待 welcome 后由 state 渲染大厅房间面板
  const t0 = Date.now()
  const timer = setInterval(() => {
    if (inRoom) { clearInterval(timer); return }
    if (Date.now() - t0 > 6000) { clearInterval(timer); ui.toast("连接失败，请重试", "bad") }
  }, 300)
}

// ---------------- 启动 ----------------
board.buildDiceFaces(board.diceA)
board.buildDiceFaces(board.diceB)
showLobby()
window.__monoDebug = { get net() { return net }, get S() { return S }, get myPid() { return myPid }, get roomCode() { return roomCode } }

// 断线重连：本地存有 pid/room 则自动重进
if (myPid && roomCode) {
  net.connect({ type: "hello", room: roomCode, name: localStorage.getItem("mono_name") || "玩家", pid: myPid })
  waitWelcome()
}
