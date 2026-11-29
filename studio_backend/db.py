"""Thin, dependency-light SQLite layer for the Studio control center.

Stores state at ``data/studio.db`` in the checkout by default. The
path is overridable via the constructor so tests can point at a temp file or
``":memory:"``. All writes use parameterized SQL.
"""
from __future__ import annotations

import json
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any

from .schemas import RoutingPolicy

DEFAULT_DB_PATH = Path(__file__).resolve().parents[1] / "data" / "studio.db"

_SCHEMA = """
CREATE TABLE IF NOT EXISTS gallery_items (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    engine TEXT NOT NULL,
    account TEXT NOT NULL,
    gpu TEXT NOT NULL DEFAULT '',
    prompt TEXT NOT NULL DEFAULT '',
    negative_prompt TEXT NOT NULL DEFAULT '',
    params TEXT NOT NULL DEFAULT '{}',
    file_path TEXT NOT NULL,
    url TEXT NOT NULL DEFAULT '',
    width INTEGER,
    height INTEGER,
    duration_sec REAL,
    est_cost_usd REAL NOT NULL DEFAULT 0.0,
    starred INTEGER NOT NULL DEFAULT 0,
    parent_id TEXT,
    created_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    engine TEXT NOT NULL,
    status TEXT NOT NULL,
    stage TEXT NOT NULL DEFAULT 'Queued',
    account TEXT,
    gpu TEXT,
    failover_note TEXT,
    prompt TEXT NOT NULL DEFAULT '',
    params TEXT NOT NULL DEFAULT '{}',
    output_ids TEXT NOT NULL DEFAULT '[]',
    error TEXT,
    est_cost_usd REAL NOT NULL DEFAULT 0.0,
    duration_sec REAL,
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL DEFAULT 'New conversation',
    model TEXT NOT NULL DEFAULT 'uncensored-creative',
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at REAL NOT NULL,
    content_is_json INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS usage_ledger (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts REAL NOT NULL,
    account TEXT NOT NULL,
    kind TEXT NOT NULL,
    engine TEXT NOT NULL DEFAULT '',
    gpu TEXT NOT NULL DEFAULT '',
    cost_usd REAL NOT NULL DEFAULT 0.0,
    job_id TEXT
);
"""


class StudioDB:
    """SQLite persistence for gallery, jobs, chat, settings, and usage."""

    def __init__(self, db_path: str | Path | None = None):
        self._path = str(db_path or DEFAULT_DB_PATH)
        self._local = threading.local()
        self._initialize()

    # -- connection management ------------------------------------------- #
    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self._path, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        return conn

    def conn(self) -> sqlite3.Connection:
        conn = getattr(self._local, "conn", None)
        if conn is None:
            conn = self._connect()
            self._local.conn = conn
        return conn

    def _initialize(self) -> None:
        parent = Path(self._path).parent
        if self._path != ":memory:" and parent:
            parent.mkdir(parents=True, exist_ok=True)
        conn = self._connect()
        try:
            conn.executescript(_SCHEMA)
            columns = conn.execute("PRAGMA table_info(messages)").fetchall()
            if not any(column["name"] == "content_is_json" for column in columns):
                conn.execute("ALTER TABLE messages ADD COLUMN content_is_json INTEGER NOT NULL DEFAULT 0")
            conn.commit()
        finally:
            conn.close()

    def close(self) -> None:
        conn = getattr(self._local, "conn", None)
        if conn is not None:
            conn.close()
            self._local.conn = None

    # -- generic helpers -------------------------------------------------- #
    def _row_to_dict(self, row: sqlite3.Row | None) -> dict[str, Any] | None:
        if row is None:
            return None
        return dict(row)

    # -- gallery ---------------------------------------------------------- #
    def insert_gallery_item(self, item: dict[str, Any]) -> dict[str, Any]:
        params = item.get("params", {})
        conn = self.conn()
        conn.execute(
            """
            INSERT INTO gallery_items
              (id, kind, engine, account, gpu, prompt, negative_prompt, params,
               file_path, url, width, height, duration_sec, est_cost_usd,
               starred, parent_id, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                item["id"],
                item["kind"],
                item["engine"],
                item.get("account", ""),
                item.get("gpu", ""),
                item.get("prompt", ""),
                item.get("negative_prompt", ""),
                json.dumps(params),
                item["file_path"],
                item.get("url", ""),
                item.get("width"),
                item.get("height"),
                item.get("duration_sec"),
                item.get("est_cost_usd", 0.0),
                1 if item.get("starred", False) else 0,
                item.get("parent_id"),
                item.get("created_at", time.time()),
            ),
        )
        conn.commit()
        return self.get_gallery_item(item["id"])

    def get_gallery_item(self, item_id: str) -> dict[str, Any] | None:
        row = self.conn().execute(
            "SELECT * FROM gallery_items WHERE id = ?", (item_id,)
        ).fetchone()
        return self._decode_gallery(self._row_to_dict(row))

    def list_gallery_items(
        self, kind: str | None = None, limit: int = 100, offset: int = 0,
        *, engine: str | None = None, account: str | None = None,
        starred: bool | None = None, q: str | None = None,
    ) -> list[dict[str, Any]]:
        sql = "SELECT * FROM gallery_items"
        args: list[Any] = []
        conditions = []
        for column, value in (("kind", kind), ("engine", engine), ("account", account), ("starred", starred)):
            if value is not None:
                conditions.append(f"{column} = ?")
                args.append(value)
        if q:
            conditions.append("instr(lower(prompt), lower(?)) > 0")
            args.append(q)
        if conditions:
            sql += " WHERE " + " AND ".join(conditions)
        sql += " ORDER BY created_at DESC LIMIT ? OFFSET ?"
        args.extend([limit, offset])
        rows = self.conn().execute(sql, args).fetchall()
        return [self._decode_gallery(self._row_to_dict(r)) for r in rows]

    def set_gallery_starred(self, item_id: str, starred: bool) -> bool:
        conn = self.conn()
        cur = conn.execute(
            "UPDATE gallery_items SET starred = ? WHERE id = ?",
            (1 if starred else 0, item_id),
        )
        conn.commit()
        return cur.rowcount > 0

    def delete_gallery_item(self, item_id: str) -> bool:
        conn = self.conn()
        cur = conn.execute("DELETE FROM gallery_items WHERE id = ?", (item_id,))
        conn.commit()
        return cur.rowcount > 0

    @staticmethod
    def _decode_gallery(item: dict[str, Any] | None) -> dict[str, Any] | None:
        if item is None:
            return None
        item["params"] = json.loads(item.get("params") or "{}")
        item["starred"] = bool(item.get("starred"))
        return item

    # -- jobs ------------------------------------------------------------- #
    def upsert_job(self, job: dict[str, Any]) -> dict[str, Any]:
        conn = self.conn()
        conn.execute(
            """
            INSERT INTO jobs
              (id, kind, engine, status, stage, account, gpu, failover_note,
               prompt, params, output_ids, error, est_cost_usd, duration_sec,
               created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
              status = excluded.status,
              stage = excluded.stage,
              account = excluded.account,
              gpu = excluded.gpu,
              failover_note = excluded.failover_note,
              error = excluded.error,
              output_ids = excluded.output_ids,
              duration_sec = excluded.duration_sec,
              updated_at = excluded.updated_at
            """,
            (
                job["id"],
                job["kind"],
                job["engine"],
                job.get("status", "queued"),
                job.get("stage", "Queued"),
                job.get("account"),
                job.get("gpu"),
                job.get("failover_note"),
                job.get("prompt", ""),
                json.dumps(job.get("params", {})),
                json.dumps(job.get("output_ids", [])),
                job.get("error"),
                job.get("est_cost_usd", 0.0),
                job.get("duration_sec"),
                job.get("created_at", time.time()),
                job.get("updated_at", time.time()),
            ),
        )
        conn.commit()
        return self.get_job(job["id"])

    def get_job(self, job_id: str) -> dict[str, Any] | None:
        row = self.conn().execute(
            "SELECT * FROM jobs WHERE id = ?", (job_id,)
        ).fetchone()
        return self._decode_job(self._row_to_dict(row))

    def list_jobs(self, limit: int = 100, offset: int = 0) -> list[dict[str, Any]]:
        rows = self.conn().execute(
            "SELECT * FROM jobs ORDER BY created_at DESC LIMIT ? OFFSET ?",
            (limit, offset),
        ).fetchall()
        return [self._decode_job(self._row_to_dict(r)) for r in rows]

    @staticmethod
    def _decode_job(job: dict[str, Any] | None) -> dict[str, Any] | None:
        if job is None:
            return None
        job["params"] = json.loads(job.get("params") or "{}")
        job["output_ids"] = json.loads(job.get("output_ids") or "[]")
        return job

    # -- conversations & messages ---------------------------------------- #
    def create_conversation(self, conv_id: str, title: str = "New conversation", model: str = "uncensored-creative") -> dict[str, Any]:
        now = time.time()
        self.conn().execute(
            "INSERT INTO conversations (id, title, model, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
            (conv_id, title, model, now, now),
        )
        self.conn().commit()
        return self.get_conversation(conv_id)

    def get_conversation(self, conv_id: str) -> dict[str, Any] | None:
        row = self.conn().execute(
            "SELECT * FROM conversations WHERE id = ?", (conv_id,)
        ).fetchone()
        return self._row_to_dict(row)

    def list_conversations(self, limit: int = 100) -> list[dict[str, Any]]:
        rows = self.conn().execute(
            "SELECT * FROM conversations ORDER BY updated_at DESC LIMIT ?", (limit,)
        ).fetchall()
        return [{**dict(row), "messages": self.list_messages(row["id"])} for row in rows]

    def delete_conversation(self, conv_id: str) -> bool:
        conn = self.conn()
        cur = conn.execute("DELETE FROM conversations WHERE id = ?", (conv_id,))
        conn.commit()
        return cur.rowcount > 0

    def add_message(self, conversation_id: str, role: str, content: Any) -> dict[str, Any]:
        conn = self.conn()
        now = time.time()
        cur = conn.execute(
            "INSERT INTO messages (conversation_id, role, content, created_at, content_is_json) VALUES (?, ?, ?, ?, 1)",
            (conversation_id, role, json.dumps(content), now),
        )
        conn.execute(
            "UPDATE conversations SET updated_at = ? WHERE id = ?", (now, conversation_id)
        )
        conn.commit()
        return {"id": cur.lastrowid, "conversation_id": conversation_id, "role": role, "content": content, "created_at": now}

    def list_messages(self, conversation_id: str) -> list[dict[str, Any]]:
        rows = self.conn().execute(
            "SELECT * FROM messages WHERE conversation_id = ? ORDER BY id ASC",
            (conversation_id,),
        ).fetchall()
        messages = [dict(row) for row in rows]
        for message in messages:
            encoded = message.pop("content_is_json")
            if encoded or message["role"] != "assistant":
                try:
                    message["content"] = json.loads(message["content"])
                except json.JSONDecodeError:
                    # Older callers could also store plain text.
                    pass
        return messages

    # -- settings --------------------------------------------------------- #
    def get_setting(self, key: str, default: Any = None) -> Any:
        row = self.conn().execute(
            "SELECT value FROM settings WHERE key = ?", (key,)
        ).fetchone()
        if row is None:
            return default
        try:
            return json.loads(row["value"])
        except json.JSONDecodeError:
            return row["value"]

    def set_setting(self, key: str, value: Any) -> None:
        conn = self.conn()
        conn.execute(
            "INSERT INTO settings (key, value) VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (key, json.dumps(value)),
        )
        conn.commit()

    def get_policy(self) -> RoutingPolicy:
        data = self.get_setting("routing_policy", {})
        if isinstance(data, RoutingPolicy):
            return data
        return RoutingPolicy.model_validate(data)

    def set_policy(self, policy: RoutingPolicy) -> None:
        self.set_setting("routing_policy", policy.model_dump())

    # -- usage ledger ----------------------------------------------------- #
    def add_usage(self, account: str, kind: str, cost_usd: float, engine: str = "", gpu: str = "", job_id: str | None = None) -> None:
        self.conn().execute(
            "INSERT INTO usage_ledger (ts, account, kind, engine, gpu, cost_usd, job_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (time.time(), account, kind, engine, gpu, cost_usd, job_id),
        )
        self.conn().commit()

    def list_usage(self, limit: int = 100) -> list[dict[str, Any]]:
        rows = self.conn().execute(
            "SELECT * FROM usage_ledger ORDER BY ts DESC LIMIT ?", (limit,)
        ).fetchall()
        return [self._row_to_dict(r) for r in rows]
