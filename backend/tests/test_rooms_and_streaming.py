import pytest

from .conftest import auth, register


@pytest.mark.asyncio
async def test_two_person_room_and_invitation_capacity(client):
    host = await register(client, "host@example.com", "Host")
    guest = await register(client, "guest@example.com", "Guest")
    extra = await register(client, "extra@example.com", "Extra")

    created = await client.post("/api/rooms", headers=auth(host["access_token"]), json={"name": "Friday film"})
    assert created.status_code == 201, created.text
    invitation = created.json()["invitation_token"]
    assert len(invitation) >= 40
    room = created.json()["room"]
    assert room["participants"][0]["role"] == "host"

    joined = await client.post("/api/rooms/join", headers=auth(guest["access_token"]), json={"invitation_token": invitation})
    assert joined.status_code == 200, joined.text
    assert len(joined.json()["participants"]) == 2
    repeated = await client.post("/api/rooms/join", headers=auth(guest["access_token"]), json={"invitation_token": invitation})
    assert repeated.status_code == 200
    full = await client.post("/api/rooms/join", headers=auth(extra["access_token"]), json={"invitation_token": invitation})
    assert full.status_code == 409
    wrong_token = await client.get(f"/api/rooms/{room['id']}", headers={**auth(guest["access_token"]), "X-Room-Token": "not-a-valid-invitation-token"})
    assert wrong_token.status_code == 404


@pytest.mark.asyncio
async def test_movie_upload_is_private_and_supports_byte_ranges(client):
    host = await register(client, "stream-host@example.com", "Host")
    guest = await register(client, "stream-guest@example.com", "Guest")
    outsider = await register(client, "outsider@example.com", "Outsider")
    created = await client.post("/api/rooms", headers=auth(host["access_token"]), json={"name": "Range test"})
    room = created.json()["room"]
    invite = created.json()["invitation_token"]
    await client.post("/api/rooms/join", headers=auth(guest["access_token"]), json={"invitation_token": invite})
    room_headers = {**auth(host["access_token"]), "X-Room-Token": invite}
    content = b"0123456789abcdefghijklmnopqrstuvwxyz"
    upload = await client.post(f"/api/rooms/{room['id']}/media", headers=room_headers, data={"metadata": '{"title":"A small film","duration_seconds":12.5}'}, files={"file": ("somewhere.mp4", content, "video/mp4")})
    assert upload.status_code == 200, upload.text
    movie = upload.json()
    assert movie["title"] == "A small film"
    assert movie["size_bytes"] == len(content)

    guest_headers = {**auth(guest["access_token"]), "X-Room-Token": invite}
    ticket = await client.get(f"/api/rooms/{room['id']}/media-ticket", headers=guest_headers)
    assert ticket.status_code == 200
    stream_url = ticket.json()["url"]
    whole = await client.get(stream_url)
    assert whole.status_code == 200
    assert whole.content == content
    assert whole.headers["accept-ranges"] == "bytes"
    ranged = await client.get(stream_url, headers={"Range": "bytes=4-8"})
    assert ranged.status_code == 206
    assert ranged.content == content[4:9]
    assert ranged.headers["content-range"] == f"bytes 4-8/{len(content)}"

    outsider_attempt = await client.get(f"/api/rooms/{room['id']}/media-ticket", headers={**auth(outsider["access_token"]), "X-Room-Token": invite})
    assert outsider_attempt.status_code == 403
    unauthorized_movie = await client.post(f"/api/rooms/{room['id']}/media", headers={**auth(guest["access_token"]), "X-Room-Token": invite}, data={"metadata": '{"title":"Bad"}'}, files={"file": ("bad.mp4", b"x", "video/mp4")})
    assert unauthorized_movie.status_code == 403

    stopped = await client.delete(f"/api/rooms/{room['id']}/media", headers=room_headers)
    assert stopped.status_code == 200
    unavailable = await client.get(stream_url)
    assert unavailable.status_code == 404
    closed = await client.delete(f"/api/rooms/{room['id']}", headers=room_headers)
    assert closed.status_code == 200
    closed_room = await client.get(f"/api/rooms/{room['id']}", headers=guest_headers)
    assert closed_room.status_code == 404


@pytest.mark.asyncio
async def test_register_login_and_password_updates(client):
    registered = await register(client, "account@example.com", "Night Owl")
    login = await client.post("/api/auth/login", json={"email": "account@example.com", "password": "movie-night-password"})
    assert login.status_code == 200
    assert login.json()["user"]["display_name"] == "Night Owl"
    bad_login = await client.post("/api/auth/login", json={"email": "account@example.com", "password": "incorrect"})
    assert bad_login.status_code == 401
    profile = await client.patch("/api/auth/me", headers=auth(registered["access_token"]), json={"display_name": "Movie Pal"})
    assert profile.status_code == 200
    assert profile.json()["display_name"] == "Movie Pal"
    changed = await client.post("/api/auth/password", headers=auth(registered["access_token"]), json={"current_password": "movie-night-password", "new_password": "another-movie-password"})
    assert changed.status_code == 200
