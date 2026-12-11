// 棋盘几何与 DOM 渲染（2.5D 平面坐标系）
export const N = 11
export const CELL = 88
export const BOARD = CELL * N

// 格子在 11x11 网格中的 (col,row)：0 起点在右下角
export function tileRC(i) {
  if (i <= 10) return { c: 10 - i, r: 10 }
  if (i <= 19) return { c: 0, r: 10 - (i - 10) }
  if (i === 20) return { c: 0, r: 0 }
  if (i <= 29) return { c: i - 20, r: 0 }
  if (i === 30) return { c: 10, r: 0 }
  return { c: 10, r: i - 30 }
}

// 格子中心在棋盘平面坐标（px）
export function tileXY(i) {
  const { c, r } = tileRC(i)
  return { x: c * CELL + CELL / 2, y: r * CELL + CELL / 2 }
}

export function sideOf(i) {
  if (i <= 10) return "b"
  if (i <= 19) return "l"
  if (i <= 29) return "t"
  return "r"
}

const TILE_META = {
  go:      { icon: "🏁", sub: "GO 领薪" },
  jail:    { icon: "🚔", sub: "监狱" },
  parking: { icon: "🎁", sub: "免费停车" },
  gotojail:{ icon: "👮", sub: "即刻入狱" },
  chance:  { icon: "❓", sub: "机会" },
  fate:    { icon: "🎴", sub: "命运" },
  rail:    { icon: "🚉" },
  util:    { icon: "💡" },
  tax:     { icon: "🧾" },
}

export function fmtMoney(v) {
  return "￥" + Number(v).toLocaleString("en-US")
}

export class Board {
  constructor(root) {
    this.root = root.querySelector("#board3d")
    this.tilesEl = root.querySelector("#tiles")
    this.bldsEl = root.querySelector("#buildings")
    this.tokensEl = root.querySelector("#tokens")
    this.centerEl = root.querySelector("#board-center")
    this.diceA = root.querySelector("#dice-a")
    this.diceB = root.querySelector("#dice-b")
    this.bannerEl = root.querySelector("#bc-banner")
    this.tiles = new Map()      // id -> element
    this.tokens = new Map()     // pid -> element
    this.bldMap = new Map()     // tid -> [elements]
    this.tokenPos = new Map()   // pid -> tile id
    this.groupColors = {}
    this.centerEl.style.left = CELL + "px"
    this.centerEl.style.top = CELL + "px"
    this.centerEl.style.width = (BOARD - CELL * 2) + "px"
    this.centerEl.style.height = (BOARD - CELL * 2) + "px"
  }

  buildBoard(defTiles, groupColors) {
    this.groupColors = groupColors
    this.tilesEl.innerHTML = ""
    this.tiles.clear()
    for (const t of defTiles) {
      const el = document.createElement("div")
      const side = sideOf(t.id)
      const { c, r } = tileRC(t.id)
      el.className = "tile"
      el.dataset.id = t.id
      el.style.left = c * CELL + "px"
      el.style.top = r * CELL + "px"
      if ([0, 10, 20, 30].includes(t.id)) {
        el.classList.add("corner", "t-" + t.type)
        const meta = TILE_META[t.type] || {}
        el.innerHTML = `<div class="tlabel"><div class="ticon">${meta.icon || ""}</div><div class="tsub">${meta.sub || t.name}</div></div>`
      } else {
        el.classList.add("sd-" + side)
        const meta = TILE_META[t.type] || {}
        const g = t.group ? `style="--g:${groupColors[t.group] || "#888"}"` : ""
        const band = (t.type === "prop" || t.type === "rail" || t.type === "util") ? `<div class="band" ${g}></div>` : ""
        const body = t.type === "prop"
          ? `<div class="tlabel rot-${side}"><div class="tname">${t.name}</div><div class="tprice">${fmtMoney(t.price)}</div></div>`
          : `<div class="tlabel rot-${side}"><div class="ticon">${meta.icon || ""}</div><div class="tname">${t.name}</div>${t.price ? `<div class="tprice">${fmtMoney(t.price)}</div>` : ""}</div>`
        el.innerHTML = band + body
      }
      this.tilesEl.appendChild(el)
      this.tiles.set(t.id, el)
    }
  }

  tileEl(id) { return this.tiles.get(id) }

  // ---------- 棋子 ----------
  syncTokens(players) {
    for (const p of players) {
      let el = this.tokens.get(p.pid)
      if (!el) {
        el = document.createElement("div")
        el.className = "token"
        el.style.setProperty("--pc", p.color)
        el.innerHTML = `<div class="shadow"></div><div class="disc">${p.emoji}</div>`
        el.title = p.name
        this.tokens.set(p.pid, el)
        this.tokensEl.appendChild(el)
      }
      el.classList.toggle("dead", p.bankrupt)
      el.classList.toggle("jail", p.in_jail && !p.bankrupt)
      const old = this.tokenPos.get(p.pid)
      this.tokenPos.set(p.pid, p.pos)
      // 位置变化：暂缓跳格，等待 move 动画接管（900ms 兜底直接跳格，如入狱传送）
      if (old !== undefined && old !== p.pos && !(this.animating && this.animating.has(p.pid))) {
        this.holdToken(p.pid, 900)
      }
    }
    this.layoutTokens()
  }

  // 冻结某棋子的视觉位置（移动动画开始前/期间，防止状态快照把它瞬移到终点）
  holdToken(pid, autoReleaseMs = 0) {
    if (!this.animating) this.animating = new Set()
    if (this.animating.has(pid) && !autoReleaseMs) return
    this.animating.add(pid)
    if (autoReleaseMs) {
      this._holds ??= new Map()
      clearTimeout(this._holds.get(pid))
      this._holds.set(pid, setTimeout(() => {
        this.animating.delete(pid)
        this.layoutTokens()
      }, autoReleaseMs))
    }
  }

  // 手动解冻（move 动画被队列丢弃时的兜底）
  releaseHold(pid) {
    if (!this.animating?.has(pid)) return
    this.animating.delete(pid)
    clearTimeout(this._holds?.get(pid))
    this._holds?.delete(pid)
    this.layoutTokens()
  }

  layoutTokens(respectAnim = true) {
    const groups = new Map()
    for (const [pid, pos] of this.tokenPos) {
      if (respectAnim && this.animating?.has(pid)) continue
      if (!groups.has(pos)) groups.set(pos, [])
      groups.get(pos).push(pid)
    }
    for (const [pos, pids] of groups) {
      const { x, y } = tileXY(pos)
      pids.forEach((pid, i) => {
        const el = this.tokens.get(pid)
        if (!el) return
        let ox = 0, oy = 0
        if (pids.length > 1) {
          const ang = (i / pids.length) * Math.PI * 2 - Math.PI / 2
          const rad = 15
          ox = Math.cos(ang) * rad
          oy = Math.sin(ang) * rad
        }
        el.style.left = (x + ox) + "px"
        el.style.top = (y + oy) + "px"
        el.style.zIndex = String(100 + i)
      })
    }
  }

  setActiveToken(pid) {
    for (const [p, el] of this.tokens) el.classList.toggle("active", p === pid)
  }

  async moveToken(pid, path, stepMs = 155) {
    const el = this.tokens.get(pid)
    if (!el) return
    if (!this.animating) this.animating = new Set()
    // 动画自己管理生命周期，取消自动释放定时器
    clearTimeout(this._holds?.get(pid))
    this._holds?.delete(pid)
    this.animating.add(pid)
    try {
      for (const tid of path) {
        this.tokenPos.set(pid, tid)
        const { x, y } = tileXY(tid)
        el.style.left = x + "px"
        el.style.top = y + "px"
        el.classList.remove("hop")
        void el.offsetWidth
        el.classList.add("hop")
        this.layoutTokens()
        await sleep(stepMs)
      }
    } finally {
      this.animating.delete(pid)
      this.layoutTokens()
    }
  }

  // ---------- 建筑 ----------
  syncBuildings(tilesState) {
    for (const [tidStr, ts] of Object.entries(tilesState)) {
      const tid = Number(tidStr)
      this.renderBld(tid, ts.houses)
    }
  }

  renderBld(tid, houses) {
    const key = tid
    const old = this.bldMap.get(key)
    if (old) { old.forEach(e => e.remove()); this.bldMap.delete(key) }
    if (!houses) return
    const side = sideOf(tid)
    const base = tileXY(tid)
    const els = []
    const t = this.tiles.get(tid)
    if (!t) return
    if (houses === 5) {
      els.push(this._box(base.x - 15, base.y - 15, 30, 20, true))
    } else {
      for (let i = 0; i < houses; i++) {
        let x, y
        if (side === "b") { x = base.x - CELL / 2 + 7 + i * 19; y = base.y - CELL / 2 + 6 }
        else if (side === "t") { x = base.x - CELL / 2 + 7 + i * 19; y = base.y + CELL / 2 - 22 }
        else if (side === "l") { x = base.x + CELL / 2 - 22; y = base.y - CELL / 2 + 7 + i * 19 }
        else { x = base.x - CELL / 2 + 6; y = base.y - CELL / 2 + 7 + i * 19 }
        els.push(this._box(x, y, 16, 13, false))
      }
    }
    els.forEach(e => { this.bldsEl.appendChild(e) })
    const last = els[els.length - 1]
    if (last) last.classList.add("pop")
    this.bldMap.set(key, els)
  }

  _box(x, y, s, h, hotel) {
    const el = document.createElement("div")
    el.className = "bld" + (hotel ? " hotel" : "")
    el.style.left = x + "px"
    el.style.top = y + "px"
    el.style.width = s + "px"
    el.style.height = s + "px"
    el.innerHTML =
      `<div class="face f-top" style="inset:0;transform:translateZ(${h}px)"></div>` +
      `<div class="face f-sw" style="left:0;top:${s}px;width:${s}px;height:${h}px;transform-origin:top;transform:rotateX(90deg)"></div>` +
      `<div class="face f-se" style="left:${s}px;top:0;width:${h}px;height:${s}px;transform-origin:left;transform:rotateY(-90deg)"></div>`
    return el
  }

  // ---------- 镜头 ----------
  setFit(scale) {
    this.fitBase = scale
    this.root.style.setProperty("--fit", scale.toFixed(3))
  }

  camEnabled = true

  setCam(x, y, zoom) {
    this.root.style.setProperty("--cam-x", x.toFixed(1) + "px")
    this.root.style.setProperty("--cam-y", y.toFixed(1) + "px")
    this.root.style.setProperty("--cam-zoom", zoom.toFixed(3))
  }

  // 跟随棋盘平面上某点（部分偏移，保留环境感）
  camTo(planeX, planeY, zoom = 1.5) {
    if (!this.camEnabled) { this.camReset(); return }
    // zoomBoost: 小屏时提升跟随倍率，保证行动区域的可读性（fitBoard 里按视口设定）
    const f = (this.fitBase || 0.5) * zoom * (this.zoomBoost || 1)
    const dx = planeX - 484, dy = planeY - 484
    const sx = (dx - dy) * 0.70711 * f
    const sy = (dx + dy) * 0.35355 * f
    this.setCam(-sx * 0.9, -sy * 0.9, zoom)
  }

  camToToken(pid, zoom = 1.5) {
    // 用棋子的视觉位置（而非逻辑位置）：状态快照先于动画到达，
    // 逻辑位置已是终点，若用它会导致镜头提前看向空格子
    const el = this.tokens.get(pid)
    if (!el) return
    const x = parseFloat(el.style.left) || 484
    const y = parseFloat(el.style.top) || 484
    this.camTo(x, y, zoom)
  }

  camReset() {
    this.setCam(0, 0, 1)
  }

  // ---------- 骰子 ----------
  static diceTransform(v) {
    switch (v) {
      case 2: return "translateZ(36px) rotateX(90deg)"
      case 3: return "translateZ(36px) rotateY(-90deg)"
      case 4: return "translateZ(36px) rotateY(90deg)"
      case 5: return "translateZ(36px) rotateX(-90deg)"
      case 6: return "translateZ(36px) rotateX(180deg)"
      default: return "translateZ(36px)"
    }
  }

  buildDiceFaces(el) {
    el.innerHTML = ""
    for (let v = 1; v <= 6; v++) {
      const f = document.createElement("div")
      f.className = `face f${v}`
      f.dataset.v = v
      for (let i = 0; i < v; i++) f.appendChild(Object.assign(document.createElement("i"), { className: "pip" }))
      el.appendChild(f)
    }
  }

  async rollDice(d1, d2) {
    for (const [el, v] of [[this.diceA, d1], [this.diceB, d2]]) {
      el.classList.remove("rolling")
      void el.offsetWidth
      el.classList.add("rolling")
      el.style.transform = "translateZ(36px)"
    }
    await sleep(950)
    for (const [el] of [[this.diceA], [this.diceB]]) el.classList.remove("rolling")
    this.diceA.style.transform = Board.diceTransform(d1)
    this.diceB.style.transform = Board.diceTransform(d2)
    const tip = document.createElement("div")
    tip.className = "total-tip"
    tip.textContent = `${d1} + ${d2} = ${d1 + d2}`
    this.diceA.closest(".dice-slot").appendChild(tip)
    setTimeout(() => tip.remove(), 1500)
    await sleep(350)
  }

  banner(text) {
    if (text !== undefined) this.bannerEl.textContent = text || ""
  }

  reset() {
    this.tokensEl.innerHTML = ""
    this.bldsEl.innerHTML = ""
    this.tokens.clear()
    this.bldMap.clear()
    this.tokenPos.clear()
    this.banner("")
  }
}

export function sleep(ms) { return new Promise(r => setTimeout(r, ms)) }

// 单例：index.html 中始终存在 #game 容器
let _instance = null
export function getBoard() {
  if (!_instance) _instance = new Board(document)
  return _instance
}
export const board = getBoard()
