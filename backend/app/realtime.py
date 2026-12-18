import asyncio
from collections import defaultdict

from fastapi import WebSocket


class RoomHub:
    def __init__(self) -> None:
        self.connections: dict[str, dict[int, WebSocket]] = defaultdict(dict)
        self.lock = asyncio.Lock()

    async def connect(self, room_id: str, user_id: int, websocket: WebSocket) -> None:
        await websocket.accept()
        async with self.lock:
            previous = self.connections[room_id].get(user_id)
            self.connections[room_id][user_id] = websocket
        if previous and previous is not websocket:
            try:
                await previous.close(code=4001, reason="Session opened in another tab")
            except Exception:
                pass

    async def disconnect(self, room_id: str, user_id: int, websocket: WebSocket) -> None:
        async with self.lock:
            if self.connections.get(room_id, {}).get(user_id) is websocket:
                self.connections[room_id].pop(user_id, None)
            if not self.connections.get(room_id):
                self.connections.pop(room_id, None)

    async def send_user(self, room_id: str, user_id: int, payload: dict) -> None:
        async with self.lock:
            socket = self.connections.get(room_id, {}).get(user_id)
        if socket:
            await socket.send_json(payload)

    async def broadcast(self, room_id: str, payload: dict) -> None:
        async with self.lock:
            sockets = list(self.connections.get(room_id, {}).values())
        for socket in sockets:
            try:
                await socket.send_json(payload)
            except Exception:
                pass

    async def online_ids(self, room_id: str) -> list[int]:
        async with self.lock:
            return list(self.connections.get(room_id, {}).keys())

    async def close_room(self, room_id: str, message: str) -> None:
        async with self.lock:
            sockets = list(self.connections.pop(room_id, {}).values())
        for socket in sockets:
            try:
                await socket.send_json({"type": "closed", "message": message})
                await socket.close(code=4004, reason="Movie room closed")
            except Exception:
                pass


hub = RoomHub()
