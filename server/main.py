# -*- coding: utf-8 -*-
"""FastAPI 入口：全异步 WebSocket 事件驱动服务"""
import asyncio
import random
import string
import time

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from starlette.websockets import WebSocketDisconnected

from .engine import Room

app = FastAPI(title="大富翁 Online")


class RoomManager:
    def __init__(self):
        self.rooms: dict[str, Room] = {}
        self._cleanup_task = None

    def gen_code(self) -> str:
        alphabet = string.ascii_uppercase + string.digits
        for _ in range(50):
            code = "".join(random.choices(alphabet, k=4))
            if code not in self.rooms:
                return code
        return "".join(random.choices(alphabet, k=5))

    def get_or_create(self, code: str | None) -> Room:
        if code and code in self.rooms:
            room = self.rooms[code]
        else:
            code = self.gen_code()
            room = Room(code)
            self.rooms[code] = room
        room.last_active = time.time()
        return room

    async def cleanup_loop(self):
        """每 10 分钟清理空置或超过 2 小时的房间"""
        while True:
            try:
                await asyncio.sleep(600)
                now = time.time()
                dead = [
                    code for code, room in self.rooms.items()
                    if (not room.clients and now - room.last_active > 600)
                    or now - room.created_at > 7200
                ]
                for code in dead:
                    room = self.rooms.pop(code)
                    room.cancel_deadline()
            except Exception:
                pass


manager = RoomManager()


@app.on_event("startup")
async def on_startup():
    manager._cleanup_task = asyncio.create_task(manager.cleanup_loop())


@app.middleware("http")
async def no_cache_static(request, call_next):
    resp = await call_next(request)
    if request.url.path.startswith("/static") or request.url.path == "/":
        resp.headers["Cache-Control"] = "no-cache"
    return resp


@app.get("/")
async def index():
    return FileResponse("static/index.html")


@app.websocket("/ws")
async def ws_endpoint(ws: WebSocket):
    await ws.accept()
    room: Room | None = None
    pid: str | None = None

    try:
        # 握手：第一条消息必须 hello
        hello = await ws.receive_json()
        if hello.get("type") != "hello":
            await ws.send_json({"type": "error", "msg": "协议错误：需要 hello"})
            await ws.close()
            return
        room = manager.get_or_create(hello.get("room"))
        pid = await room.join(ws, (hello.get("name") or "").strip()[:12], hello.get("pid"))
        if pid is None:
            await ws.close()
            return

        while True:
            msg = await ws.receive_json()
            room.last_active = time.time()
            mtype = msg.get("type")
            if mtype == "ping":
                await ws.send_json({"type": "pong", "t": time.time()})
            elif mtype == "ready":
                await room.set_ready(pid, bool(msg.get("val")))
            elif mtype == "add_bot":
                await room.add_bot(pid)
            elif mtype == "remove_bot":
                await room.remove_bot(msg.get("bot"))
            elif mtype == "settings":
                await room.update_settings(pid, msg.get("settings") or {})
            elif mtype == "start":
                await room.start_game(pid)
            elif mtype == "roll":
                await room.action_roll(pid)
            elif mtype == "buy":
                await room.action_buy(pid, bool(msg.get("val")))
            elif mtype == "jail":
                await room.action_jail(pid, msg.get("choice"))
            elif mtype == "manage":
                await room.action_manage(pid, msg.get("act"), int(msg.get("tile", -1)))
            elif mtype == "settle":
                await room.action_settle(pid)
            elif mtype == "end_turn":
                await room.action_end_turn(pid)
            elif mtype == "quit":
                await room.quit(pid)
                break
            elif mtype == "leave":
                break
            else:
                await ws.send_json({"type": "error", "msg": f"未知消息 {mtype}"})
    except (WebSocketDisconnect, WebSocketDisconnected):
        # 客户端正常断开（不同 starlette 版本抛出的异常类型不同）
        pass
    except Exception:
        import traceback
        print(f"[ws] error:\n{traceback.format_exc()}", flush=True)
    finally:
        if room and pid:
            await room.leave(pid)


# 静态资源
app.mount("/static", StaticFiles(directory="static"), name="static")
