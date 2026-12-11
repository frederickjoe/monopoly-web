// UI：大厅、玩家面板、操作条、弹窗、提示
import { fmtMoney } from "./board.js"

export const $ = (sel) => document.querySelector(sel)

const GROUP_COLORS = {
  brown: "#8d6e63", lightblue: "#7ec8e3", pink: "#e0568e", orange: "#f39c12",
  red: "#e74c3c", yellow: "#f7d154", green: "#27ae60", darkblue: "#2c5aa0",
}
const RAIL_COLOR = "#5d6d7e"
const UTIL_COLOR = "#7f8c8d"
const TAX_COLOR = "#95a5a6"

export function tileColor(t) {
  if (t.group) return GROUP_COLORS[t.group]
  if (t.type === "rail") return RAIL_COLOR
  if (t.type === "util") return UTIL_COLOR
  return TAX_COLOR
}

// ============ 大厅 ============
export function initLobby({ myPid, onCreate, onJoin, onCopy, onAddBot, onReady, onStart, onRemoveBot, onSetting, onLeaveRoom }) {
  const saved = localStorage.getItem("mono_name") || ""
  $("#inp-name").value = saved
  $("#btn-create").onclick = () => { saveName(); onCreate($("#inp-name").value.trim()) }
  $("#btn-join").onclick = () => {
    saveName()
    const code = $("#inp-code").value.trim().toUpperCase()
    if (code.length !== 4) { $("#field-code").style.display = ""; $("#inp-code").focus(); return }
    onJoin($("#inp-name").value.trim(), code)
  }
  $("#inp-code").addEventListener("keydown", e => { if (e.key === "Enter") $("#btn-join").click() })
  $("#inp-name").addEventListener("keydown", e => { if (e.key === "Enter") $("#btn-create").click() })
  $("#btn-copy").onclick = () => onCopy($("#room-code").textContent)
  $("#btn-addbot").onclick = () => onAddBot()
  $("#btn-ready").onclick = () => onReady()
  $("#btn-start").onclick = () => onStart()
  $("#btn-leave-room").onclick = () => onLeaveRoom()
  for (const b of document.querySelectorAll("#seg-money button")) {
    b.onclick = () => onSetting("start_money", Number(b.dataset.v))
  }
  $("#field-code").style.display = "none"
}

function saveName() {
  const v = $("#inp-name").value.trim()
  if (v) localStorage.setItem("mono_name", v)
}

export function showRoomPanel(code) {
  $("#lobby-entry").style.display = "none"
  $("#lobby-room").style.display = ""
  $("#room-code").textContent = code
}

// 退出房间后回到昵称/房间号入口
export function showLobbyEntry() {
  $("#lobby-room").style.display = "none"
  $("#lobby-entry").style.display = ""
}

export function renderLobby(state, myPid) {
  const slots = $("#player-slots")
  slots.innerHTML = ""
  const ps = state.players
  for (let i = 0; i < Math.max(4, Math.ceil(ps.length / 2) * 2); i++) {
    if (i >= 6) break
    const p = ps[i]
    const slot = document.createElement("div")
    if (!p) {
      slot.className = "slot empty"
      slot.textContent = "等待玩家加入…"
    } else {
      slot.className = "slot"
      const tags = []
      if (p.is_host) tags.push(`<span class="tag host">房主</span>`)
      if (p.is_bot) tags.push(`<span class="tag">电脑</span>`)
      if (p.ready) tags.push(`<span class="tag ready">已准备</span>`)
      if (!p.is_bot && !p.connected) tags.push(`<span class="tag off">重连中…</span>`)
      slot.innerHTML = `
        <div class="ava" style="color:${p.color}">${p.emoji}</div>
        <div class="nm">${escapeHtml(p.name)}</div>${tags.join("")}
        ${(p.is_bot && p.pid !== myPid && state.host_pid === myPid) ? `<button class="kick" data-kick="${p.pid}" title="移除">✖</button>` : ""}`
    }
    slots.appendChild(slot)
  }
  for (const b of slots.querySelectorAll("[data-kick]")) b.onclick = () => onRemoveBotLocal(b.dataset.kick)
  const me = ps.find(p => p.pid === myPid)
  const readyBtn = $("#btn-ready")
  if (me) {
    readyBtn.textContent = me.ready ? "取消准备" : "准备"
    readyBtn.className = "btn " + (me.ready ? "gray" : "green")
  }
  const host = state.host_pid === myPid
  $("#btn-addbot").style.display = host ? "" : "none"
  $("#btn-start").disabled = !host || ps.length < 2 || !ps.every(p => p.ready || p.is_bot)
  $("#btn-start").textContent = ps.length < 2 ? "至少 2 名玩家" : "开始对局"
  $("#room-settings").style.visibility = host ? "visible" : "hidden"
  for (const b of document.querySelectorAll("#seg-money button")) {
    b.classList.toggle("on", Number(b.dataset.v) === state.settings.start_money)
  }
}

let _removeBotCb = null
export function setRemoveBotHandler(cb) { _removeBotCb = cb }
function onRemoveBotLocal(pid) { _removeBotCb && _removeBotCb(pid) }

// ============ 玩家面板 ============
const shownCash = new Map()  // pid -> 数值动画句柄

export function renderPlayers(state, myPid, colL) {
  const ps = state.players
  colL.innerHTML = ""
  ps.forEach((p) => {
    const card = document.createElement("div")
    card.className = "pcard" + (p.pid === state.turn_pid ? " active" : "") + (p.bankrupt ? " dead" : "")
    card.style.setProperty("--pc", p.color)
    card.dataset.pid = p.pid
    const chips = ownedChips(state, p.pid)
    const badges = []
    if (p.in_jail) badges.push(`<span class="badge-jail">⛓️</span>`)
    if (p.get_out_cards) badges.push(`<span title="出狱许可证">🎫${p.get_out_cards > 1 ? p.get_out_cards : ""}</span>`)
    card.innerHTML = `
      <div class="prow1">
        <div class="ava">${p.emoji}${p.pid === state.host_pid ? '<span class="crown">👑</span>' : ""}</div>
        <div class="nm">${escapeHtml(p.name)}${p.is_bot ? '<span class="mini-tag">电脑</span>' : ""}${p.pid === myPid ? '<span class="mini-tag">(你)</span>' : ""}</div>
        <div class="cash" id="cash-${p.pid}">${fmtMoney(p.money)}</div>
      </div>
      <div class="props-mini">${chips}</div>
      ${badges.length ? `<div class="badges">${badges.join("")}</div>` : ""}
      ${!p.connected && !p.bankrupt && !p.is_bot ? `<div class="offline">离线托管中</div>` : ""}
      ${(state.debt && state.debt.pid === p.pid) ? `<div class="debt-flag"></div>` : ""}`
    colL.appendChild(card)
  })
  // 现金数字补间
  for (const p of ps) tweenCash(p.pid, p.money)
}

function ownedChips(state, pid) {
  const out = []
  for (const [tidStr, ts] of Object.entries(state.tiles)) {
    if (ts.owner !== pid) continue
    const t = window.__TILES[tidStr]
    if (!t) continue
    const cls = ts.houses >= 5 ? "h5" : ts.houses > 0 ? `h${ts.houses}` : ""
    out.push(`<i class="pchip ${cls}${ts.mortgaged ? " m" : ""}" style="background:${tileColor(t)}" title="${t.name}"></i>`)
  }
  return out.join("")
}

function tweenCash(pid, target) {
  const el = document.getElementById("cash-" + pid)
  if (!el) return
  const from = shownCash.has(pid) ? shownCash.get(pid) : target
  if (from === target) { el.textContent = fmtMoney(target); return }
  shownCash.set(pid, target)
  const diff = target - from
  el.classList.remove("gain", "lose")
  void el.offsetWidth
  el.classList.add(diff > 0 ? "gain" : "lose")
  const t0 = performance.now(), dur = 700
  function step(now) {
    const k = Math.min(1, (now - t0) / dur)
    const v = Math.round(from + diff * (1 - Math.pow(1 - k, 3)))
    el.textContent = fmtMoney(v)
    if (k < 1 && shownCash.get(pid) === target) requestAnimationFrame(step)
  }
  requestAnimationFrame(step)
}

// ============ 操作条 ============

// 单个地块是否满足盖房条件：同色系全部持有、本组无抵押、尚未升到酒店
export function canBuildTile(state, myPid, tid) {
  const ts = state.tiles[String(tid)]
  const t = window.__TILES[String(tid)]
  if (!ts || ts.owner !== myPid) return false
  if (!t || t.type !== "prop" || ts.houses >= 5 || ts.mortgaged) return false
  const members = window.__GROUPS[t.group] || []
  if (!members.length || members.some(x => state.tiles[String(x)].owner !== myPid)) return false
  return !members.some(x => state.tiles[String(x)].mortgaged)
}

export function countBuildable(state, myPid) {
  let n = 0
  for (const tid of Object.keys(state.tiles)) if (canBuildTile(state, myPid, tid)) n++
  return n
}

export function renderActions(state, myPid, handlers) {
  const area = $("#action-area")
  const ind = $("#turn-indicator")
  area.innerHTML = ""
  const me = state.players.find(p => p.pid === myPid)
  if (!me) return
  const myTurn = state.turn_pid === myPid && !me.bankrupt
  const cur = state.players.find(p => p.pid === state.turn_pid)
  const ph = state.phase

  let who = "等待中", what = ""
  if (ph === "turn" || ph === "buy" || ph === "jail" || ph === "debt") {
    who = cur ? `${cur.emoji} ${escapeHtml(cur.name)}` : ""
    const fresh = cur && Number(state.dice[0]) === 0
    what = ph === "turn" ? (fresh ? "等待掷骰（也可先经营资产）" : (state.my_extra ? "双数奖励，再掷一次" : "经营阶段，可点自己的地块盖房/抵押")) :
      ph === "buy" ? "决定是否购买地产" :
      ph === "jail" ? "监狱抉择" :
      ph === "debt" ? `需要筹款 ${fmtMoney(state.debt.amount)}` : ""
  } else if (ph === "ended") { who = "🏁 对局结束" }
  ind.innerHTML = cur ? `<span class="dot" style="--tc:${cur.color}"></span><div><div class="who">${who}</div><div class="what">${what}</div></div>` : ""

  if (ph === "ended") return
  if (me.bankrupt) { area.innerHTML = `<span class="hint">💀 你已破产，观战中…</span>`; return }

  if (ph === "turn" && myTurn) {
    const fresh = Number(state.dice[0]) === 0
    if (fresh) {
      addBtn(area, "🎲 掷骰子", "gold", handlers.roll)
    } else {
      if (state.my_extra) addBtn(area, "🎲 再掷一次", "gold", handlers.roll)
      addBtn(area, "➡️ 结束回合", "gray", handlers.endTurn)
    }
    // 掷骰前后都可以经营；能盖房时直接把数量写在按钮上，避免玩家找不到入口
    const buildable = countBuildable(state, myPid)
    addBtn(area, buildable ? `🛠 经营资产（${buildable} 处可盖房）` : "🛠 经营资产", "blue", handlers.manageOverview)
  } else if (ph === "buy" && myTurn) {
    const t = window.__TILES[state.buy_tile]
    const canBuy = me.money >= t.price
    addBtn(area, `✅ 买下【${t.name}】 ${fmtMoney(t.price)}`, canBuy ? "green" : "gray", handlers.buy, !canBuy)
    addBtn(area, "❌ 放弃", "gray", handlers.decline)
    addBtn(area, "🛠 经营资产", "blue", handlers.manageOverview)
  } else if (ph === "jail" && myTurn) {
    addBtn(area, "💰 交保释 ￥500", "gold", () => handlers.jail("pay"), me.money < 500)
    if (me.get_out_cards > 0) addBtn(area, "🎫 使用出狱许可证", "green", () => handlers.jail("card"))
    addBtn(area, "🎲 掷双数越狱", "blue", () => handlers.jail("roll"))
  } else if (ph === "debt" && state.debt && state.debt.pid === myPid) {
    addBtn(area, `💸 结算 ${fmtMoney(state.debt.amount)}`, "red", handlers.settle)
    area.insertAdjacentHTML("beforeend", `<span class="hint">现金不足！点击自己的地块变卖资产（拆房/抵押）</span>`)
  }
}

function addBtn(area, text, cls, fn, disabled = false) {
  const b = document.createElement("button")
  b.className = "btn " + cls
  b.textContent = text
  b.disabled = disabled
  b.onclick = fn
  area.appendChild(b)
}

// ============ 地产详情弹窗 ============
export function showTileModal(t, ts, opts) {
  const card = $("#tile-card")
  const owner = opts.state.players.find(p => p.pid === ts.owner)
  const rentRows = rentTable(t, ts, opts.state)
  const acts = []
  const myTurn = opts.state.turn_pid === opts.myPid
  const mine = ts.owner === opts.myPid
  if (opts.canBuy) {
    acts.push(`<button class="btn green" data-act="buy" ${opts.myMoney < t.price ? "disabled" : ""}>买下 ${fmtMoney(t.price)}</button>`)
    acts.push(`<button class="btn gray" data-act="decline">放弃</button>`)
  }
  if (mine && myTurn && ["turn", "buy", "debt", "jail"].includes(opts.state.phase)) {
    if (t.type === "prop" && ts.houses < 5) {
      // 盖房条件不满足时也保留按钮并说明原因，避免玩家以为没有这个功能
      const reason = !opts.groupComplete
        ? `需集齐同色系 ${opts.groupOwned}/${opts.groupSize}`
        : opts.groupMortgaged ? "同色系有抵押，请先赎回"
        : opts.myMoney < opts.houseCost ? "现金不足" : ""
      acts.push(`<button class="btn green" data-act="build" ${reason ? "disabled" : ""}>盖房 ${fmtMoney(opts.houseCost)}${reason ? `（${reason}）` : ""}</button>`)
    }
    if (t.type === "prop" && ts.houses > 0)
      acts.push(`<button class="btn blue" data-act="sell_house">拆房 +${fmtMoney(opts.houseCost / 2)}</button>`)
    if (!ts.mortgaged && ts.houses === 0)
      acts.push(`<button class="btn gray" data-act="mortgage">抵押 +${fmtMoney(t.price / 2)}</button>`)
    if (ts.mortgaged)
      acts.push(`<button class="btn gold" data-act="unmortgage" ${opts.myMoney < Math.floor(t.price / 2 * 1.1) ? "disabled" : ""}>赎回 −${fmtMoney(Math.floor(t.price / 2 * 1.1))}</button>`)
  } else if (mine && t.type === "prop" && !myTurn) {
    acts.push(`<span class="hint">轮到你行动时才能盖房 / 抵押</span>`)
  }
  card.innerHTML = `
    <div class="tc-head" style="--g:${tileColor(t)};background:${tileColor(t)}">
      <span>${t.name}</span><small>${typeName(t.type)}</small>
    </div>
    <div class="tc-body">
      <div class="tc-row"><span>所属</span><b>${ts.owner ? `${owner ? owner.emoji + " " + escapeHtml(owner.name) : "未知"}` : "无主"}</b></div>
      ${ts.mortgaged ? `<div class="tc-row"><span>状态</span><b style="color:#e74c3c">已抵押</b></div>` : ""}
      ${t.type === "prop" ? `<div class="tc-row"><span>建筑</span><b>${ts.houses === 5 ? "🏨 酒店" : ts.houses ? "🏠 ×" + ts.houses : "空地"}</b></div>` : ""}
      ${rentRows}
    </div>
    ${acts.length ? `<div class="tc-acts">${acts.join("")}</div>` : ""}
  `
  card.querySelectorAll("[data-act]").forEach(b => {
    b.onclick = () => { hideTileModal(); opts.onAct(b.dataset.act, t.id) }
  })
  $("#tile-modal").classList.remove("hidden")
}

function typeName(ty) {
  return { prop: "地产", rail: "交通枢纽", util: "公用事业", tax: "税收", chance: "机会", fate: "命运", go: "起点", jail: "监狱", parking: "免费停车", gotojail: "入狱" }[ty] || ""
}

function rentTable(t, ts, state) {
  const rows = []
  if (t.type === "prop") {
    const names = ["基础租金", "一栋房屋", "两栋房屋", "三栋房屋", "四栋房屋", "酒店"]
    const base = t.rent[0]
    const dbl = ts.owner && !ts.mortgaged && groupFull(state, t.group, ts.owner) && ts.houses === 0
    t.rent.forEach((v, i) => {
      rows.push(`<div class="tc-row ${i === 0 && dbl ? "hl" : ""}"><span>${names[i]}</span><b>${fmtMoney(i === 0 && dbl ? v * 2 : v)}${i === 0 && dbl ? "（垄断×2）" : ""}</b></div>`)
    })
    rows.push(`<div class="rent-bar"><i style="width:${Math.min(100, t.rent[5] / 200)}%"></i></div>`)
  } else if (t.type === "rail") {
    const n = [5, 15, 25, 35].filter(x => state.tiles[x].owner === ts.owner).length
    ;[250, 500, 1000, 2000].forEach((v, i) => rows.push(`<div class="tc-row ${i + 1 === n ? "hl" : ""}"><span>拥有 ${i + 1} 个车站</span><b>${fmtMoney(v)}</b></div>`))
  } else if (t.type === "util") {
    rows.push(`<div class="tc-row"><span>拥有一家</span><b>骰子点数 × 4</b></div>`)
    rows.push(`<div class="tc-row"><span>两家全占</span><b>骰子点数 × 10</b></div>`)
  } else if (t.type === "tax") {
    rows.push(`<div class="tc-row"><span>应缴税额</span><b>${fmtMoney(t.amount)}</b></div>`)
  } else if (t.price) {
    rows.push(`<div class="tc-row"><span>购入价格</span><b>${fmtMoney(t.price)}</b></div>`)
  }
  return rows.join("")
}

function groupFull(state, group, pid) {
  return window.__GROUPS[group].every(tid => state.tiles[String(tid)].owner === pid)
}

export function hideTileModal() { $("#tile-modal").classList.add("hidden") }

// ============ 玩家详情弹窗 ============
export function showPlayerModal(state, pid) {
  const p = state.players.find(x => x.pid === pid)
  if (!p) return
  const el = $("#player-detail")
  const owns = []
  for (const [tidStr, ts] of Object.entries(state.tiles)) {
    if (ts.owner !== pid) continue
    const t = window.__TILES[tidStr]
    if (!t) continue
    const bld = ts.houses === 5 ? "🏨" : ts.houses ? "🏠×" + ts.houses : "🈳"
    owns.push({ t, ts, bld })
  }
  owns.sort((a, b) => a.t.id - b.t.id)
  const net = p.money + owns.reduce((s, o) => s + (o.ts.mortgaged ? o.t.price / 2 : o.t.price) + (o.ts.houses === 5 ? 5 : o.ts.houses) * (HOUSE_COSTS[o.t.group] || 0), 0)
  const status = p.bankrupt ? `<span style="color:#e74c3c">💀 已破产</span>`
    : state.debt?.pid === pid ? `<span style="color:#e74c3c">⚠️ 资不抵债，筹款中</span>`
    : p.in_jail ? `<span style="color:#f39c12">⛓️ 监禁中（第 ${p.jail_turns + 1} 轮）</span>`
    : state.turn_pid === pid ? `<span style="color:#27ae60">▶️ 行动中</span>` : `正常`
  el.innerHTML = `
    <div class="tc-head" style="background:${p.color}">
      <span>${p.emoji} ${escapeHtml(p.name)}</span>
      <small>${p.is_bot ? "电脑" : "玩家"}${p.pid === state.host_pid ? " · 房主" : ""}</small>
    </div>
    <div class="tc-body">
      <div class="tc-row"><span>现金</span><b style="color:#7ee2a0">${fmtMoney(p.money)}</b></div>
      <div class="tc-row"><span>净资产</span><b style="color:var(--gold)">${fmtMoney(net)}</b></div>
      <div class="tc-row"><span>状态</span><b>${status}</b></div>
      ${p.get_out_cards ? `<div class="tc-row"><span>出狱许可证</span><b>🎫 ×${p.get_out_cards}</b></div>` : ""}
      <div class="tc-row"><span>地产</span><b>${owns.length} 处 / 40</b></div>
      ${owns.length ? `<div class="own-list">${owns.map(o => `
        <div class="own-row${o.ts.mortgaged ? " mort" : ""}">
          <i style="background:${tileColor(o.t)}"></i>
          <span class="on">${o.t.name}</span>
          <span class="ob">${o.ts.mortgaged ? "已抵押" : o.bld}</span>
        </div>`).join("")}</div>`
      : `<div class="own-empty">名下暂无地产</div>`}
    </div>`
  $("#player-modal").classList.remove("hidden")
}

export function hidePlayerModal() { $("#player-modal").classList.add("hidden") }

const HOUSE_COSTS = { brown: 500, lightblue: 500, pink: 1000, orange: 1000, red: 1500, yellow: 1500, green: 2000, darkblue: 2000 }

// ============ 卡牌 / 结算 / 规则弹窗 ============
export function showCardModal(deck, text) {
  const el = $("#card-modal")
  $("#card-3d").innerHTML = `
    <div class="card-face ${deck}">
      <div class="card-type">${deck === "chance" ? "机 会" : "命 运"}</div>
      <div class="card-big-icon">${deck === "chance" ? "❓" : "🎴"}</div>
      <div class="card-text">${escapeHtml(text)}</div>
    </div>`
  el.classList.remove("hidden")
  setTimeout(() => el.classList.add("hidden"), 2500)
}

export function showGameOver(ranking) {
  const el = $("#over-modal")
  $("#over-ranking").innerHTML = ranking.map((r, i) => `
    <div class="rank-row ${i === 0 ? "w1" : ""}">
      <span class="rk">${["🥇", "🥈", "🥉", "4️⃣", "5️⃣", "6️⃣"][i] || i + 1}</span>
      <span class="nm">${escapeHtml(r.name)}</span>
      <span class="net">${fmtMoney(r.net)}</span>
    </div>`).join("")
  $("#over-title").textContent = `🏆 ${ranking[0].name} 获胜！`
  el.classList.remove("hidden")
  confetti(el)
}

function confetti(container) {
  const colors = ["#e74c3c", "#f1c40f", "#2ecc71", "#3498db", "#9b59b6", "#e67e22", "#fd79a8"]
  for (let i = 0; i < 60; i++) {
    const c = document.createElement("i")
    c.className = "confetti"
    c.style.left = Math.random() * 100 + "%"
    c.style.background = colors[i % colors.length]
    c.style.animationDelay = (Math.random() * 2.5) + "s"
    c.style.animationDuration = (2.6 + Math.random() * 2.4) + "s"
    c.style.transform = `rotate(${Math.random() * 360}deg)`
    if (Math.random() > 0.5) c.style.borderRadius = "50%"
    container.appendChild(c)
    setTimeout(() => c.remove(), 6500)
  }
}

export function showHelp() { $("#help-modal").classList.remove("hidden") }

// ============ 提示 / 浮字 / 日志 ============
export function toast(text, kind = "info", ms = 2400) {
  const t = document.createElement("div")
  t.className = "toast " + kind
  t.textContent = text
  $("#toasts").appendChild(t)
  setTimeout(() => t.classList.add("fadeout"), ms - 400)
  setTimeout(() => t.remove(), ms)
}

export function floater(tileXY, text, cls = "plus") {
  const f = document.createElement("div")
  f.className = "floater " + cls
  f.textContent = text
  f.style.left = tileXY.x + "px"
  f.style.top = tileXY.y + "px"
  document.getElementById("floaters").appendChild(f)
  setTimeout(() => f.remove(), 1700)
}

export function logLine(entry) {
  const list = $("#log-list")
  const d = document.createElement("div")
  d.className = entry.kind
  d.textContent = entry.text
  list.appendChild(d)
  while (list.children.length > 120) list.firstChild.remove()
  list.scrollTop = list.scrollHeight
}

export function toggleLog(force) {
  $("#log-panel").classList.toggle("hidden", force === undefined ? undefined : !force)
}

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]))
}
