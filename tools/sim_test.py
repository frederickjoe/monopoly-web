# -*- coding: utf-8 -*-
"""对局模拟测试：观察者 + N 个电脑，限时采样校验引擎稳定性"""
import asyncio
import json
import sys
import time

import websockets

PORT = 8765


async def main(code: str, bots: int, seconds: float):
    uri = f"ws://127.0.0.1:{PORT}/ws"
    errors = []
    counts = {}
    async with websockets.connect(uri) as ws:
        await ws.send(json.dumps({"type": "hello", "room": code, "name": "观察员"}))
        welcome = json.loads(await ws.recv())
        assert welcome["type"] == "welcome", welcome
        pid = welcome["pid"]
        print(f"[sim] joined room={code} pid={pid}")

        for i in range(bots):
            await ws.send(json.dumps({"type": "add_bot"}))
            await asyncio.sleep(0.1)
        await ws.send(json.dumps({"type": "ready", "val": True}))
        await asyncio.sleep(0.2)
        await ws.send(json.dumps({"type": "start"}))

        got_over = False
        state = None
        logs = []
        last_seq = 0
        t0 = time.monotonic()
        awaiting = {"turn": False, "buy": False, "jail": False, "debt": False}

        async def react(s):
            """观察者像真人一样响应自己的回合（走真人 action 通道）"""
            me = s["turn_pid"] == pid
            ph = s["phase"]
            for k in awaiting:
                if ph != k:
                    awaiting[k] = True
            if ph == "turn":
                fresh = me and awaiting["turn"] and list(s["dice"]) == [0, 0]
                if fresh:
                    awaiting["turn"] = False
                    await asyncio.sleep(0.3)
                    await ws.send(json.dumps({"type": "roll"}))
                elif me and list(s["dice"]) != [0, 0] and not s.get("my_extra"):
                    await asyncio.sleep(0.3)
                    await ws.send(json.dumps({"type": "end_turn"}))
            elif ph == "buy" and me and awaiting["buy"]:
                awaiting["buy"] = False
                await asyncio.sleep(0.3)
                await ws.send(json.dumps({"type": "buy", "val": False}))
            elif ph == "jail" and me and awaiting["jail"]:
                awaiting["jail"] = False
                await asyncio.sleep(0.3)
                m = next(p for p in s["players"] if p["pid"] == pid)
                choice = "pay" if m["money"] >= 500 else "roll"
                await ws.send(json.dumps({"type": "jail", "choice": choice}))
            elif ph == "debt" and (s.get("debt") or {}).get("pid") == pid and awaiting["debt"]:
                awaiting["debt"] = False
                await asyncio.sleep(0.3)
                await ws.send(json.dumps({"type": "settle"}))

        try:
            while not got_over and time.monotonic() - t0 < seconds:
                raw = await asyncio.wait_for(ws.recv(), timeout=30)
                msg = json.loads(raw)
                t = msg.get("type")
                counts[t] = counts.get(t, 0) + 1
                if msg.get("seq", 0) <= last_seq and t in ("state", "fx", "log"):
                    errors.append(f"seq 倒退: {msg}")
                last_seq = max(last_seq, msg.get("seq", 0))
                if t == "error":
                    errors.append(str(msg))
                elif t == "state":
                    state = msg["state"]
                    await react(state)
                elif t == "fx" and msg.get("kind") == "turn" and msg.get("pid") == pid:
                    await asyncio.sleep(0.3)
                    if msg.get("phase") == "turn":
                        await ws.send(json.dumps({"type": "roll"}))
                    elif msg.get("phase") == "jail":
                        await ws.send(json.dumps({"type": "jail", "choice": "pay"}))
                elif t == "fx" and msg.get("kind") == "game_over":
                    got_over = True
                    print("[sim] ranking:", json.dumps(msg.get("ranking"), ensure_ascii=False))
                elif t == "log":
                    logs.append(msg["entry"])
        except asyncio.TimeoutError:
            errors.append("30 秒无任何服务端消息（引擎可能卡死）")

        if state:
            alive = [p["name"] for p in state["players"] if not p["bankrupt"]]
            print(f"[sim] 阶段: {state['phase']} 回合: {state['round']} 存活: {alive}")
            print(f"[sim] 资产: {[(p['name'], p['money']) for p in state['players']]}")
            owns = {}
            for tid, ts in state["tiles"].items():
                if ts["owner"]:
                    owns.setdefault(ts["owner"], []).append(int(tid))
            print(f"[sim] 地产分布: {[(state['players'][[p['pid'] for p in state['players']].index(k)][ 'name'], len(v)) for k, v in owns.items()]}")
    print(f"[sim] 共 {len(logs)} 条日志, 消息统计: {counts}")
    print("[sim] 最后 12 条日志:")
    for e in logs[-12:]:
        print(f"  [{e['kind']}] {e['text']}")
    if errors:
        print(f"[sim] ❌ {len(errors)} 个错误:")
        for e in errors[:20]:
            print("   ", e)
        sys.exit(1)
    print("[sim] ✅ 引擎运行稳定，无错误")


if __name__ == "__main__":
    code = sys.argv[1] if len(sys.argv) > 1 else "TEST"
    bots = int(sys.argv[2]) if len(sys.argv) > 2 else 3
    seconds = float(sys.argv[3]) if len(sys.argv) > 3 else 60
    asyncio.run(main(code, bots, seconds))
