from unittest.mock import AsyncMock

import pytest

from app.realtime import RoomHub


@pytest.mark.asyncio
async def test_room_hub_broadcast_and_reconnect_preserve_the_new_socket():
    hub = RoomHub()
    first = AsyncMock()
    guest = AsyncMock()
    replacement = AsyncMock()

    await hub.connect("room-a", 1, first)
    await hub.connect("room-a", 2, guest)
    await hub.connect("room-a", 1, replacement)
    assert first.close.await_args.kwargs["code"] == 4001

    await hub.disconnect("room-a", 1, first)
    assert set(await hub.online_ids("room-a")) == {1, 2}
    await hub.broadcast("room-a", {"type": "presence"})
    replacement.send_json.assert_awaited_with({"type": "presence"})
    guest.send_json.assert_awaited_with({"type": "presence"})
