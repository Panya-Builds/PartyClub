from datetime import datetime, timedelta, timezone
import hashlib
import secrets

import jwt
from fastapi import HTTPException, status
from pwdlib import PasswordHash

from .config import settings

password_hash = PasswordHash.recommended()


def hash_password(password: str) -> str:
    return password_hash.hash(password)


def verify_password(password: str, encoded: str) -> bool:
    return password_hash.verify(password, encoded)


def issue_access_token(user_id: int) -> str:
    expires = datetime.now(timezone.utc) + timedelta(minutes=settings.token_expire_minutes)
    return jwt.encode({"sub": str(user_id), "exp": expires, "purpose": "access"}, settings.secret_key, algorithm="HS256")


def issue_stream_token(user_id: int, room_id: str, movie_id: str) -> str:
    expires = datetime.now(timezone.utc) + timedelta(minutes=settings.stream_ticket_minutes)
    return jwt.encode({"sub": str(user_id), "room": room_id, "movie": movie_id, "exp": expires, "purpose": "stream"}, settings.secret_key, algorithm="HS256")


def decode_token(token: str, purpose: str) -> dict:
    try:
        payload = jwt.decode(token, settings.secret_key, algorithms=["HS256"])
        if payload.get("purpose") != purpose:
            raise ValueError("wrong token purpose")
        return payload
    except (jwt.PyJWTError, ValueError) as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Your session expired. Please sign in again.") from exc


def new_room_secret() -> str:
    return secrets.token_urlsafe(32)


def hash_room_secret(secret: str) -> str:
    return hashlib.sha256(secret.encode("utf-8")).hexdigest()
