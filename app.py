from __future__ import annotations

import json
import mimetypes
import os
import sqlite3
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field


BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = Path(os.getenv("WOOD_PANEL_DATA_DIR", BASE_DIR / "data"))
UPLOAD_DIR = Path(os.getenv("WOOD_PANEL_UPLOAD_DIR", BASE_DIR / "uploads"))
DB_PATH = Path(os.getenv("WOOD_PANEL_DB", DATA_DIR / "wood_panel.db"))
STATIC_DIR = BASE_DIR / "static"
PROJECT_ID = "default"
MAX_UPLOAD_BYTES = int(os.getenv("WOOD_PANEL_MAX_UPLOAD_MB", "20")) * 1024 * 1024


app = FastAPI(title="Wood Panel Room Layout Modeler")

DATA_DIR.mkdir(parents=True, exist_ok=True)
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)


class ProjectPayload(BaseModel):
    project: dict[str, Any] = Field(default_factory=dict)


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:12]}"


def default_wall(name: str) -> dict[str, Any]:
    return {
        "id": new_id("wall"),
        "name": name,
        "length": "",
        "height": "2.8",
        "notes": "",
        "faces": {
            "inside": {"noPanel": None, "panelLength": "", "photos": []},
            "outside": {"role": "auto", "noPanel": None, "mergeLength": "", "panelLength": "", "photos": []},
        },
        "openings": [],
        "photos": [],
    }


def default_room() -> dict[str, Any]:
    room_id = new_id("room")
    return {
        "id": room_id,
        "name": "房间 1",
        "notes": "",
        "previewYaw": -28,
        "layout": {
            "x": 0,
            "y": 0,
            "width": 3.6,
            "depth": 3,
            "wallThickness": 0.12,
        },
        "walls": [default_wall("北墙"), default_wall("东墙"), default_wall("南墙"), default_wall("西墙")],
    }


def default_project() -> dict[str, Any]:
    room = default_room()
    building = {
        "id": new_id("building"),
        "name": "房子 1",
        "notes": "",
        "rooms": [room],
        "activeRoomId": room["id"],
    }
    return {
        "version": 4,
        "projectName": "木墙板量房与布局建模",
        "panelHeight": 1.22,
        "wastePercent": 10,
        "board": {
            "length": 2.4,
            "width": 0.12,
            "effectiveWidth": 0.115,
        },
        "buildings": [building],
        "activeBuildingId": building["id"],
        "activeRoomId": room["id"],
        "updatedAt": now_iso(),
    }


def connect() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_storage() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    with connect() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS project_state (
                id TEXT PRIMARY KEY,
                payload TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
            """
        )
        row = conn.execute("SELECT id FROM project_state WHERE id = ?", (PROJECT_ID,)).fetchone()
        if row is None:
            payload = default_project()
            conn.execute(
                "INSERT INTO project_state (id, payload, updated_at) VALUES (?, ?, ?)",
                (PROJECT_ID, json.dumps(payload, ensure_ascii=False), payload["updatedAt"]),
            )


def load_project() -> dict[str, Any]:
    with connect() as conn:
        row = conn.execute("SELECT payload FROM project_state WHERE id = ?", (PROJECT_ID,)).fetchone()
    if row is None:
        payload = default_project()
        save_project(payload)
        return payload
    return json.loads(row["payload"])


def save_project(payload: dict[str, Any]) -> dict[str, Any]:
    payload["updatedAt"] = now_iso()
    encoded = json.dumps(payload, ensure_ascii=False)
    with connect() as conn:
        conn.execute(
            """
            INSERT INTO project_state (id, payload, updated_at)
            VALUES (?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at
            """,
            (PROJECT_ID, encoded, payload["updatedAt"]),
        )
    return payload


@app.on_event("startup")
def startup() -> None:
    init_storage()


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/project")
def get_project() -> dict[str, Any]:
    return {"project": load_project()}


@app.put("/api/project")
def put_project(payload: ProjectPayload) -> dict[str, Any]:
    if not isinstance(payload.project, dict):
        raise HTTPException(status_code=400, detail="project must be an object")
    return {"project": save_project(payload.project)}


@app.post("/api/photos")
async def upload_photo(file: UploadFile = File(...)) -> dict[str, Any]:
    content_type = file.content_type or mimetypes.guess_type(file.filename or "")[0] or ""
    if not content_type.startswith("image/"):
        raise HTTPException(status_code=400, detail="只允许上传图片文件")

    original_name = Path(file.filename or "photo").name
    guessed_ext = mimetypes.guess_extension(content_type) or Path(original_name).suffix or ".jpg"
    if guessed_ext.lower() in {".jpe"}:
        guessed_ext = ".jpg"

    photo_id = new_id("photo")
    target = UPLOAD_DIR / f"{photo_id}{guessed_ext.lower()}"
    written = 0

    try:
        with target.open("wb") as out:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                written += len(chunk)
                if written > MAX_UPLOAD_BYTES:
                    raise HTTPException(status_code=413, detail="图片太大，请压缩后再上传")
                out.write(chunk)
    except Exception:
        if target.exists():
            target.unlink()
        raise

    return {
        "id": photo_id,
        "name": original_name,
        "url": f"/uploads/{target.name}",
        "contentType": content_type,
        "size": written,
        "createdAt": now_iso(),
    }


@app.delete("/api/photos/{photo_id}")
def delete_photo(photo_id: str) -> dict[str, bool]:
    if not photo_id.startswith("photo_"):
        raise HTTPException(status_code=400, detail="invalid photo id")
    deleted = False
    for candidate in UPLOAD_DIR.glob(f"{photo_id}.*"):
        candidate.unlink()
        deleted = True
    return {"deleted": deleted}


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
app.mount("/uploads", StaticFiles(directory=UPLOAD_DIR), name="uploads")


@app.get("/")
def index() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/{path:path}")
def spa_fallback(path: str) -> FileResponse:
    if path.startswith("api/"):
        raise HTTPException(status_code=404, detail="not found")
    return FileResponse(STATIC_DIR / "index.html")
