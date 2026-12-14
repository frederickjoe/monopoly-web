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

const ZOOM_MIN = 0.55
const ZOOM_MAX = 2.6
// 默认朝向：--yaw 是等轴方向，--tilt 是俯仰角，越小越接近正对棋盘
const BASE_YAW = 45
const TILT_DEFAULT = 50
const TILT_MIN = 22
const TILT_MAX = 70
const SPIN_MAX = 60

export class Board {
  constructor(root) {
    this.root = root.querySelector("#board3d")
    this.stage = root.querySelector("#stage")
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
    this.bldHouses = new Map()  // tid -> houses 数量（diff 用：避免快照重复触发重建/弹跳）
    this.tokenPos = new Map()   // pid -> tile id
    this.groupColors = {}
    this.centerEl.style.left = CELL + "px"
    this.centerEl.style.top = CELL + "px"
    this.centerEl.style.width = (BOARD - CELL * 2) + "px"
    this.centerEl.style.height = (BOARD - CELL * 2) + "px"
    this.setViewAngles(TILT_DEFAULT, 0)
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
    const prev = this.bldHouses.get(key) ?? 0
    const old = this.bldMap.get(key)
    // 房屋数量未变化：跳过重建。否则每个 state 快照都会销毁重建元素并
    // 重新触发 pop 弹跳动画，表现为房屋"一直在跳"
    if (old && prev === houses) return
    if (old) { old.forEach(e => e.remove()); this.bldMap.delete(key) }
    if (!houses) { this.bldHouses.delete(key); return }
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
    this.bldHouses.set(key, houses)
    const last = els[els.length - 1]
    // 仅新增建筑时弹跳（盖房/升级酒店）；拆房减量重建不弹
    if (last && houses > prev) last.classList.add("pop")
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
  camX = 0
  camY = 0
  camZoom = 1
  viewTilt = TILT_DEFAULT   // 俯仰角：越小越接近正对棋盘
  viewSpin = 0              // 玩家旋转角（叠加在等轴 45° 之上）
  onCamDisabled = null      // 手动拖动视角时回调，用于同步顶部按钮状态

  setCam(x, y, zoom) {
    this.camX = x
    this.camY = y
    this.camZoom = zoom
    this.root.style.setProperty("--cam-x", x.toFixed(1) + "px")
    this.root.style.setProperty("--cam-y", y.toFixed(1) + "px")
    this.root.style.setProperty("--cam-zoom", zoom.toFixed(3))
  }

  // 跟随棋盘平面上某点（部分偏移，保留环境感）
  camTo(planeX, planeY, zoom = 1.5) {
    // 手动视角下不抢镜头，让玩家自己拖动出来的画面保持住
    if (!this.camEnabled) return
    // zoomBoost: 小屏时提升跟随倍率，保证行动区域的可读性（fitBoard 里按视口设定）
    const f = (this.fitBase || 0.5) * zoom * (this.zoomBoost || 1)
    const dx = planeX - 484, dy = planeY - 484
    const yaw = (BASE_YAW + this.viewSpin) * Math.PI / 180
    const tilt = this.viewTilt * Math.PI / 180
    // 先按当前旋转角把平面位移转到屏幕轴，再按俯仰角压缩纵向
    const x1 = dx * Math.cos(yaw) - dy * Math.sin(yaw)
    const y1 = dx * Math.sin(yaw) + dy * Math.cos(yaw)
    const sx = x1 * f
    const sy = y1 * Math.cos(tilt) * f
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

  // 自动镜头需要回到全景时用；手动视角下不打扰玩家
  camHome() {
    if (this.camEnabled) this.camReset()
  }

  camReset() {
    this.setCam(0, 0, 1)
  }

  // 恢复默认角度 + 全景镜头
  resetView() {
    this.setCam(0, 0, 1)
    this.setViewAngles(TILT_DEFAULT, 0)
  }

  setCamEnabled(on) {
    clearTimeout(this._instantTimer)
    this.root.classList.remove("no-anim")
    this.camEnabled = !!on
    if (this.camEnabled) this.resetView()
  }

  // 玩家旋转/俯仰：tilt 越小越“正对”棋盘，spin 为绕棋盘中心的旋转增量
  setViewAngles(tilt, spin) {
    const t = Math.min(TILT_MAX, Math.max(TILT_MIN, tilt))
    const s = Math.min(SPIN_MAX, Math.max(-SPIN_MAX, spin))
    this.viewTilt = t
    this.viewSpin = s
    this.root.style.setProperty("--tilt", t.toFixed(2) + "deg")
    this.root.style.setProperty("--spin", s.toFixed(2) + "deg")
  }

  // ---------- 手动视角：拖动平移 / 滚轮·双指缩放 ----------
  _stagePoint(clientX, clientY) {
    const r = this.stage.getBoundingClientRect()
    return { x: clientX - (r.left + r.width / 2), y: clientY - (r.top + r.height / 2) }
  }

  _applyManualCam(x, y, zoom) {
    const w = this.stage?.clientWidth || 1200
    const h = this.stage?.clientHeight || 800
    const z = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom))
    this.setCam(
      Math.min(w * 0.6, Math.max(-w * 0.6, x)),
      Math.min(h * 0.6, Math.max(-h * 0.6, y)),
      z,
    )
  }

  _enterManual() {
    if (!this.camEnabled) return
    this.camEnabled = false
    try { this.onCamDisabled?.() } catch (err) { console.error(err) }
  }

  // 拖动时关掉 CSS 过渡，跟手；停手一小段时间后再恢复，交给自动镜头做平滑移动
  _instantCam() {
    this.root.classList.add("no-anim")
    clearTimeout(this._instantTimer)
    this._instantTimer = setTimeout(() => this.root.classList.remove("no-anim"), 160)
  }

  enableDrag() {
    const stage = this.stage
    if (!stage || this._dragBound) return
    this._dragBound = true
    const pointers = new Map()
    let mode = null          // 单指平移 or 双指缩放
    let moved = false

    const onMove = (e) => {
      if (!pointers.has(e.pointerId)) return
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })

      // 右键 / Shift + 拖动：旋转视角（横向转棋盘，纵向调俯仰）
      if (mode?.kind === "orbit") {
        const dx = e.clientX - mode.px, dy = e.clientY - mode.py
        if (!moved && Math.hypot(dx, dy) < 4) return
        if (!moved) {
          moved = true
          this._enterManual()
        }
        this.setViewAngles(mode.tilt + dy * 0.35, mode.spin + dx * 0.4)
        this._instantCam()
        return
      }

      if (pointers.size >= 2) {
        const pts = [...pointers.values()]
        const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1
        const mid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 }
        const ang = Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x) * 180 / Math.PI
        if (mode?.kind !== "pinch") {
          mode = { kind: "pinch", dist, mid, ang }
          moved = true
          this._enterManual()
          this._instantCam()
          return
        }
        // 横向按双指中点平移，缩放按两指距离变化；纵向留给俯仰，避免和倾斜冲突
        const dx = mid.x - mode.mid.x, dy = mid.y - mode.mid.y
        const ratio = dist / mode.dist
        const p = this._stagePoint(mid.x, mid.y)
        const nx = p.x - ratio * (p.x - (this.camX + dx))
        const ny = p.y - ratio * (p.y - this.camY)
        this._applyManualCam(nx, ny, this.camZoom * ratio)
        // 双指扭转旋转棋盘，双指上下拖动调整俯仰
        let dAng = ang - mode.ang
        if (dAng > 180) dAng -= 360
        else if (dAng < -180) dAng += 360
        if (Math.abs(dy) > 0.5 || Math.abs(dAng) > 0.05)
          this.setViewAngles(this.viewTilt - dy * 0.25, this.viewSpin + dAng)
        this._instantCam()
        mode = { kind: "pinch", dist, mid, ang }
        return
      }

      if (mode?.kind !== "pan") return
      const dx = e.clientX - mode.px, dy = e.clientY - mode.py
      if (!moved && Math.hypot(dx, dy) < 6) return
      if (!moved) {
        moved = true
        this._enterManual()
      }
      this._applyManualCam(mode.x + dx, mode.y + dy, this.camZoom)
      this._instantCam()
    }

    const onUp = (e) => {
      if (!pointers.delete(e.pointerId)) return
      if (pointers.size === 0) {
        window.removeEventListener("pointermove", onMove)
        window.removeEventListener("pointerup", onUp)
        window.removeEventListener("pointercancel", onUp)
        if (moved) this._suppressClickUntil = performance.now() + 300
        mode = null
        moved = false
        return
      }
      // 双指松开一根：剩下那根继续平移
      const p = [...pointers.values()][0]
      mode = { kind: "pan", px: p.x, py: p.y, x: this.camX, y: this.camY }
    }

    stage.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "mouse" && e.button !== 0 && e.button !== 2) return
      if (e.target.closest(".modal, button, input, textarea, select, a")) return
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (pointers.size === 1) {
        const orbit = e.pointerType === "mouse" && (e.button === 2 || e.shiftKey)
        mode = orbit
          ? { kind: "orbit", px: e.clientX, py: e.clientY, tilt: this.viewTilt, spin: this.viewSpin }
          : { kind: "pan", px: e.clientX, py: e.clientY, x: this.camX, y: this.camY }
        moved = false
      } else {
        const pts = [...pointers.values()]
        mode = {
          kind: "pinch",
          dist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1,
          mid: { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 },
          ang: Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x) * 180 / Math.PI,
        }
        moved = true
        this._enterManual()
      }
      window.addEventListener("pointermove", onMove)
      window.addEventListener("pointerup", onUp)
      window.addEventListener("pointercancel", onUp)
    })

    // 滚轮缩放：围绕鼠标所指位置缩放
    stage.addEventListener("wheel", (e) => {
      if (e.target.closest(".modal")) return
      e.preventDefault()
      const p = this._stagePoint(e.clientX, e.clientY)
      const ratio = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, this.camZoom * Math.exp(-e.deltaY * 0.0018))) / this.camZoom
      this._enterManual()
      this._applyManualCam(p.x - ratio * (p.x - this.camX), p.y - ratio * (p.y - this.camY), this.camZoom * ratio)
      this._instantCam()
    }, { passive: false })

    // 右键用于旋转视角，屏蔽舞台上的浏览器右键菜单
    stage.addEventListener("contextmenu", (e) => {
      if (e.target.closest("input, textarea")) return
      e.preventDefault()
    })
  }

  // 拖动结束后的 click 需要吞掉，避免拖棋盘时误开地块弹窗
  justDragged() {
    if (this._suppressClickUntil && performance.now() < this._suppressClickUntil) {
      this._suppressClickUntil = 0
      return true
    }
    return false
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
    this.bldHouses.clear()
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
