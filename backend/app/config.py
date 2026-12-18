from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    app_name: str = "TogetherFlix"
    secret_key: str = "change-this-development-secret-before-deploying"
    database_url: str = "postgresql+asyncpg://togetherflix:togetherflix@localhost:5432/togetherflix"
    media_root: Path = Path("./data/media")
    frontend_origin: str = "http://localhost:5173"
    token_expire_minutes: int = 60 * 24 * 7
    stream_ticket_minutes: int = 120
    room_expire_hours: int = 24
    max_upload_bytes: int = 30 * 1024 * 1024 * 1024
    auto_create_schema: bool = False
    stun_urls: str = "stun:stun.l.google.com:19302"
    turn_urls: str = ""
    turn_shared_secret: str = ""


@lru_cache
def get_settings() -> Settings:
    return Settings()


settings = get_settings()
