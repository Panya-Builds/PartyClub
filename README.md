# TogetherFlix

TogetherFlix is a private, two-person movie room with synchronized playback, a live chat, and floating WebRTC video. The application is split into a React/Vite frontend and a FastAPI backend backed by PostgreSQL. Docker Compose runs the complete stack.

## How movie sharing works

A browser file picker cannot safely give another browser access to a path on the host computer. TogetherFlix therefore uploads the selected file to the app's configured media volume before playback starts. The backend assigns an opaque storage key, checks room membership, and serves the file through a short-lived, user-bound stream ticket. The video endpoint implements HTTP byte ranges, so the browser can buffer and seek without downloading the movie as a separate file. The host can remove the movie from the room at any time.

The server needs temporary storage for each shared movie, sufficient outbound bandwidth for the viewers, and sufficient inbound bandwidth during upload. One movie per room is stored. This version accepts MP4, M4V, WebM, and Ogg containers; a container's codec still needs to be supported by the viewer's browser. Uploads are capped at 30 GiB by default. Files are removed when replaced, stopped, the room is closed, or an idle room expires.

## Quick start with Docker Compose

1. Copy `.env.example` to `.env` and replace `SECRET_KEY`, `POSTGRES_PASSWORD`, and any TURN settings. Use long random secrets for a deployed instance. Do not commit `.env`.
2. Start the app:

   ```sh
   docker compose up --build
   ```

3. Open [http://localhost:8080](http://localhost:8080) to register and run the app locally. A `localhost` invitation only works on that same device. For a guest on another device, publish the app at a reachable HTTPS address (or use a reachable LAN address for same-network testing), then share that address's invitation link.

PostgreSQL and uploaded media live in named Docker volumes. To stop services without deleting data, use `docker compose down`. To remove the database and movie data as well, use `docker compose down --volumes`.

The Compose file is suitable for local development. Before exposing it to the internet, configure HTTPS/WSS at a reverse proxy or load balancer, set production secrets, review storage limits and backups, and configure TURN if direct browser-to-browser networking is unreliable. The bundled Nginx listens on port 8080 without TLS.

## Run services separately

### Backend

Requirements: Python 3.12+, PostgreSQL 14+ (or a compatible PostgreSQL service), and a writable media directory.

```sh
cd backend
python -m venv .venv
# Windows PowerShell: .venv\Scripts\Activate.ps1
# macOS/Linux: source .venv/bin/activate
pip install -r requirements-dev.txt
```

Set these variables in the backend process environment:

```text
DATABASE_URL=postgresql+asyncpg://USER:PASSWORD@HOST:5432/togetherflix
SECRET_KEY=a-long-random-secret
MEDIA_ROOT=./data/media
FRONTEND_ORIGIN=http://localhost:5173
```

Apply the schema and start FastAPI:

```sh
alembic upgrade head
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

### Frontend

In a second terminal:

```sh
cd frontend
npm install
npm run dev
```

Open [http://localhost:5173](http://localhost:5173). Vite proxies `/api` to `http://localhost:8000`. When serving the frontend and API on different origins, build with `VITE_API_BASE_URL=https://api.example.com` and set `FRONTEND_ORIGIN` to the exact frontend origin.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `SECRET_KEY` | development placeholder | Signs access and stream tickets. Replace it before deployment. |
| `DATABASE_URL` | local PostgreSQL URL | Async SQLAlchemy database connection. |
| `MEDIA_ROOT` | `./data/media` | Private storage directory for uploaded movies. Mount persistent, capacity-managed storage here. |
| `FRONTEND_ORIGIN` | `http://localhost:5173` | CORS allowlist origin. |
| `MAX_UPLOAD_BYTES` | `32212254720` | Upload cap in bytes (30 GiB). |
| `ROOM_EXPIRE_HOURS` | `24` | Inactivity period before rooms and their movie files are removed. |
| `STUN_URLS` | Google's public STUN URL | Comma-separated STUN servers. |
| `TURN_URLS` | empty | Optional comma-separated coturn TURN/TURNS endpoints. |
| `TURN_SHARED_SECRET` | empty | coturn REST API shared secret; the backend mints per-user credentials that expire in two hours. |

For a self-hosted relay, configure coturn's REST API to use the same `TURN_SHARED_SECRET`, set `TURN_URLS`, and allow its UDP/TCP relay ports through your firewall. TURN relays encrypted WebRTC media; it does not store the movie. Without TURN, calls use STUN-assisted direct paths when the participants' networks permit them.

When building the frontend container separately, set `VITE_API_BASE_URL` to the API's public origin before `docker compose build frontend` or the equivalent Docker build. Leave it blank when the frontend proxy serves the API on the same origin.

## Architecture and limits

- **Accounts:** Argon2 password hashes and signed bearer access tokens. The frontend keeps the access token in browser local storage; use HTTPS and keep the frontend free of untrusted scripts.
- **Rooms:** Invitation links contain 256-bit random secrets. Only a SHA-256 digest is stored in PostgreSQL. Each room has two persistent participant slots; a participant can reconnect with the same account and invitation.
- **Playback:** PostgreSQL stores the authoritative position, paused state, speed, and increasing sequence number. WebSocket actions are serialized through one FastAPI process and broadcast to both participants. Small drift is corrected in the browser; larger drift seeks to the current server position.
- **Chat:** WebSocket messages are stored in PostgreSQL and the latest 100 messages are loaded when a room opens.
- **Streaming:** The server accepts only the supported extensions, generates storage names, and never accepts a user-supplied filesystem path. Stream tickets are short-lived, bind a user, room, and movie, and the stream rechecks membership and room status.
- **Video calls:** WebRTC media is peer-to-peer when possible. Signaling passes through the authenticated room WebSocket. A working TURN server improves reliability on restrictive networks.
- **Scaling:** Room WebSocket fan-out currently uses in-process memory. Run one backend worker/replica. PostgreSQL persists room state, but scaling WebSocket workers requires adding a Redis pub/sub adapter before increasing worker count.
- **TLS:** The app does not terminate TLS itself. Put the public frontend/API behind HTTPS/WSS and set the exact HTTPS frontend origin. Nginx disables API access logs because room and short-lived stream credentials are carried in request URLs.
- **Media rights and server access:** Only share movies you are allowed to share. Uploaded movie files are stored on the server volume in their original media format and are not encrypted at rest by this app; protect the host, volume, and backups accordingly.

## Tests

Backend tests use an isolated SQLite database and a temporary media directory:

```sh
cd backend
python -m pytest
```

Frontend unit tests cover playback drift helpers:

```sh
cd frontend
npm install
npm test
npm run build
```

## Project layout

```text
backend/       FastAPI API, WebSocket room hub, SQLAlchemy models, Alembic migration, tests
frontend/      React/Vite client, synchronized player, WebRTC call, chat, responsive UI
docker-compose.yml
```
