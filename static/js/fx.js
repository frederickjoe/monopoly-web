// FX 动画队列：按服务器事件顺序播放动画，避免跳帧
import { board, tileXY, fmtMoney, sleep } from "./board.js"
import { sound } from "./sound.js"
import { toast, floater, showCardModal, showGameOver } from "./ui.js"

const queue = []
let playing = false
let drainCbs = []

// 队列自适应节奏：积压越多播放越快，超过阈值丢弃纯装饰动画
const COSMETIC = new Set(["land", "cash", "pot", "rent_flash", "sell_house", "mortgage", "unmortgage", "round", "jail_free"])

function paceScale() {
  if (queue.length > 10) return 0.3
  if (queue.length > 5) return 0.6
  return 1
}

async function pause(ms) {
  await sleep(Math.max(30, ms * paceScale()))
}

export function enqueueFx(msg) {
  if (queue.length > 14 && COSMETIC.has(msg.kind)) return  // 积压时丢弃装饰动画
  queue.push(msg)
  if (queue.length > 24) {
    const dropped = queue.splice(0, queue.length - 24)
    for (const m of dropped) {
      if (m.kind === "move" && m.pid) setTimeout(() => board.releaseHold(m.pid), 60)
    }
  }
  pump()
}

export function isBusy() { return playing || queue.length > 0 }

// 持久订阅：每次队列排空都会回调（用于延迟刷新控制区）
export function onDrain(cb) { drainCbs.push(cb) }

export function clearQueue() { queue.length = 0 }

async function pump() {
  if (playing) return
  playing = true
  while (queue.length) {
    const fx = queue.shift()
    try { await runFx(fx) } catch (e) { console.error("fx error", fx, e) }
  }
  playing = false
  for (const cb of drainCbs) {
    try { cb() } catch (e) { console.error("drain cb error", e) }
  }
}

function tokenXY(pid) {
  const el = board.tokens.get(pid)
  if (el) return { x: parseFloat(el.style.left || 0), y: parseFloat(el.style.top || 0) }
  return { x: 484, y: 484 }
}

async function runFx(fx) {
  switch (fx.kind) {
    case "game_start":
      toast("🎉 对局开始！", "good", 2000)
      sound.buy()
      await pause(600)
      break

    case "dice":
      sound.dice()
      board.camToToken(fx.pid, 1.55)
      await board.rollDice(fx.d1, fx.d2)
      break

    case "move": {
      const steps = fx.path || []
      const stepMs = paceScale() < 1 ? 70 : 155
      board.camToToken(fx.pid, 1.55)
      for (let i = 0; i < steps.length; i++) {
        sound.tick()
        await board.moveToken(fx.pid, [steps[i]], stepMs)
        board.camToToken(fx.pid, 1.55)
      }
      if (fx.pass_go) {
        const { x, y } = tokenXY(fx.pid)
        floater({ x, y: y - 20 }, "＋￥2000 薪金", "plus")
        sound.cash()
        toast("💰 经过起点，领取薪金 ￥2000", "good", 1600)
        await pause(400)
      }
      break
    }

    case "land": {
      board.camToToken(fx.pid, 1.55)
      const el = board.tileEl(fx.tile)
      if (el) {
        el.classList.remove("landed")
        void el.offsetWidth
        el.classList.add("landed")
      }
      sound.land()
      await pause(300)
      break
    }

    case "buy": {
      sound.buy()
      board.camToToken(fx.pid, 1.55)
      const t = window.__TILES[fx.tile]
      const p = state()?.players.find(p => p.pid === fx.pid)
      if (t) toast(`🏷 ${p ? p.name : ""} 购入【${t.name}】 ${fmtMoney(t.price)}`, "good")
      await pause(500)
      break
    }

    case "cash": {
      const to = state()?.players.find(p => p.pid === fx.to)
      const frm = state()?.players.find(p => p.pid === fx.frm)
      if (fx.amount >= 0) sound.cash(); else sound.pay()
      if (fx.tile != null && frm) {
        // 租金场景：钱从付租者流向被踩的地块——−xx 飘付租者棋子上、+xx 飘收租地块上，
        // 付租者就站在地块上，一个镜头同看两处（+xx 与棋子头顶的 −xx 垂直错开避免重叠）
        board.camToToken(fx.frm, 1.4)
        const tp = tokenXY(fx.frm)
        floater({ x: tp.x, y: tp.y - 24 }, `−${fmtMoney(fx.amount)}`, "minus")
        const { x, y } = tileXY(fx.tile)
        floater({ x, y: y + 18 }, `＋${fmtMoney(fx.amount)}`, "plus")
      } else {
        if (to) {
          board.camToToken(fx.to, 1.4)
          const { x, y } = tokenXY(fx.to)
          floater({ x, y: y - 24 }, `＋${fmtMoney(fx.amount)}`, "plus")
        }
        if (frm) {
          board.camToToken(fx.frm, 1.4)
          const { x, y } = tokenXY(fx.frm)
          floater({ x, y: y - 24 }, `−${fmtMoney(fx.amount)}`, "minus")
        }
      }
      await pause(600)
      break
    }

    case "pot": {
      const { x, y } = tileXY(20)
      floater({ x, y }, `🎁 奖池 +${fmtMoney(fx.amount)}`, "gold")
      sound.pay()
      await pause(500)
      break
    }

    case "rent_flash": {
      const el = board.tileEl(fx.tile)
      if (el) {
        el.style.transition = "box-shadow .15s"
        el.style.boxShadow = "inset 0 0 0 3px #ff5252, 0 0 18px #ff5252"
        setTimeout(() => { el.style.boxShadow = ""; el.style.transition = "" }, 700)
      }
      sound.pay()
      await pause(650)
      break
    }

    case "card":
      sound.card()
      board.camToToken(fx.pid, 1.5)
      showCardModal(fx.deck, fx.text)
      await pause(2500)
      break

    case "build":
      sound.build()
      board.camToToken(fx.pid, 1.6)
      {
        const t = window.__TILES[fx.tile]
        if (t) toast(fx.houses === 5 ? `🏨 【${t.name}】建成酒店！` : `🏠 【${t.name}】新建房屋（${fx.houses}/4）`, "good", 1800)
      }
      await pause(650)
      break

    case "sell_house":
      sound.build()
      await pause(450)
      break

    case "mortgage":
      sound.pay()
      {
        const t = window.__TILES[fx.tile]
        if (t) toast(`🏦 【${t.name}】已抵押 +${fmtMoney(fx.amount)}`, "warn", 1800)
      }
      await pause(450)
      break

    case "unmortgage":
      sound.cash()
      {
        const t = window.__TILES[fx.tile]
        if (t) toast(`✅ 【${t.name}】赎回 −${fmtMoney(fx.amount)}`, "good", 1800)
      }
      await pause(450)
      break

    case "jail":
      sound.jail()
      board.camToToken(fx.pid, 1.55)
      {
        const p = state()?.players.find(p => p.pid === fx.pid)
        toast(`🚔 ${p ? p.name : ""} 被关进了监狱！`, "bad", 2200)
      }
      await pause(800)
      break

    case "jail_free":
      sound.cash()
      {
        const p = state()?.players.find(p => p.pid === fx.pid)
        toast(`🎫 ${p ? p.name : ""} 使用许可证出狱`, "good", 1800)
      }
      await pause(600)
      break

    case "turn":
      board.setActiveToken(fx.pid)
      // 轮到真人：镜头对准其棋子（等待操作期间看着自己的位置更直观）；
      // 轮到电脑：回到全景给一拍全局视角
      if (fx.pid === myPid()) board.camToToken(fx.pid, 1.55)
      else board.camHome()   // 手动视角下不抢镜头
      sound.turn()
      {
        const p = state()?.players.find(p => p.pid === fx.pid)
        if (p) board.banner(fx.phase === "jail" ? `🔒 ${p.name} 在监狱中…` : `▶️ ${p.name} 的回合`)
      }
      await pause(450)
      break

    case "round":
      toast(`⏰ 第 ${fx.round} 轮`, "info", 1500)
      await pause(350)
      break

    case "bankrupt":
      sound.lose()
      board.camToToken(fx.pid, 1.5)
      {
        const p = state()?.players.find(p => p.pid === fx.pid)
        toast(`💀 ${p ? p.name : ""} 破产出局！`, "bad", 2600)
      }
      await pause(1200)
      break

    case "game_over": {
      board.camHome()
      const my = myPid()
      const win = fx.ranking && fx.ranking[0] && fx.ranking[0].pid === my
      if (win) sound.win(); else sound.turn()
      showGameOver(fx.ranking || [])
      await pause(1500)
      break
    }

    default:
      await pause(120)
  }
}

// 以下回调由 main.js 注入，避免循环依赖
let _state = () => null, _myPid = () => null
export function bindFx(stateGetter, myPidGetter) { _state = stateGetter; _myPid = myPidGetter }
function state() { return _state() }
function myPid() { return _myPid() }

// 调试探针
window.__fxDebug = {
  get len() { return queue.length },
  get playing() { return playing },
}
