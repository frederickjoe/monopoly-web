# -*- coding: utf-8 -*-
"""最小重现：逐条打印消息与时间戳，观察者自动行动"""
import asyncio
import json
import sys
import time

import websockets

PORT = 8765


async def main(code, bots, seconds):
    async with websockets.connect(f"ws://127.0.0.1:{PORT}/ws") as ws:
        await ws.send(json.dumps({"type": "hello", "room": code, "name": "观察员"}))
        pid = json.loads(await ws.recv())["pid"]
        for _ in range(bots):
            await ws.send(json.dumps({"type": "add_bot"}))
            await asyncio.sleep(0.05)
        await ws.send(json.dumps({"type": "start"}))
        t0 = time.monotonic()
        awaiting = {"turn": True, "buy": True, "jail": True, "debt": True}
        while time.monotonic() - t0 < seconds:
            msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=90))
            el = time.monotonic() - t0
            mtype = msg.get("type")
            if mtype == "state":
                s = msg["state"]
                ph = s["phase"]
                for k in awaiting:
                    if ph != k:
                        awaiting[k] = True
                if ph == "turn" and s["turn_pid"] == pid and list(s["dice"]) == [0, 0] and awaiting["turn"]:
                    awaiting["turn"] = False
                    print(f"{el:6.1f}s >>> ACTION roll")
                    await ws.send(json.dumps({"type": "roll"}))
                elif ph == "buy" and s["turn_pid"] == pid and awaiting["buy"]:
                    awaiting["buy"] = False
                    print(f"{el:6.1f}s >>> ACTION decline")
                    await ws.send(json.dumps({"type": "buy", "val": False}))
            elif mtype == "fx":
                k = msg.get("kind")
                if k in ("turn", "game_over", "bankrupt") or msg.get("seq", 0) % 5 == 0:
                    pass
                if k == "turn" and msg.get("pid") == pid:
                    print(f"{el:6.1f}s >>> ACTION (fx turn {msg.get('phase')}) roll")
                    await asyncio.sleep(0.2)
                    await ws.send(json.dumps({"type": "roll"}))
                elif k in ("dice", "move", "land", "card", "buy", "game_over"):
                    print(f"{el:6.1f}s fx {k} {json.dumps({a: b for a, b in msg.items() if a not in ('type', 'seq', 'kind')}, ensure_ascii=False)[:110]}")
            elif mtype == "log":
                print(f"{el:6.1f}s LOG {msg['entry']['text']}")
            else:
                print(f"{el:6.1f}s {mtype} {str(msg)[:100]}")
        print("=== 时间到，正常退出 ===")


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1], int(sys.argv[2]), float(sys.argv[3])))
