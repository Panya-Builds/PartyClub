import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from app import database
from app.config import settings
from app.main import app
from app.models import Base


@pytest_asyncio.fixture
async def client(tmp_path, monkeypatch):
    test_engine = create_async_engine("sqlite+aiosqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    factory = async_sessionmaker(test_engine, expire_on_commit=False)
    monkeypatch.setattr(database, "SessionLocal", factory)
    monkeypatch.setattr(settings, "media_root", tmp_path / "media")
    settings.media_root.mkdir(parents=True, exist_ok=True)
    async with test_engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as test_client:
        yield test_client
    await test_engine.dispose()


async def register(client: AsyncClient, email: str, display_name: str):
    response = await client.post("/api/auth/register", json={"email": email, "password": "movie-night-password", "display_name": display_name})
    assert response.status_code == 201, response.text
    return response.json()


def auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}
