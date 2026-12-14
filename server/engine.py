# -*- coding: utf-8 -*-
"""游戏引擎：全异步、房间级锁串行化、事件驱动广播"""
import asyncio
import random
import time
import uuid

from .board import (
    TILES, GROUP_COLORS, GROUP_MEMBERS, HOUSE_COST,
    CHANCE_CARDS, FATE_CARDS, TAX_BAIL, GO_SALARY,
)

MAX_PLAYERS = 6
TURN_SECONDS = 60          # 回合操作超时
# 拟人节奏：机器人各决策动作前的停顿(下限, 随机抖动)。
# 事件本身的播放节奏由下方 FX_MS 控制，这里的停顿只负责"思考感"，
# 不再承担等待动画的职责（动画等待已下沉到 Room.fx，避免双重延时）。
PACE_ROLL = (0.35, 0.25)     # 掷骰前
PACE_BUILD = (0.25, 0.2)     # 盖房动画后、掷骰前
PACE_ENDTURN = (0.35, 0.25)  # 经营窗口结束回合前
PACE_BUY = (0.5, 0.3)        # 买地决策前
PACE_JAIL = (0.6, 0.3)       # 监狱抉择前
PACE_DEBT = (0.35, 0.25)     # 紧急筹款（不宣拖太久）

# 前端动画播放时长(ms)：Room.fx 广播事件后按此停留，等动画播完再推下一个事件。
# 数值镜像 static/js/fx.js 与 static/js/board.js 的实际播放时间，改动前端动画时请同步。
# 调用处传入的 dur 只作为该表之外的兜底，kind 在表内时以表为准。
FX_MS = {
    "game_start": 600,
    "dice": 1300,        # board.rollDice：950ms 翻滚 + 350ms 定格
    "land": 300,
    "buy": 500,
    "cash": 600,
    "pot": 500,
    "rent_flash": 650,
    "card": 2500,        # 卡牌弹窗停留
    "build": 650,
    "sell_house": 450,
    "mortgage": 450,
    "unmortgage": 450,
    "jail": 800,
    "jail_free": 600,
    "turn": 450,
    "round": 350,
    "bankrupt": 1200,
    "game_over": 1500,
}
FX_DEFAULT_MS = 120          # 未知事件的最小停顿
FX_SLACK_MS = 60             # 网络/渲染抖动余量：确保停顿覆盖动画全程
MOVE_STEP_MS = 155           # 前端棋子逐格跳跃的间隔
MOVE_PASS_GO_MS = 400        # 经过起点的额外飘字停顿

PHASE_LOBBY = "lobby"
PHASE_TURN = "turn"        # 等待掷骰（可经营）
PHASE_BUY = "buy"          # 决定是否购买
PHASE_JAIL = "jail"        # 监狱抉择
PHASE_DEBT = "debt"        # 资不抵债，筹钱中
PHASE_ENDED = "ended"


class TileState:
    __slots__ = ("owner", "houses", "mortgaged")

    def __init__(self):
        self.owner = None
        self.houses = 0      # 0-4 房，5 = 酒店
        self.mortgaged = False


class Player:
    def __init__(self, pid, name, idx):
        self.pid = pid
        self.name = name
        self.idx = idx
        self.color = ["#e74c3c", "#3b82f6", "#2ecc71", "#f1c40f", "#a855f7", "#f97316"][idx]
        self.emoji = ["🎩", "🚗", "🐕", "⛵", "👟", "🦊"][idx]
        self.money = 15000
        self.pos = 0
        self.in_jail = False
        self.jail_turns = 0
        self.get_out_cards = 0
        self.bankrupt = False
        self.connected = True
        self.is_bot = False
        self.ready = False
        self.is_host = False
        self.lobby_gc_task = None   # 大厅掉线宽限回收任务

    def public(self):
        return {
            "pid": self.pid, "name": self.name, "idx": self.idx,
            "color": self.color, "emoji": self.emoji,
            "money": self.money, "pos": self.pos,
            "in_jail": self.in_jail, "jail_turns": self.jail_turns,
            "get_out_cards": self.get_out_cards,
            "bankrupt": self.bankrupt, "connected": self.connected,
            "is_bot": self.is_bot, "ready": self.ready, "is_host": self.is_host,
        }

    @property
    def alive(self):
        return not self.bankrupt


class Room:
    def __init__(self, code: str):
        self.code = code
        self.clients = {}                 # pid -> websocket
        self.players: dict[str, Player] = {}
        self.order: list[str] = []        # 座位顺序
        self.phase = PHASE_LOBBY
        self.host_pid = None
        self.turn_pid = None
        self.round = 1
        self.dice = (0, 0)
        self.pot = 0                      # 奖池（踩中奖池格一次性领取）
        self.seq = 0
        self.created_at = time.time()
        self.last_active = time.time()
        self.settings = {"start_money": 15000}
        self.board = {t["id"]: TileState() for t in TILES}
        self.chance_deck = []
        self.fate_deck = []
        self.lock = asyncio.Lock()
        self.deadline_task = None
        self.deadline_ts = 0
        self.debt = None                  # {"pid","amount","to"}  to=None 表示银行
        self.buy_tile = None
        self.extra_roll = False
        self.log_entries = []             # [{text,kind,ts}]
        self._bot_tasks = set()

    # ---------- 基础工具 ----------

    def alive_players(self):
        return [self.players[p] for p in self.order if self.players[p].alive]

    def cur(self) -> Player | None:
        return self.players.get(self.turn_pid)

    def next_msg_seq(self):
        self.seq += 1
        return self.seq

    async def send_to(self, pid, msg: dict):
        ws = self.clients.get(pid)
        if ws:
            try:
                await ws.send_json(msg)
            except Exception:
                pass

    async def broadcast(self, msg: dict):
        msg["seq"] = self.next_msg_seq()
        if self.clients:
            await asyncio.gather(
                *(w.send_json(msg) for w in list(self.clients.values())),
                return_exceptions=True,
            )

    async def fx(self, kind: str, dur: int = 0, **data):
        """广播动画事件，并按前端实际播放时长停顿。

        时长以 FX_MS 表为准（move 按路径格数动态计算），保证后续事件在动画播完
        之后才推送，前端队列不会积压加速或丢弃装饰动画。
        """
        ms = self._fx_duration(kind, data, dur)
        await self.broadcast({"type": "fx", "kind": kind, "dur": ms, **data})
        if ms > 0:
            await asyncio.sleep(ms / 1000)

    @staticmethod
    def _fx_duration(kind: str, data: dict, fallback: int = 0) -> int:
        if kind == "move":
            steps = len(data.get("path") or [])
            return steps * MOVE_STEP_MS + (MOVE_PASS_GO_MS if data.get("pass_go") else 0) + FX_SLACK_MS
        return FX_MS.get(kind, fallback or FX_DEFAULT_MS) + FX_SLACK_MS

    async def log(self, text: str, kind: str = "info"):
        entry = {"text": text, "kind": kind, "ts": int(time.time() * 1000)}
        self.log_entries.append(entry)
        self.log_entries = self.log_entries[-200:]
        await self.broadcast({"type": "log", "entry": entry})

    async def snap(self):
        await self.broadcast({"type": "state", "state": self.public_state()})

    def public_state(self):
        return {
            "code": self.code,
            "phase": self.phase,
            "players": [self.players[p].public() for p in self.order],
            "turn_pid": self.turn_pid,
            "round": self.round,
            "dice": list(self.dice),
            "pot": self.pot,
            "host_pid": self.host_pid,
            "tiles": {
                str(tid): {
                    "owner": ts.owner, "houses": ts.houses, "mortgaged": ts.mortgaged,
                } for tid, ts in self.board.items()
            },
            "deadline_left": max(0, int(self.deadline_ts - time.time())) if self.deadline_ts else 0,
            "debt": self.debt,
            "buy_tile": self.buy_tile,
            "settings": self.settings,
            "my_extra": self.extra_roll if self.phase == PHASE_TURN else False,
        }

    # ---------- 定时器 ----------

    async def set_deadline(self, seconds: float):
        self.cancel_deadline()
        self.deadline_ts = time.time() + seconds
        task = asyncio.create_task(self._after_timeout(seconds))
        task.add_done_callback(self._task_dead)
        self.deadline_task = task
        # 立即把最新倒计时同步给客户端，避免等待阶段沿用上一回合的剩余时间
        await self.snap()

    def _task_dead(self, task):
        if task.cancelled():
            return
        exc = task.exception()
        if exc:
            import traceback
            print(f"[room {self.code}] background task error:\n{traceback.format_exception(exc)}", flush=True)

    def cancel_deadline(self):
        if self.deadline_task:
            self.deadline_task.cancel()
            self.deadline_task = None
        self.deadline_ts = 0

    async def _after_timeout(self, seconds: float):
        try:
            await asyncio.sleep(seconds)
            async with self.lock:
                await self._auto_act()
        except asyncio.CancelledError:
            return
        except Exception:
            import traceback
            print(f"[room {self.code}] deadline task error:\n{traceback.format_exc()}", flush=True)

    async def _auto_act(self):
        """超时托管：代替当前玩家自动行动"""
        p = self.cur()
        if not p or self.phase in (PHASE_LOBBY, PHASE_ENDED):
            return
        if self.phase == PHASE_TURN:
            p = self.cur()
            if p and (self.extra_roll or list(self.dice) == [0, 0]):
                await self.log(f"⏱ {p.name} 超时，系统自动掷骰", "warn")
                await self._roll(p)
            else:
                await self.log(f"⏱ {p.name} 超时，自动结束回合", "warn")
                await self._next_turn(p)
        elif self.phase == PHASE_BUY:
            await self.log(f"⏱ {p.name} 超时，放弃购买", "warn")
            await self._decline_buy(p)
        elif self.phase == PHASE_JAIL:
            if p.money >= TAX_BAIL:
                await self._jail_pay(p)
            else:
                await self._jail_roll(p)
        elif self.phase == PHASE_DEBT:
            await self.log(f"⏱ {p.name} 超时，系统自动清算", "warn")
            await self._auto_liquidate(p)
            await self._try_settle(p)

    # ---------- 加入 / 离开 ----------

    def gen_pid(self):
        return uuid.uuid4().hex[:12]

    async def join(self, ws, name: str, pid: str | None):
        async with self.lock:
            self.last_active = time.time()
            if pid and pid in self.players:
                p = self.players[pid]
                p.connected = True
                self.clients[pid] = ws
                await self.send_to(pid, {
                    "type": "welcome", "pid": pid, "rejoined": True,
                    "board": self.board_def(),
                })
                await self.send_to(pid, {"type": "log_batch", "entries": self.log_entries[-60:]})
                await self.log(f"👋 {p.name} 重新连接", "info")
                await self.snap()
                return pid
            if self.phase != PHASE_LOBBY:
                # 游戏中作为纯观战者？直接拒绝，避免状态不一致
                await ws.send_json({"type": "error", "msg": "对局已开始，无法中途加入"})
                return None
            if len(self.players) >= MAX_PLAYERS:
                await ws.send_json({"type": "error", "msg": "房间已满（最多 6 人）"})
                return None
            pid = pid or self.gen_pid()
            idx = len(self.order)
            p = Player(pid, name or f"玩家{idx + 1}", idx)
            p.money = self.settings["start_money"]
            self.players[pid] = p
            self.order.append(pid)
            self.clients[pid] = ws
            if self.host_pid is None:
                self.host_pid = pid
                p.is_host = True
            await self.send_to(pid, {
                "type": "welcome", "pid": pid,
                "board": self.board_def(),
            })
            await self.send_to(pid, {"type": "log_batch", "entries": self.log_entries[-60:]})
            await self.log(f"👋 {p.name} 加入了房间", "info")
            await self.snap()
            return pid

    @staticmethod
    def board_def():
        from .board import GROUP_MEMBERS, GROUP_COLORS
        return {"tiles": TILES, "groups": GROUP_MEMBERS, "colors": GROUP_COLORS}

    async def leave(self, pid):
        async with self.lock:
            p = self.players.get(pid)
            if not p:
                return
            self.clients.pop(pid, None)
            p.connected = False
            if self.phase == PHASE_LOBBY:
                # 大厅断线：给 12s 重连宽限（刷新页面/网络闪断不会丢席位和房主身份）
                if p.lobby_gc_task is None or p.lobby_gc_task.done():
                    p.lobby_gc_task = asyncio.create_task(self._lobby_reap(pid))
                await self.log(f"📶 {p.name} 掉线，等待重连…", "warn")
                await self.snap()
            else:
                await self.log(f"🚪 {p.name} 断线，进入托管模式", "warn")
                await self.snap()

    def _drop_lobby_player(self, pid):
        """把玩家移出大厅座位，并把房主转给剩余真人（没有真人则转给首位）"""
        p = self.players.get(pid)
        if not p:
            return None
        if (p.lobby_gc_task and not p.lobby_gc_task.done()
                and p.lobby_gc_task is not asyncio.current_task()):
            p.lobby_gc_task.cancel()
        if pid in self.order:
            self.order.remove(pid)
        self.players.pop(pid, None)
        for i, q in enumerate(self.order):
            self.players[q].idx = i
        if self.host_pid == pid:
            humans = [q for q in self.order
                      if not self.players[q].is_bot and self.players[q].connected]
            if not humans:
                humans = [q for q in self.order if not self.players[q].is_bot]
            # 只剩电脑时不把房主交给机器人，留给下一个加入的真人
            self.host_pid = humans[0] if humans else None
            if self.host_pid:
                self.players[self.host_pid].is_host = True
        return p

    async def _lobby_reap(self, pid):
        """大厅掉线宽限结束：仍未重连则移出房间，房主优先传给真人"""
        try:
            await asyncio.sleep(12)
            async with self.lock:
                p = self.players.get(pid)
                if not p or p.connected or self.phase != PHASE_LOBBY:
                    return
                name = p.name
                self._drop_lobby_player(pid)
                await self.log(f"🚪 {name} 重连超时，已移出房间", "warn")
                await self.snap()
        except Exception:
            import traceback
            print(f"[room {self.code}] lobby reap error:\n{traceback.format_exc()}", flush=True)

    async def quit(self, pid):
        """玩家主动退出大厅：不保留重连宽限，立即释放座位"""
        async with self.lock:
            if self.phase != PHASE_LOBBY:
                return
            p = self._drop_lobby_player(pid)
            if not p:
                return
            self.clients.pop(pid, None)
            await self.log(f"🚪 {p.name} 退出了房间", "info")
            await self.snap()

    async def kick_client(self, pid):
        """websocket 断开但玩家可能重连，仅解绑"""
        self.clients.pop(pid, None)

    # ---------- 大厅操作 ----------

    async def set_ready(self, pid, val: bool):
        async with self.lock:
            p = self.players.get(pid)
            if p and self.phase == PHASE_LOBBY:
                p.ready = bool(val)
                await self.snap()

    async def add_bot(self, pid):
        async with self.lock:
            if self.phase != PHASE_LOBBY or pid != self.host_pid:
                return
            if len(self.players) >= MAX_PLAYERS:
                return
            idx = len(self.order)
            bot = Player(self.gen_pid(), f"电脑{idx + 1}", idx)
            bot.is_bot = True
            bot.ready = True
            bot.money = self.settings["start_money"]
            self.players[bot.pid] = bot
            self.order.append(bot.pid)
            await self.log(f"🤖 {bot.name} 加入了房间", "info")
            await self.snap()

    async def remove_bot(self, bot_pid):
        async with self.lock:
            if self.phase != PHASE_LOBBY:
                return
            p = self.players.get(bot_pid)
            if p and p.is_bot:
                self.order.remove(bot_pid)
                del self.players[bot_pid]
                for i, q in enumerate(self.order):
                    self.players[q].idx = i
                await self.snap()

    async def update_settings(self, pid, settings: dict):
        async with self.lock:
            if pid != self.host_pid or self.phase != PHASE_LOBBY:
                return
            if "start_money" in settings:
                v = int(settings["start_money"])
                if v in (10000, 15000, 20000):
                    self.settings["start_money"] = v
            await self.snap()

    async def start_game(self, pid):
        async with self.lock:
            if pid != self.host_pid or self.phase != PHASE_LOBBY:
                return
            if len(self.order) < 2:
                await self.log("至少需要 2 名玩家（可添加电脑）", "warn")
                await self.snap()
                return
            self.chance_deck = list(range(len(CHANCE_CARDS)))
            self.fate_deck = list(range(len(FATE_CARDS)))
            random.shuffle(self.chance_deck)
            random.shuffle(self.fate_deck)
            self.phase = PHASE_TURN
            self.turn_pid = self.order[0]
            self.round = 1
            self.extra_roll = False
            await self.fx("game_start", 1200)
            await self.log("🎉 对局开始！祝你财源滚滚", "good")
            await self.fx("turn", 700, pid=self.turn_pid, phase=self.phase)
            await self.set_deadline(TURN_SECONDS)
            self._schedule_bot()

    # ---------- 资产计算 ----------

    def props_of(self, pid):
        return [tid for tid, ts in self.board.items() if ts.owner == pid]

    def group_complete(self, group: str, pid: str) -> bool:
        return all(self.board[tid].owner == pid for tid in GROUP_MEMBERS[group])

    def rent_of(self, tid: int, dice_sum: int) -> int:
        t = TILES[tid]
        ts = self.board[tid]
        if ts.mortgaged or ts.owner is None:
            return 0
        if t["type"] == "prop":
            if ts.houses > 0:
                return t["rent"][ts.houses]
            if self.group_complete(t["group"], ts.owner):
                return t["rent"][0] * 2
            return t["rent"][0]
        if t["type"] == "rail":
            n = sum(1 for x in (5, 15, 25, 35) if self.board[x].owner == ts.owner)
            return 250 * (2 ** (n - 1))
        if t["type"] == "util":
            n = sum(1 for x in (12, 28) if self.board[x].owner == ts.owner)
            return (40 if n == 2 else 4) * max(dice_sum, 1)
        return 0

    def liquid_value(self, tid: int) -> int:
        """出售/抵押可得现金"""
        t = TILES[tid]
        ts = self.board[tid]
        v = t.get("price", 0)
        if t["type"] == "prop":
            v += ts.houses * HOUSE_COST[t["group"]] // 2 * (2 if ts.houses == 5 else 1)
            if ts.houses == 5:
                v += HOUSE_COST[t["group"]] // 2
        v = v // 2 if not ts.mortgaged else 0
        return v

    def net_liquidation(self, p: Player) -> int:
        return p.money + sum(self.liquid_value(tid) for tid in self.props_of(p.pid))

    # ---------- 支付核心 ----------

    async def _pay(self, p: Player, amount: int, to_pid: str | None, reason: str, tile: int | None = None):
        """尝试支付；不足则进入筹款阶段。tile: 付款关联地块（租金场景，前端飘字定位用）"""
        if amount <= 0:
            return True
        if p.money >= amount:
            p.money -= amount
            if to_pid:
                creditor = self.players.get(to_pid)
                if creditor:
                    creditor.money += amount
                    await self.fx("cash", 600, frm=p.pid, to=to_pid, amount=amount, reason=reason, tile=tile)
            else:
                self.pot += amount
                await self.fx("pot", 600, amount=amount, reason=reason)
            await self.log(f"💸 {p.name} 支付 {reason} ￥{amount}", "bad")
            return True
        self.debt = {"pid": p.pid, "amount": amount, "to": to_pid, "reason": reason}
        self.phase = PHASE_DEBT
        await self.log(f"⚠️ {p.name} 现金不足，需要筹款 ￥{amount}", "warn")
        await self.snap()
        return False

    async def _earn(self, p: Player, amount: int, reason: str):
        p.money += amount
        await self.fx("cash", 600, to=p.pid, amount=amount, reason=reason)
        await self.log(f"💰 {p.name} {reason} +￥{amount}", "good")

    # ---------- 掷骰与移动 ----------

    async def action_roll(self, pid):
        async with self.lock:
            p = self.cur()
            if not p or p.pid != pid or self.phase != PHASE_TURN:
                return
            await self._roll(p)

    async def _roll(self, p: Player):
        d1, d2 = random.randint(1, 6), random.randint(1, 6)
        self.dice = (d1, d2)
        total = d1 + d2
        await self.fx("dice", 1000, d1=d1, d2=d2, pid=p.pid)
        await self.log(f"🎲 {p.name} 掷出 {d1} + {d2} = {total}", "info")
        await self.snap()

        if p.in_jail:
            await self._jail_roll(p, dice=(d1, d2))
            return

        is_double = d1 == d2
        if is_double:
            self.extra_roll = True
        else:
            self.extra_roll = False

        path = [(p.pos + i) % 40 for i in range(1, total + 1)]
        p.pos = path[-1]
        pass_go = any(t == 0 for t in path[:-1]) if total < 40 else True
        if pass_go:
            p.money += GO_SALARY
        await self.fx("move", 150 * total + 250, pid=p.pid, path=path, pass_go=pass_go)
        await self.log(f"🚶 {p.name} 移动到【{TILES[p.pos]['name']}】", "info")
        if pass_go:
            await self.log(f"💰 {p.name} 经过起点，领取薪金 ￥{GO_SALARY}", "good")
        await self.snap()
        await self._resolve_tile(p, dice_total=total)

    async def _resolve_tile(self, p: Player, dice_total: int):
        tid = p.pos
        t = TILES[tid]
        ts = self.board[tid]
        await self.fx("land", 400, pid=p.pid, tile=tid)

        if t["type"] == "prop" or t["type"] == "rail" or t["type"] == "util":
            if ts.owner is None and not ts.mortgaged:
                self.buy_tile = tid
                self.phase = PHASE_BUY
                price = t["price"]
                await self.log(f"🏷 {p.name} 抵达无主地产【{t['name']}】(￥{price})", "info")
                await self.set_deadline(TURN_SECONDS)
                self._schedule_bot()
                return
            if ts.owner == p.pid:
                await self.log(f"🏠 {p.name} 回到自己的地盘【{t['name']}】", "info")
            elif ts.mortgaged:
                await self.log(f"🏦 【{t['name']}】已被抵押，无需付租", "info")
            else:
                rent = self.rent_of(tid, dice_total)
                owner = self.players[ts.owner]
                await self.log(f"🏷 【{t['name']}】属于 {owner.name}", "info")
                await self.fx("rent_flash", 700, tile=tid)
                await self._pay(p, rent, ts.owner, f"租金({t['name']})", tile=tid)
        elif t["type"] == "tax":
            await self._pay(p, t["amount"], None, t["name"])
        elif t["type"] == "chance":
            # 卡牌可能自带移动/入狱，由 _draw_card 自己完成后续结算并推进回合
            if await self._draw_card(p, "chance"):
                return
        elif t["type"] == "fate":
            if await self._draw_card(p, "fate"):
                return
        elif t["type"] == "gotojail":
            await self._send_to_jail(p)
            return
        elif t["type"] == "parking":
            if self.pot > 0:
                await self._earn(p, self.pot, "领取奖池")
                self.pot = 0
            else:
                await self.log("🎁 奖池已空，稍作休息", "info")
        elif t["type"] == "jail":
            await self.log("🚔 探监中…静待时机", "info")
        elif t["type"] == "go":
            await self.log("🏁 稳稳落在起点", "info")

        if self.phase == PHASE_DEBT:
            await self.set_deadline(TURN_SECONDS)
            self._schedule_bot()
            return
        await self._after_resolve(p)

    async def _after_resolve(self, p: Player):
        """落地结算完毕：双数再掷，否则换人"""
        if self.phase == PHASE_ENDED:
            return
        if self.extra_roll and p.alive and not p.in_jail:
            self.phase = PHASE_TURN
            await self.log(f"🎲 {p.name} 掷出双数，再掷一次！", "good")
            await self.fx("turn", 700, pid=p.pid, phase=self.phase)
            await self.set_deadline(TURN_SECONDS)
            self._schedule_bot()
        else:
            await self._next_turn(p)

    async def _next_turn(self, p: Player | None):
        if self.phase == PHASE_ENDED:
            return
        alive = self.alive_players()
        if len(alive) <= 1:
            await self._game_over()
            return
        idx = self.order.index(self.turn_pid) if self.turn_pid in self.order else -1
        for step in range(1, len(self.order) + 1):
            np = self.players[self.order[(idx + step) % len(self.order)]]
            if np.alive:
                break
        if self.order.index(np.pid) <= idx:
            self.round += 1
            await self.fx("round", 800, round=self.round)
        self.turn_pid = np.pid
        self.extra_roll = False
        self.dice = (0, 0)
        if np.in_jail:
            self.phase = PHASE_JAIL
            await self.log(f"🔒 轮到 {np.name}（在监狱中）", "info")
        else:
            self.phase = PHASE_TURN
            await self.log(f"▶️ 轮到 {np.name} 行动", "info")
        await self.fx("turn", 700, pid=np.pid, phase=self.phase)
        await self.set_deadline(TURN_SECONDS)
        self._schedule_bot()

    # ---------- 购买 ----------

    async def action_buy(self, pid, buy: bool):
        async with self.lock:
            p = self.cur()
            if not p or p.pid != pid or self.phase != PHASE_BUY:
                return
            if buy:
                await self._buy(p)
            else:
                await self._decline_buy(p)

    async def _buy(self, p: Player):
        tid = self.buy_tile
        t = TILES[tid]
        price = t["price"]
        if p.money < price:
            await self.send_to(p.pid, {"type": "error", "msg": "现金不足，先抵押资产筹钱或放弃"})
            return
        p.money -= price
        self.board[tid].owner = p.pid
        self.buy_tile = None
        await self.fx("buy", 900, pid=p.pid, tile=tid)
        await self.log(f"🏷 {p.name} 以 ￥{price} 购入【{t['name']}】", "good")
        self.phase = PHASE_TURN
        await self.snap()
        await self._after_resolve(p)

    async def _decline_buy(self, p: Player):
        tid = self.buy_tile
        await self.log(f"🙅 {p.name} 放弃购买【{TILES[tid]['name']}】", "info")
        self.buy_tile = None
        self.phase = PHASE_TURN
        await self.snap()
        await self._after_resolve(p)

    # ---------- 监狱 ----------

    async def _send_to_jail(self, p: Player):
        p.pos = 10
        p.in_jail = True
        p.jail_turns = 0
        self.extra_roll = False
        await self.fx("jail", 900, pid=p.pid)
        await self.log(f"🚔 {p.name} 被送进了监狱！", "bad")
        await self._next_turn(p)

    async def action_jail(self, pid, choice: str):
        async with self.lock:
            p = self.cur()
            if not p or p.pid != pid or self.phase != PHASE_JAIL:
                return
            if choice == "pay":
                await self._jail_pay(p)
            elif choice == "card":
                await self._jail_card(p)
            elif choice == "roll":
                await self._jail_roll(p)

    async def _jail_pay(self, p: Player):
        ok = await self._pay(p, TAX_BAIL, None, "保释金")
        if not ok:
            await self.set_deadline(TURN_SECONDS)
            return
        p.in_jail = False
        p.jail_turns = 0
        self.dice = (0, 0)
        await self.log(f"🔓 {p.name} 交了保释金出狱，开始行动", "good")
        self.phase = PHASE_TURN
        await self.set_deadline(TURN_SECONDS)
        self._schedule_bot()

    async def _jail_card(self, p: Player):
        if p.get_out_cards <= 0:
            await self.send_to(p.pid, {"type": "error", "msg": "没有出狱许可证"})
            return
        p.get_out_cards -= 1
        p.in_jail = False
        p.jail_turns = 0
        self.dice = (0, 0)
        await self.fx("jail_free", 800, pid=p.pid)
        await self.log(f"🎫 {p.name} 使用许可证出狱，开始行动", "good")
        self.phase = PHASE_TURN
        await self.set_deadline(TURN_SECONDS)
        self._schedule_bot()

    async def _jail_roll(self, p: Player, dice=None):
        d1, d2 = dice or (random.randint(1, 6), random.randint(1, 6))
        self.dice = (d1, d2)
        await self.fx("dice", 1000, d1=d1, d2=d2, pid=p.pid)
        await self.snap()
        if d1 == d2:
            p.in_jail = False
            p.jail_turns = 0
            self.extra_roll = False
            total = d1 + d2
            path = [(p.pos + i) % 40 for i in range(1, total + 1)]
            p.pos = path[-1]
            pass_go = any(t == 0 for t in path[:-1])
            if pass_go:
                p.money += GO_SALARY
            await self.log(f"🎲 {p.name} 掷出双数 {d1}+{d2}，成功越狱！", "good")
            await self.fx("move", 150 * total + 250, pid=p.pid, path=path, pass_go=pass_go)
            await self.snap()
            await self._resolve_tile(p, dice_total=total)
        else:
            p.jail_turns += 1
            await self.log(f"🎲 {p.name} 掷出 {d1}+{d2}，越狱失败({p.jail_turns}/3)", "bad")
            if p.jail_turns >= 3:
                await self._pay(p, TAX_BAIL, None, "第三次尝试失败，强制保释")
                if self.phase == PHASE_DEBT:
                    await self.set_deadline(TURN_SECONDS)
                    self._schedule_bot()
                    return
                p.in_jail = False
                p.jail_turns = 0
                await self.log(f"🔓 {p.name} 强制出狱", "info")
            await self._next_turn(p)

    # ---------- 经营（建房/卖房/抵押）----------

    async def action_manage(self, pid, act: str, tile: int):
        async with self.lock:
            p = self.players.get(pid)
            if not p or not p.alive:
                return
            if p.pid != self.turn_pid and self.phase not in (PHASE_DEBT,):
                return
            if self.phase not in (PHASE_TURN, PHASE_BUY, PHASE_DEBT, PHASE_JAIL):
                return
            ts = self.board.get(tile)
            if not ts or ts.owner != pid:
                return
            t = TILES[tile]
            if act == "build":
                if t["type"] != "prop":
                    return
                if not self.group_complete(t["group"], pid):
                    await self.send_to(pid, {"type": "error", "msg": "盖房需集齐同色系全部地块"})
                    return
                if ts.mortgaged:
                    await self.send_to(pid, {"type": "error", "msg": "抵押中的地块不能盖房，请先赎回"})
                    return
                if any(self.board[x].mortgaged for x in GROUP_MEMBERS[t["group"]]):
                    await self.send_to(pid, {"type": "error", "msg": "同色系中有抵押地块，请先赎回"})
                    return
                if ts.houses >= 5:
                    await self.send_to(pid, {"type": "error", "msg": "该地块已是酒店，无法继续加盖"})
                    return
                cost = HOUSE_COST[t["group"]]
                if p.money < cost:
                    await self.send_to(pid, {"type": "error", "msg": "现金不足"})
                    return
                p.money -= cost
                ts.houses += 1
                await self.fx("build", 900, tile=tile, houses=ts.houses, pid=pid)
                name = "酒店" if ts.houses == 5 else f"{ts.houses} 栋房屋"
                await self.log(f"🏗 {p.name} 在【{t['name']}】建成{name}（￥{cost}）", "good")
            elif act == "sell_house":
                if t["type"] != "prop" or ts.houses <= 0:
                    await self.send_to(pid, {"type": "error", "msg": "该地块没有可拆除的建筑"})
                    return
                ts.houses -= 1
                refund = HOUSE_COST[t["group"]] // 2
                p.money += refund
                await self.fx("sell_house", 700, tile=tile, houses=ts.houses, pid=pid, amount=refund)
                await self.log(f"🏚 {p.name} 拆售【{t['name']}】建筑 +￥{refund}", "info")
            elif act == "mortgage":
                if ts.mortgaged:
                    await self.send_to(pid, {"type": "error", "msg": "该地块已抵押"})
                    return
                if ts.houses > 0:
                    await self.send_to(pid, {"type": "error", "msg": "请先拆除建筑再抵押"})
                    return
                ts.mortgaged = True
                v = t["price"] // 2
                p.money += v
                await self.fx("mortgage", 700, tile=tile, pid=pid, amount=v)
                await self.log(f"🏦 {p.name} 抵押【{t['name']}】 +￥{v}", "info")
            elif act == "unmortgage":
                if not ts.mortgaged:
                    return
                v = int(t["price"] // 2 * 1.1)
                if p.money < v:
                    await self.send_to(pid, {"type": "error", "msg": "现金不足"})
                    return
                p.money -= v
                ts.mortgaged = False
                await self.fx("unmortgage", 700, tile=tile, pid=pid, amount=v)
                await self.log(f"✅ {p.name} 赎回【{t['name']}】 −￥{v}", "info")
            else:
                return
            await self.snap()

    # ---------- 债务 ----------

    async def action_settle(self, pid):
        async with self.lock:
            if not self.debt or self.debt["pid"] != pid or self.phase != PHASE_DEBT:
                return
            await self._try_settle(self.players[pid])

    async def _try_settle(self, p: Player):
        d = self.debt
        if not d:
            return
        if p.money >= d["amount"]:
            amount = d["amount"]
            to_pid = d["to"]
            p.money -= amount
            if to_pid:
                creditor = self.players.get(to_pid)
                if creditor:
                    creditor.money += amount
                    await self.fx("cash", 600, frm=p.pid, to=to_pid, amount=amount, reason=d.get("reason", "欠款"))
            else:
                self.pot += amount
            await self.log(f"💸 {p.name} 清偿{d.get('reason', '')} ￥{amount}", "bad")
            self.debt = None
            self.phase = PHASE_TURN
            await self.snap()
            await self._after_resolve(p)
        else:
            if self.net_liquidation(p) >= d["amount"]:
                await self.send_to(p.pid, {"type": "error", "msg": "现金仍不足，继续变卖资产"})
            else:
                await self._bankrupt(p, d["to"])

    async def _auto_liquidate(self, p: Player):
        """托管清算：先拆房，再抵押，直到现金够或无可变卖"""
        d = self.debt
        if not d:
            return
        changed = True
        while p.money < d["amount"] and changed:
            changed = False
            for tid in self.props_of(p.pid):
                ts = self.board[tid]
                t = TILES[tid]
                if ts.houses > 0:
                    ts.houses -= 1
                    refund = HOUSE_COST[t["group"]] // 2
                    p.money += refund
                    await self.fx("sell_house", 400, tile=tid, houses=ts.houses, pid=p.pid, amount=refund)
                    await self.log(f"🏚 {p.name} 拆售【{t['name']}】建筑 +￥{refund}", "info")
                    changed = True
                    break
                if not ts.mortgaged and ts.houses == 0:
                    ts.mortgaged = True
                    v = t["price"] // 2
                    p.money += v
                    await self.fx("mortgage", 400, tile=tid, pid=p.pid, amount=v)
                    await self.log(f"🏦 {p.name} 抵押【{t['name']}】 +￥{v}", "info")
                    changed = True
                    break
        await self.snap()

    async def _bankrupt(self, p: Player, to_pid: str | None):
        await self.log(f"💀 {p.name} 破产出局！", "bad")
        await self.fx("bankrupt", 1500, pid=p.pid)
        creditor = self.players.get(to_pid) if to_pid else None
        for tid in self.props_of(p.pid):
            ts = self.board[tid]
            if ts.houses > 0:
                ts.houses = 0
            if creditor:
                ts.owner = creditor.pid
            else:
                ts.owner = None
                ts.mortgaged = False
        if creditor:
            creditor.money += p.money
            if p.get_out_cards:
                creditor.get_out_cards += p.get_out_cards
        p.money = 0
        p.bankrupt = True
        p.get_out_cards = 0
        self.debt = None
        await self.snap()
        alive = self.alive_players()
        if len(alive) <= 1:
            await self._game_over()
            return
        if self.turn_pid == p.pid:
            await self._next_turn(p)

    # ---------- 卡牌 ----------

    async def _draw_card(self, p: Player, deck: str) -> bool:
        """抽卡并结算。返回 True 表示卡牌触发了移动/入狱并已自行推进回合。"""
        cards = CHANCE_CARDS if deck == "chance" else FATE_CARDS
        pile = self.chance_deck if deck == "chance" else self.fate_deck
        if not pile:
            pile.extend(range(len(cards)))
            random.shuffle(pile)
        idx = pile.pop(0)
        card = cards[idx]
        label = "机会" if deck == "chance" else "命运"
        await self.fx("card", 2600, deck=deck, text=card["text"], pid=p.pid)
        await self.log(f"🃏 {p.name} 抽到{label}卡：{card['text']}", "event")
        await self.snap()

        if "money" in card:
            v = card["money"]
            if v >= 0:
                await self._earn(p, v, label + "卡收益")
            else:
                await self._pay(p, -v, None, label + "卡支出")
                if "to_pot" in card and self.phase != PHASE_DEBT:
                    self.pot += card["to_pot"]
        if "collect_each" in card:
            for q in self.alive_players():
                if q.pid == p.pid:
                    continue
                got = min(q.money, card["collect_each"])
                q.money -= got
                p.money += got
                await self.fx("cash", 500, frm=q.pid, to=p.pid, amount=got, reason="生日红包")
            await self.log(f"🧧 {p.name} 收齐生日红包", "good")
        if "pay_each" in card:
            total = card["pay_each"] * max(len(self.alive_players()) - 1, 0)
            await self._pay(p, total, None, label + "卡请客")
        if "repair" in card:
            houses = sum(ts.houses for ts in self.board.values() if ts.owner == p.pid and ts.houses < 5)
            hotels = sum(1 for ts in self.board.values() if ts.owner == p.pid and ts.houses == 5)
            cost = houses * card["repair"]["house"] + hotels * card["repair"]["hotel"]
            if cost:
                await self._pay(p, cost, None, "房屋维修")
            else:
                await self.log("🔧 名下暂无建筑，无需维修", "info")
        if "jail_card" in card:
            p.get_out_cards += 1
            await self.log(f"🎫 {p.name} 获得免费出狱许可证", "good")
        if "to_jail" in card:
            await self._send_to_jail(p)
            return True
        if "move_to" in card:
            dest = card["move_to"]
            path = []
            cur = p.pos
            while cur != dest:
                cur = (cur + 1) % 40
                path.append(cur)
            steps = len(path)
            p.pos = dest
            pass_go = dest <= p.pos and steps > 0 and any(x == 0 for x in path)
            pass_go = any(x == 0 for x in path)
            if pass_go:
                p.money += GO_SALARY
                await self.log(f"💰 {p.name} 经过起点，领取薪金 ￥{GO_SALARY}", "good")
            await self.fx("move", 150 * max(steps, 1) + 250, pid=p.pid, path=path, pass_go=pass_go)
            await self.snap()
            await self._resolve_tile(p, dice_total=sum(self.dice) or 7)
            return True
        if "move_back" in card:
            steps = card["move_back"]
            # 后退路径须从最近一格开始（pos-1, pos-2, ..., pos-steps），
            # 前端按 path 顺序逐格播放；终点 path[-1] 即 pos-steps
            path = [(p.pos - i) % 40 for i in range(1, steps + 1)]
            p.pos = path[-1]
            await self.fx("move", 150 * steps + 250, pid=p.pid, path=path, pass_go=False)
            await self.snap()
            await self._resolve_tile(p, dice_total=sum(self.dice) or 7)
            return True
        return False

    # ---------- 结束回合 ----------

    async def action_end_turn(self, pid):
        async with self.lock:
            p = self.cur()
            if not p or p.pid != pid:
                return
            if self.phase not in (PHASE_TURN, PHASE_BUY):
                return
            if self.phase == PHASE_TURN and self.extra_roll:
                await self.log(f"🎲 {p.name} 掷出双数，必须再掷一次", "warn")
                await self.send_to(pid, {"type": "error", "msg": "双数奖励：必须再掷一次"})
                return
            if self.phase == PHASE_BUY:
                self.buy_tile = None
            await self._next_turn(p)

    # ---------- 胜负 ----------

    async def _game_over(self):
        self.phase = PHASE_ENDED
        self.cancel_deadline()
        ranking = sorted(
            self.players.values(),
            key=lambda x: (x.bankrupt, -(x.money + sum(TILES[t].get("price", 0) for t in self.props_of(x.pid)))),
        )
        await self.fx("game_over", 3000, ranking=[
            {"pid": x.pid, "name": x.name, "money": x.money, "net": x.money + sum(TILES[t].get("price", 0) for t in self.props_of(x.pid))}
            for x in ranking
        ])
        winner = ranking[0]
        await self.log(f"🏆 对局结束！冠军：{winner.name}", "good")
        await self.snap()

    # ---------- 机器人 ----------

    def _schedule_bot(self):
        p = self.cur()
        if not p or not p.is_bot or p.bankrupt:
            return
        task = asyncio.create_task(self._bot_loop(p.pid))
        self._bot_tasks.add(task)
        task.add_done_callback(self._bot_tasks.discard)

    async def _bot_loop(self, pid: str):
        try:
            await asyncio.sleep(0.12)  # 让发起调度的快照先送达
            async with self.lock:
                await self._bot_decide(pid)
        except Exception:
            import traceback
            print(f"[room {self.code}] bot task error:\n{traceback.format_exc()}", flush=True)

    async def _pace(self, lo: float, jitter: float = 0.0):
        """拟人节奏停顿：模拟机器人思考/操作间隔（锁内，机器人回合真人无操作需求）"""
        if self.phase == PHASE_ENDED:
            return
        await asyncio.sleep(lo + random.random() * jitter)

    async def _bot_decide(self, pid: str):
        p = self.cur()
        if not p or p.pid != pid or p.bankrupt or self.phase == PHASE_ENDED:
            return
        if self.phase == PHASE_TURN:
            fresh = self.extra_roll or list(self.dice) == [0, 0]
            if fresh:
                await self._pace(*PACE_ROLL)
                built = await self._bot_maybe_build(p)
                if built:
                    await self._pace(*PACE_BUILD)
                await self._roll(p)
            else:
                # 经营窗口：等落地结算动画播完再结束回合
                await self._pace(*PACE_ENDTURN)
                await self._next_turn(p)
        elif self.phase == PHASE_BUY:
            await self._pace(*PACE_BUY)
            tid = self.buy_tile
            t = TILES[tid]
            price = t["price"]
            completes = t.get("group") and self.group_complete(t["group"], pid)
            if p.money >= price and (completes or p.money - price >= 2000):
                await self._buy(p)
            else:
                await self._decline_buy(p)
        elif self.phase == PHASE_JAIL:
            await self._pace(*PACE_JAIL)
            if p.get_out_cards > 0:
                await self._jail_card(p)
            elif p.money >= TAX_BAIL * 3:
                await self._jail_pay(p)
            else:
                await self._jail_roll(p)
        elif self.phase == PHASE_DEBT:
            await self._pace(*PACE_DEBT)
            await self._auto_liquidate(p)
            await self._try_settle(p)

    async def _bot_maybe_build(self, p: Player) -> bool:
        """机器人：现金充裕时在垄断地块盖房，返回是否建了房"""
        if p.money < 4500:
            return False
        for tid, ts in self.board.items():
            t = TILES[tid]
            if t["type"] != "prop" or ts.owner != p.pid or ts.houses >= 5 or ts.mortgaged:
                continue
            if not self.group_complete(t["group"], p.pid):
                continue
            if any(self.board[x].mortgaged for x in GROUP_MEMBERS[t["group"]]):
                continue
            cost = HOUSE_COST[t["group"]]
            if p.money >= cost + 3000 and random.random() < 0.6:
                p.money -= cost
                ts.houses += 1
                await self.fx("build", 900, tile=tid, houses=ts.houses, pid=p.pid)
                name = "酒店" if ts.houses == 5 else f"{ts.houses} 栋房屋"
                await self.log(f"🏗 {p.name} 在【{t['name']}】建成{name}（￥{cost}）", "good")
                return True
        return False
