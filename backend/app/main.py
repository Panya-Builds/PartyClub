import asyncio
import base64
import binascii
from collections import deque
from contextlib import asynccontextmanager
from datetime import datetime, timezone
import hashlib
import hmac
import json
from pathlib import Path
import re
import secrets
import uuid

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse, Response
from sqlalchemy import delete as sql_delete, select, func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from .config import settings
from .database import SessionLocal, engine, get_db
from .models import Base, ChatMessage, Movie, Room, RoomParticipant, User, now_utc
from .realtime import hub
from .schemas import LoginRequest, MediaMetadata, PasswordUpdateRequest, ProfileUpdateRequest, RegisterRequest, RoomCreateRequest, RoomJoinRequest
from .security import decode_token, hash_password, hash_room_secret, issue_access_token, issue_stream_token, new_room_secret, verify_password

ALLOWED_MEDIA = {
    ".mp4": "video/mp4",
    ".m4v": "video/mp4",
    ".webm": "video/webm",
    ".ogv": "video/ogg",
    ".ogg": "video/ogg",
}


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings.media_root.mkdir(parents=True, exist_ok=True)
    if settings.auto_create_schema:
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
    expiration_task = asyncio.create_task(expire_idle_rooms())
    yield
    expiration_task.cancel()
    try:
        await expiration_task
    except asyncio.CancelledError:
        pass
    await engine.dispose()


app = FastAPI(title=settings.app_name, version="1.0.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[settings.frontend_origin],
    allow_credentials=True,
    allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS", "HEAD"],
    allow_headers=["Authorization", "Content-Type", "Range", "X-Room-Token"],
    expose_headers=["Accept-Ranges", "Content-Length", "Content-Range"],
)

_rate_limit: dict[tuple[str, int], int] = {}
_rate_lock = asyncio.Lock()


@app.middleware("http")
async def rate_limit(request: Request, call_next):
    if request.url.path.startswith("/api/"):
        now = int(datetime.now(timezone.utc).timestamp() // 60)
        ip = request.client.host if request.client else "unknown"
        auth_path = request.url.path.startswith("/api/auth/")
        key = (f"{ip}:{'auth' if auth_path else 'api'}", now)
        limit = 12 if auth_path else 300
        async with _rate_lock:
            if len(_rate_limit) > 10_000:
                for expired in [entry for entry in _rate_limit if entry[1] < now - 1]:
                    _rate_limit.pop(expired, None)
            _rate_limit[key] = _rate_limit.get(key, 0) + 1
            count = _rate_limit[key]
        if count > limit:
            return Response("Too many requests. Please try again shortly.", status_code=429, headers={"Retry-After": "60"})
    return await call_next(request)


def user_from_auth_header(authorization: str | None) -> int:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(401, "Please sign in to continue.")
    payload = decode_token(authorization[7:], "access")
    try:
        return int(payload["sub"])
    except (KeyError, TypeError, ValueError) as exc:
        raise HTTPException(401, "Your session expired. Please sign in again.") from exc


async def current_user(authorization: str | None = Header(default=None), db: AsyncSession = Depends(get_db)) -> User:
    user_id = user_from_auth_header(authorization)
    user = await db.get(User, user_id)
    if not user:
        raise HTTPException(401, "Your account could not be found. Please sign in again.")
    return user


async def expire_room_if_idle(room: Room, db: AsyncSession) -> bool:
    last_active = room.last_activity_at
    if last_active.tzinfo is None:
        last_active = last_active.replace(tzinfo=timezone.utc)
    if (datetime.now(timezone.utc) - last_active).total_seconds() <= settings.room_expire_hours * 3600:
        return False
    movie = await db.get(Movie, room.movie_id) if room.movie_id else None
    movie_path = settings.media_root.resolve() / movie.storage_key if movie else None
    room_id = room.id
    room.status = "closed"
    room.movie_id = None
    await db.execute(sql_delete(ChatMessage).where(ChatMessage.room_id == room_id))
    await db.execute(sql_delete(RoomParticipant).where(RoomParticipant.room_id == room_id))
    if movie:
        await db.delete(movie)
    await db.commit()
    if movie_path:
        movie_path.unlink(missing_ok=True)
    await hub.close_room(room_id, "This room expired after a day of inactivity.")
    return True


async def room_for_member(room_id: str, room_token: str | None, user: User, db: AsyncSession) -> tuple[Room, RoomParticipant]:
    if not room_token or len(room_token) > 100:
        raise HTTPException(404, "This invitation is invalid or has expired.")
    room = await db.get(Room, room_id)
    if not room or room.status != "active" or not secrets.compare_digest(room.token_hash, hash_room_secret(room_token)):
        raise HTTPException(404, "This invitation is invalid or has expired.")
    if await expire_room_if_idle(room, db):
        raise HTTPException(404, "This room has expired after a day of inactivity.")
    participant = await db.scalar(select(RoomParticipant).where(RoomParticipant.room_id == room.id, RoomParticipant.user_id == user.id))
    if not participant:
        raise HTTPException(403, "Join this room before opening its controls.")
    room.last_activity_at = now_utc()
    return room, participant


def room_state(room: Room) -> dict:
    now = datetime.now(timezone.utc)
    updated = room.playback_updated_at
    if updated.tzinfo is None:
        updated = updated.replace(tzinfo=timezone.utc)
    elapsed = max(0.0, (now - updated).total_seconds()) if not room.playback_paused else 0.0
    position = max(0.0, room.playback_position + elapsed * room.playback_rate)
    return {
        "position": position,
        "paused": room.playback_paused,
        "rate": room.playback_rate,
        "sequence": room.playback_sequence,
        "updated_at": room.playback_updated_at.isoformat(),
        "movie_id": room.movie_id,
    }


def movie_view(movie: Movie | None) -> dict | None:
    if not movie:
        return None
    return {
        "id": movie.id,
        "title": movie.title,
        "file_name": movie.original_name,
        "content_type": movie.content_type,
        "size_bytes": movie.size_bytes,
        "duration_seconds": movie.duration_seconds,
        "thumbnail_data": movie.thumbnail_data,
    }


def user_view(user: User, role: str, online: bool) -> dict:
    return {"id": user.id, "display_name": user.display_name, "role": role, "online": online}


async def room_view(room: Room, db: AsyncSession, online_ids: list[int] | None = None) -> dict:
    participants = (await db.scalars(select(RoomParticipant).where(RoomParticipant.room_id == room.id))).all()
    user_ids = [p.user_id for p in participants]
    users = {user.id: user for user in (await db.scalars(select(User).where(User.id.in_(user_ids)))).all()} if user_ids else {}
    movie = await db.get(Movie, room.movie_id) if room.movie_id else None
    online = set(online_ids or [])
    return {
        "id": room.id,
        "name": room.name,
        "status": room.status,
        "host_user_id": room.host_user_id,
        "last_activity_at": room.last_activity_at.isoformat(),
        "participants": [user_view(users[p.user_id], p.role, p.user_id in online) for p in participants if p.user_id in users],
        "movie": movie_view(movie),
        "playback": room_state(room),
    }


@app.get("/api/health")
async def health():
    return {"status": "ok"}


async def expire_idle_rooms() -> None:
    while True:
        await asyncio.sleep(15 * 60)
        cutoff = datetime.now(timezone.utc).timestamp() - settings.room_expire_hours * 3600
        async with SessionLocal() as db:
            rooms = (await db.scalars(select(Room).where(Room.status == "active"))).all()
            for room in rooms:
                last_active = room.last_activity_at
                if last_active.tzinfo is None:
                    last_active = last_active.replace(tzinfo=timezone.utc)
                if last_active.timestamp() < cutoff:
                    await expire_room_if_idle(room, db)


@app.post("/api/auth/register", status_code=201)
async def register(payload: RegisterRequest, db: AsyncSession = Depends(get_db)):
    user = User(email=str(payload.email).lower(), display_name=payload.display_name, password_hash=hash_password(payload.password))
    db.add(user)
    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(409, "An account with that email already exists.") from exc
    await db.refresh(user)
    return {"access_token": issue_access_token(user.id), "token_type": "bearer", "user": {"id": user.id, "email": user.email, "display_name": user.display_name}}


@app.post("/api/auth/login")
async def login(payload: LoginRequest, db: AsyncSession = Depends(get_db)):
    user = await db.scalar(select(User).where(User.email == str(payload.email).lower()))
    if not user or not verify_password(payload.password, user.password_hash):
        raise HTTPException(401, "Email or password is incorrect.")
    return {"access_token": issue_access_token(user.id), "token_type": "bearer", "user": {"id": user.id, "email": user.email, "display_name": user.display_name}}


@app.get("/api/auth/me")
async def me(user: User = Depends(current_user)):
    return {"id": user.id, "email": user.email, "display_name": user.display_name}


@app.patch("/api/auth/me")
async def update_profile(payload: ProfileUpdateRequest, user: User = Depends(current_user), db: AsyncSession = Depends(get_db)):
    user.display_name = payload.display_name
    await db.commit()
    return {"id": user.id, "email": user.email, "display_name": user.display_name}


@app.post("/api/auth/password")
async def update_password(payload: PasswordUpdateRequest, user: User = Depends(current_user), db: AsyncSession = Depends(get_db)):
    if not verify_password(payload.current_password, user.password_hash):
        raise HTTPException(400, "Your current password is incorrect.")
    user.password_hash = hash_password(payload.new_password)
    await db.commit()
    return {"status": "updated"}


@app.get("/api/rooms")
async def list_rooms(user: User = Depends(current_user), db: AsyncSession = Depends(get_db)):
    rows = (await db.scalars(select(Room).join(RoomParticipant).where(RoomParticipant.user_id == user.id, Room.status == "active").order_by(Room.last_activity_at.desc()))).all()
    results = []
    for room in rows[:30]:
        view = await room_view(room, db, await hub.online_ids(room.id))
        results.append(view)
    return results


@app.post("/api/rooms", status_code=201)
async def create_room(payload: RoomCreateRequest, user: User = Depends(current_user), db: AsyncSession = Depends(get_db)):
    invitation_token = new_room_secret()
    room = Room(id=str(uuid.uuid4()), name=payload.name.strip() or "Movie night", token_hash=hash_room_secret(invitation_token), host_user_id=user.id)
    db.add(room)
    db.add(RoomParticipant(room_id=room.id, user_id=user.id, role="host"))
    await db.commit()
    return {"room": await room_view(room, db, [user.id]), "invitation_token": invitation_token}


@app.post("/api/rooms/join")
async def join_room(payload: RoomJoinRequest, user: User = Depends(current_user), db: AsyncSession = Depends(get_db)):
    token_hash = hash_room_secret(payload.invitation_token)
    room = await db.scalar(select(Room).where(Room.token_hash == token_hash).with_for_update())
    if not room or room.status != "active":
        raise HTTPException(404, "This invitation is invalid or the room has closed.")
    if await expire_room_if_idle(room, db):
        raise HTTPException(404, "This room has expired after a day of inactivity.")
    participant = await db.scalar(select(RoomParticipant).where(RoomParticipant.room_id == room.id, RoomParticipant.user_id == user.id))
    if not participant:
        count = await db.scalar(select(func.count()).select_from(RoomParticipant).where(RoomParticipant.room_id == room.id))
        if (count or 0) >= 2:
            raise HTTPException(409, "This room already has two participants.")
        participant = RoomParticipant(room_id=room.id, user_id=user.id, role="guest")
        db.add(participant)
    room.last_activity_at = now_utc()
    await db.commit()
    view = await room_view(room, db, await hub.online_ids(room.id))
    await hub.broadcast(room.id, {"type": "room", "room": view})
    return view


@app.get("/api/rooms/{room_id}")
async def get_room(room_id: str, x_room_token: str | None = Header(default=None), user: User = Depends(current_user), db: AsyncSession = Depends(get_db)):
    room, _ = await room_for_member(room_id, x_room_token, user, db)
    return await room_view(room, db, await hub.online_ids(room.id))


@app.get("/api/rooms/{room_id}/messages")
async def get_messages(room_id: str, x_room_token: str | None = Header(default=None), user: User = Depends(current_user), db: AsyncSession = Depends(get_db)):
    await room_for_member(room_id, x_room_token, user, db)
    messages = (await db.scalars(select(ChatMessage).where(ChatMessage.room_id == room_id).order_by(ChatMessage.id.desc()).limit(100))).all()
    return [{"id": m.id, "user_id": m.user_id, "sender_name": m.sender_name, "body": m.body, "created_at": m.created_at.isoformat()} for m in reversed(messages)]


@app.get("/api/rooms/{room_id}/ice-configuration")
async def ice_configuration(room_id: str, x_room_token: str | None = Header(default=None), user: User = Depends(current_user), db: AsyncSession = Depends(get_db)):
    await room_for_member(room_id, x_room_token, user, db)
    servers: list[dict] = [{"urls": url.strip()} for url in settings.stun_urls.split(",") if url.strip()]
    urls = [url.strip() for url in settings.turn_urls.split(",") if url.strip()]
    if urls and settings.turn_shared_secret:
        expires = int(datetime.now(timezone.utc).timestamp()) + 2 * 60 * 60
        username = f"{expires}:{user.id}"
        credential = base64.b64encode(hmac.new(settings.turn_shared_secret.encode(), username.encode(), hashlib.sha1).digest()).decode()
        servers.append({"urls": urls, "username": username, "credential": credential})
    return {"ice_servers": servers, "turn_configured": bool(urls and settings.turn_shared_secret)}


@app.post("/api/rooms/{room_id}/media")
async def upload_movie(
    room_id: str,
    file: UploadFile = File(...),
    metadata: str = Form(...),
    x_room_token: str | None = Header(default=None),
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_db),
):
    room, participant = await room_for_member(room_id, x_room_token, user, db)
    if participant.role != "host":
        raise HTTPException(403, "Only the host can add or replace the movie.")
    try:
        meta = MediaMetadata.model_validate_json(metadata)
    except Exception as exc:
        raise HTTPException(422, "Movie details are invalid.") from exc
    original_name = (file.filename or "movie.mp4").replace("\\", "/").split("/")[-1][:255]
    suffix = Path(original_name).suffix.lower()
    if suffix not in ALLOWED_MEDIA:
        raise HTTPException(415, "Choose an MP4, WebM, or Ogg video file.")
    thumbnail_data = meta.thumbnail_data
    if thumbnail_data:
        match = re.fullmatch(r"data:image/(?:jpeg|png|webp);base64,([A-Za-z0-9+/=]+)", thumbnail_data)
        if not match:
            raise HTTPException(422, "Movie thumbnail must be a JPEG, PNG, or WebP image.")
        try:
            if len(base64.b64decode(match.group(1), validate=True)) > 400_000:
                raise HTTPException(413, "Movie thumbnail is too large.")
        except binascii.Error as exc:
            raise HTTPException(422, "Movie thumbnail is invalid.") from exc
    movie_id = str(uuid.uuid4())
    storage_key = f"{movie_id}{suffix}"
    settings.media_root.mkdir(parents=True, exist_ok=True)
    target = settings.media_root.resolve() / storage_key
    temporary = target.with_name(f".{movie_id}.upload")
    total = 0
    try:
        with temporary.open("wb") as output:
            while chunk := await file.read(1024 * 1024):
                total += len(chunk)
                if total > settings.max_upload_bytes:
                    raise HTTPException(413, f"This file exceeds the {settings.max_upload_bytes // (1024 ** 3)} GB upload limit.")
                output.write(chunk)
        if total == 0:
            raise HTTPException(400, "The selected file is empty.")
        temporary.replace(target)
    except Exception:
        temporary.unlink(missing_ok=True)
        raise
    previous = await db.get(Movie, room.movie_id) if room.movie_id else None
    movie = Movie(
        id=movie_id,
        room_id=room.id,
        title=meta.title.strip() or Path(original_name).stem,
        original_name=original_name,
        storage_key=storage_key,
        content_type=ALLOWED_MEDIA[suffix],
        size_bytes=total,
        duration_seconds=meta.duration_seconds,
        thumbnail_data=thumbnail_data,
    )
    room.movie_id = movie.id
    room.playback_position = 0
    room.playback_paused = True
    room.playback_rate = 1
    room.playback_sequence += 1
    room.playback_updated_at = now_utc()
    db.add(movie)
    if previous:
        await db.delete(previous)
    await db.commit()
    if previous:
        (settings.media_root.resolve() / previous.storage_key).unlink(missing_ok=True)
    await hub.broadcast(room.id, {"type": "room", "room": await room_view(room, db, await hub.online_ids(room.id))})
    return movie_view(movie)


@app.get("/api/rooms/{room_id}/media-ticket")
async def media_ticket(room_id: str, x_room_token: str | None = Header(default=None), user: User = Depends(current_user), db: AsyncSession = Depends(get_db)):
    room, _ = await room_for_member(room_id, x_room_token, user, db)
    if not room.movie_id:
        raise HTTPException(404, "This room does not have a movie yet.")
    ticket = issue_stream_token(user.id, room.id, room.movie_id)
    return {"url": f"/api/media/{room.movie_id}?ticket={ticket}", "expires_in": settings.stream_ticket_minutes * 60}


@app.delete("/api/rooms/{room_id}/media")
async def stop_movie(room_id: str, x_room_token: str | None = Header(default=None), user: User = Depends(current_user), db: AsyncSession = Depends(get_db)):
    room, participant = await room_for_member(room_id, x_room_token, user, db)
    if participant.role != "host":
        raise HTTPException(403, "Only the host can stop sharing the movie.")
    movie = await db.get(Movie, room.movie_id) if room.movie_id else None
    room.movie_id = None
    room.playback_position = 0
    room.playback_paused = True
    room.playback_rate = 1
    room.playback_sequence += 1
    room.playback_updated_at = now_utc()
    await db.commit()
    if movie:
        (settings.media_root.resolve() / movie.storage_key).unlink(missing_ok=True)
        await db.delete(movie)
        await db.commit()
    await hub.broadcast(room.id, {"type": "room", "room": await room_view(room, db, await hub.online_ids(room.id))})
    return {"status": "stopped"}


async def serve_movie(movie_id: str, ticket: str, range_header: str | None, head_only: bool, db: AsyncSession):
    payload = decode_token(ticket, "stream")
    if payload.get("movie") != movie_id:
        raise HTTPException(403, "This stream ticket does not match the movie.")
    try:
        user_id = int(payload["sub"])
        room_id = str(payload["room"])
    except (KeyError, TypeError, ValueError) as exc:
        raise HTTPException(401, "This stream link has expired.") from exc
    room = await db.get(Room, room_id)
    movie = await db.get(Movie, movie_id)
    member = await db.scalar(select(RoomParticipant.id).where(RoomParticipant.room_id == room_id, RoomParticipant.user_id == user_id))
    if not room or not movie or room.status != "active" or room.movie_id != movie.id or movie.room_id != room_id or not member:
        raise HTTPException(404, "This movie stream is no longer available.")
    root = settings.media_root.resolve()
    path = (root / movie.storage_key).resolve()
    if path.parent != root or not path.is_file():
        raise HTTPException(404, "The movie file is unavailable on the streaming server.")
    size = path.stat().st_size
    start, end, status_code = 0, max(0, size - 1), 200
    headers = {"Accept-Ranges": "bytes", "Cache-Control": "private, no-store", "Content-Type": movie.content_type}
    if range_header:
        match = re.fullmatch(r"bytes=(\d*)-(\d*)", range_header.strip())
        if not match or (not match.group(1) and not match.group(2)):
            raise HTTPException(416, "The requested byte range is invalid.", headers={"Content-Range": f"bytes */{size}"})
        left, right = match.groups()
        if not left:
            suffix_length = int(right)
            if suffix_length <= 0:
                raise HTTPException(416, "The requested byte range is invalid.", headers={"Content-Range": f"bytes */{size}"})
            start = max(0, size - suffix_length)
        else:
            start = int(left)
            end = min(int(right), size - 1) if right else size - 1
        if start >= size or end < start:
            raise HTTPException(416, "The requested byte range is outside the movie file.", headers={"Content-Range": f"bytes */{size}"})
        status_code = 206
        headers["Content-Range"] = f"bytes {start}-{end}/{size}"
    length = max(0, end - start + 1)
    headers["Content-Length"] = str(length)
    async def chunks():
        with path.open("rb") as source:
            source.seek(start)
            remaining = length
            while remaining:
                chunk = await asyncio.to_thread(source.read, min(1024 * 1024, remaining))
                if not chunk:
                    break
                remaining -= len(chunk)
                yield chunk
    return StreamingResponse(iter(()) if head_only else chunks(), status_code=status_code, headers=headers, media_type=movie.content_type)


@app.get("/api/media/{movie_id}")
async def stream_movie(movie_id: str, ticket: str, range_header: str | None = Header(default=None, alias="Range"), db: AsyncSession = Depends(get_db)):
    return await serve_movie(movie_id, ticket, range_header, False, db)


@app.head("/api/media/{movie_id}")
async def head_movie(movie_id: str, ticket: str, range_header: str | None = Header(default=None, alias="Range"), db: AsyncSession = Depends(get_db)):
    return await serve_movie(movie_id, ticket, range_header, True, db)


@app.delete("/api/rooms/{room_id}")
async def close_room(room_id: str, x_room_token: str | None = Header(default=None), user: User = Depends(current_user), db: AsyncSession = Depends(get_db)):
    room, participant = await room_for_member(room_id, x_room_token, user, db)
    if participant.role != "host":
        raise HTTPException(403, "Only the host can close this room.")
    movie = await db.get(Movie, room.movie_id) if room.movie_id else None
    movie_path = settings.media_root.resolve() / movie.storage_key if movie else None
    room.status = "closed"
    room.movie_id = None
    await db.execute(sql_delete(ChatMessage).where(ChatMessage.room_id == room.id))
    await db.execute(sql_delete(RoomParticipant).where(RoomParticipant.room_id == room.id))
    if movie:
        await db.delete(movie)
    await db.commit()
    if movie_path:
        movie_path.unlink(missing_ok=True)
    await hub.close_room(room.id, "The host closed this movie room.")
    return {"status": "closed"}


async def websocket_user(websocket: WebSocket, token: str) -> tuple[User, str]:
    payload = decode_token(token, "access")
    user_id = int(payload["sub"])
    room_token = websocket.query_params.get("roomToken", "")
    async with SessionLocal() as db:
        user = await db.get(User, user_id)
        room_id = websocket.path_params["room_id"]
        if not user:
            raise HTTPException(401, "Please sign in to continue.")
        await room_for_member(room_id, room_token, user, db)
        await db.commit()
        return user, room_token


@app.websocket("/api/ws/rooms/{room_id}")
async def room_socket(websocket: WebSocket, room_id: str):
    token = websocket.query_params.get("token", "")
    try:
        user, _ = await websocket_user(websocket, token)
    except Exception:
        await websocket.close(code=4401, reason="Sign in and join this room to connect.")
        return
    await hub.connect(room_id, user.id, websocket)
    try:
        recent_events: dict[str, deque[float]] = {}
        window_events: deque[float] = deque()
        online_ids = await hub.online_ids(room_id)
        async with SessionLocal() as db:
            room = await db.get(Room, room_id)
            if not room or room.status != "active":
                await websocket.send_json({"type": "closed", "message": "This room has closed."})
                return
            await websocket.send_json({"type": "snapshot", "room": await room_view(room, db, online_ids)})
        await hub.broadcast(room_id, {"type": "presence", "online_user_ids": online_ids})
        while True:
            message = await websocket.receive_json()
            kind = message.get("type") if isinstance(message, dict) else None
            monotonic_now = asyncio.get_running_loop().time()
            while window_events and monotonic_now - window_events[0] > 10:
                window_events.popleft()
            if len(window_events) >= 120:
                await websocket.close(code=4429, reason="Too many room messages. Reconnect in a moment.")
                break
            window_events.append(monotonic_now)
            if kind in {"chat", "playback", "signal"}:
                events = recent_events.setdefault(kind, deque())
                while events and monotonic_now - events[0] > 10:
                    events.popleft()
                limit = {"chat": 20, "playback": 60, "signal": 60}[kind]
                if len(events) >= limit:
                    await hub.send_user(room_id, user.id, {"type": "error", "message": f"You are sending {kind} events too quickly."})
                    continue
                events.append(monotonic_now)
            if kind == "playback":
                action = message.get("action")
                if action not in {"play", "pause", "seek", "rate"}:
                    continue
                async with SessionLocal() as db:
                    room = await db.scalar(select(Room).where(Room.id == room_id).with_for_update())
                    if not room or room.status != "active":
                        await websocket.send_json({"type": "closed", "message": "This room has closed."})
                        break
                    if not room.movie_id:
                        continue
                    position = message.get("position", 0)
                    rate = message.get("rate", 1)
                    if not isinstance(position, (int, float)) or not 0 <= float(position) <= 86_400:
                        continue
                    if not isinstance(rate, (int, float)) or not 0.5 <= float(rate) <= 2:
                        continue
                    room.playback_position = float(position)
                    if action == "play": room.playback_paused = False
                    if action == "pause": room.playback_paused = True
                    if action == "rate": room.playback_rate = float(rate)
                    room.playback_updated_at = now_utc()
                    room.playback_sequence += 1
                    room.last_activity_at = now_utc()
                    event = {"type": "playback", "action": action, "user_id": user.id, **room_state(room), "server_time": datetime.now(timezone.utc).isoformat()}
                    await db.commit()
                await hub.broadcast(room_id, event)
            elif kind == "chat":
                body = message.get("body")
                if not isinstance(body, str):
                    continue
                body = body.strip()
                if not body or len(body) > 2000:
                    await hub.send_user(room_id, user.id, {"type": "error", "message": "Messages must be between 1 and 2000 characters."})
                    continue
                async with SessionLocal() as db:
                    row = ChatMessage(room_id=room_id, user_id=user.id, sender_name=user.display_name, body=body)
                    db.add(row)
                    await db.commit()
                    await db.refresh(row)
                    event = {"type": "chat", "message": {"id": row.id, "user_id": user.id, "sender_name": user.display_name, "body": body, "created_at": row.created_at.isoformat(), "delivery": "delivered"}}
                await hub.broadcast(room_id, event)
            elif kind == "signal":
                target_id = message.get("target_user_id")
                signal = message.get("data")
                if not isinstance(target_id, int) or not isinstance(signal, dict) or len(json.dumps(signal)) > 65_536:
                    continue
                async with SessionLocal() as db:
                    target = await db.scalar(select(RoomParticipant.id).where(RoomParticipant.room_id == room_id, RoomParticipant.user_id == target_id))
                if target:
                    await hub.send_user(room_id, target_id, {"type": "signal", "from_user_id": user.id, "data": signal})
            elif kind == "ping":
                async with SessionLocal() as db:
                    room = await db.get(Room, room_id)
                    if room and room.status == "active":
                        room.last_activity_at = now_utc()
                        await db.commit()
                await websocket.send_json({"type": "pong", "server_time": datetime.now(timezone.utc).isoformat()})
    except WebSocketDisconnect:
        pass
    except Exception:
        try:
            await websocket.close(code=1011, reason="Room connection interrupted.")
        except Exception:
            pass
    finally:
        await hub.disconnect(room_id, user.id, websocket)
        await hub.broadcast(room_id, {"type": "presence", "online_user_ids": await hub.online_ids(room_id)})
