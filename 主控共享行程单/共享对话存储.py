"""SQLite reference for one authenticated conversation's trip and visible dialogue.

Server code must supply verified scope and visible events. This module does not
authenticate requests, deploy a service, or rely on a platform worker's local disk.
"""

import hashlib
import hmac
import json
import sqlite3
import uuid
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

from 行程状态 import STATE_SCHEMA, StateError, load_state


_SQL_MAX = 2**63 - 1
_AUTHOR = {"user", "assistant"}
_INVALID_SCOPE = {"", "0", "-1", "none", "null", "undefined", "anonymous", "guest", "未登录"}
_SCHEMA = """
CREATE TABLE IF NOT EXISTS trip_conversations (
    scope_key TEXT PRIMARY KEY,
    trip_id TEXT NOT NULL UNIQUE,
    revision INTEGER NOT NULL CHECK(revision > 0),
    history_seq INTEGER NOT NULL CHECK(history_seq >= 0),
    state_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS trip_visible_messages (
    scope_key TEXT NOT NULL REFERENCES trip_conversations(scope_key) ON DELETE CASCADE,
    seq INTEGER NOT NULL CHECK(seq > 0),
    message_id TEXT NOT NULL,
    author TEXT NOT NULL CHECK(author IN ('user', 'assistant')),
    specialist TEXT,
    body TEXT NOT NULL,
    recorded_at TEXT NOT NULL,
    PRIMARY KEY(scope_key, seq),
    UNIQUE(scope_key, message_id)
);
"""


class ConversationStoreError(ValueError):
    def __init__(self, code, message):
        self.code = code
        super().__init__(message)


@dataclass(frozen=True, slots=True)
class ConversationScope:
    """Trusted server context; owner_id includes the authenticated tenant namespace."""

    owner_id: str
    conversation_id: str


@dataclass(frozen=True, slots=True)
class VisibleMessage:
    """An actual visible message with a retry-stable server/platform event ID."""

    message_id: str
    author: str
    text: str
    specialist: str | None = None


def _fail(code, message):
    raise ConversationStoreError(code, message)


def _key_text(value):
    return isinstance(value, str) and 1 <= len(value) <= 512 and value == value.strip() and not any(ord(ch) < 32 for ch in value)


def _counter(value, name, *, minimum=0):
    if type(value) is not int or not minimum <= value <= _SQL_MAX:
        _fail("invalid_counter", f"{name} 无效。")
    return value


def _dump(state):
    return json.dumps(state, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


def _time():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def _events(messages):
    if not isinstance(messages, (list, tuple)) or len(messages) > 100:
        _fail("invalid_messages", "请分批传入可见消息。")
    for message in messages:
        if not isinstance(message, VisibleMessage) or not _key_text(message.message_id):
            _fail("invalid_message", "消息缺少可靠的事件标识。")
        if message.author not in ("user", "assistant"):
            _fail("invalid_message", "只保存访客可见的用户与助手消息。")
        if not isinstance(message.text, str) or not message.text.strip() or len(message.text) > 1_000_000:
            _fail("invalid_message", "可见消息缺少正文或正文过长。")
        if message.specialist is not None and (
            message.author != "assistant" or not _key_text(message.specialist) or len(message.specialist) > 40
        ):
            _fail("invalid_message", "消息的角色标记无效。")
    return tuple(messages)


class SQLiteConversationStore:
    """One local private database. HMAC scope key hides raw authenticated IDs at rest."""

    def __init__(self, database, *, scope_secret):
        if not isinstance(scope_secret, bytes) or len(scope_secret) < 32:
            _fail("missing_scope_secret", "共享对话服务需要单独配置会话密钥。")
        if str(database) == ":memory:":
            _fail("invalid_database", "请选择服务器私有的 SQLite 文件。")
        self.database = str(Path(database).resolve())
        self._scope_secret = scope_secret
        with self._connect() as conn:
            conn.execute("PRAGMA journal_mode = WAL")
            conn.executescript(_SCHEMA)

    @contextmanager
    def _connect(self, *, write=False):
        conn = sqlite3.connect(self.database, timeout=10, isolation_level=None)
        try:
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA foreign_keys = ON")
            if write:
                conn.execute("BEGIN IMMEDIATE")
            yield conn
            if write:
                conn.commit()
        except BaseException:
            if conn.in_transaction:
                conn.rollback()
            raise
        finally:
            conn.close()

    def _scope(self, scope):
        if not isinstance(scope, ConversationScope) or any(
            not _key_text(value) or value.casefold() in _INVALID_SCOPE for value in (scope.owner_id, scope.conversation_id)
        ):
            _fail("unverified_scope", "缺少经过认证的用户或会话，未读取共享对话。")
        data = _dump([scope.owner_id, scope.conversation_id]).encode("utf-8")
        return hmac.new(self._scope_secret, b"trip-conversation-v1\x00" + data, hashlib.sha256).hexdigest()

    def _row(self, conn, key):
        row = conn.execute("SELECT * FROM trip_conversations WHERE scope_key = ?", (key,)).fetchone()
        if row is None:
            _fail("conversation_not_found", "当前会话没有已保存的行程。")
        return row

    def _state(self, row):
        try:
            state = load_state(row["state_json"], trip_id=row["trip_id"])
        except StateError:
            _fail("storage_mismatch", "存储中的行程数据不一致。")
        if state["revision"] != row["revision"]:
            _fail("storage_mismatch", "存储中的行程版本不一致。")
        return state

    def _snapshot(self, row):
        return {"tripState": self._state(row), "historySeq": row["history_seq"]}

    def _check_seq(self, row, expected):
        if expected is not None and _counter(expected, "对话序号") != row["history_seq"]:
            _fail("history_conflict", "对话已有更新，请重新读取同一会话后继续。")

    def _append(self, conn, row, messages):
        key = row["scope_key"]
        seq = row["history_seq"]
        for message in messages:
            old = conn.execute(
                "SELECT author, specialist, body FROM trip_visible_messages WHERE scope_key = ? AND message_id = ?",
                (key, message.message_id),
            ).fetchone()
            visible = (message.author, message.specialist, message.text)
            if old is not None:
                if tuple(old) != visible:
                    _fail("message_conflict", "相同消息编号对应了不同的可见内容。")
                continue
            seq = _counter(seq + 1, "对话序号", minimum=1)
            conn.execute(
                "INSERT INTO trip_visible_messages (scope_key, seq, message_id, author, specialist, body, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (key, seq, message.message_id, *visible, _time()),
            )
        return seq

    def create(self, scope, initial_state=None, *, messages=()):
        """Create one fresh trip, never attach another conversation's snapshot."""
        key = self._scope(scope)
        messages = _events(messages)
        candidate = load_state(initial_state)
        if candidate["revision"] != 1 or candidate["artifacts"]:
            _fail("invalid_initial_state", "新会话只能导入已填条件，不能附接已有行程结果。")
        state = load_state(candidate["selection"], trip_id=uuid.uuid4().hex)
        with self._connect(write=True) as conn:
            old = conn.execute("SELECT 1 FROM trip_conversations WHERE scope_key = ?", (key,)).fetchone()
            if old is not None:
                _fail("conversation_exists", "当前会话已有行程，请续办已有行程。")
            conn.execute(
                "INSERT INTO trip_conversations (scope_key, trip_id, revision, history_seq, state_json) VALUES (?, ?, 1, 0, ?)",
                (key, state["tripId"], _dump(state)),
            )
            seq = self._append(conn, self._row(conn, key), messages)
            conn.execute("UPDATE trip_conversations SET history_seq = ? WHERE scope_key = ?", (seq, key))
        return {"tripState": state, "historySeq": seq}

    def load(self, scope):
        with self._connect() as conn:
            return self._snapshot(self._row(conn, self._scope(scope)))

    def commit(self, scope, state, *, expected_revision, messages=(), expected_history_seq=None):
        """Atomically store a trusted orchestration batch and its visible messages."""
        key = self._scope(scope)
        revision = _counter(expected_revision, "行程版本", minimum=1)
        messages = _events(messages)
        if not isinstance(state, dict) or state.get("schemaVersion") != STATE_SCHEMA:
            _fail("invalid_state", "写入时需要总控生成的完整行程单。")
        with self._connect(write=True) as conn:
            row = self._row(conn, key)
            if row["revision"] != revision:
                _fail("revision_conflict", "行程单已由另一步更新，请重新读取后再写入。")
            self._check_seq(row, expected_history_seq)
            updated = load_state(state, trip_id=row["trip_id"])
            next_rev = _counter(updated["revision"], "行程版本", minimum=1)
            encoded = _dump(updated)
            if next_rev < revision or (next_rev == revision and encoded != row["state_json"]):
                _fail("revision_conflict", "行程内容有变化时必须推进版本。")
            seq = self._append(conn, row, messages)
            count = conn.execute(
                "UPDATE trip_conversations SET revision = ?, history_seq = ?, state_json = ? WHERE scope_key = ? AND revision = ? AND history_seq = ?",
                (next_rev, seq, encoded, key, revision, row["history_seq"]),
            ).rowcount
            if count != 1:
                _fail("revision_conflict", "本次写入时行程或对话已更新。")
        return {"tripState": updated, "historySeq": seq}

    def append(self, scope, messages, *, expected_history_seq=None):
        key = self._scope(scope)
        messages = _events(messages)
        with self._connect(write=True) as conn:
            row = self._row(conn, key)
            self._check_seq(row, expected_history_seq)
            seq = self._append(conn, row, messages)
            conn.execute("UPDATE trip_conversations SET history_seq = ? WHERE scope_key = ?", (seq, key))
        return seq

    def history(self, scope, *, after_seq=0, limit=100, through_seq=None):
        """Read the whole visible transcript by paging; keep the first watermark."""
        key = self._scope(scope)
        after_seq = _counter(after_seq, "起始对话序号")
        limit = _counter(limit, "每页条数", minimum=1)
        if limit > 200:
            _fail("invalid_limit", "每页最多读取 200 条对话。")
        with self._connect() as conn:
            seq = self._row(conn, key)["history_seq"]
            through = seq if through_seq is None else _counter(through_seq, "历史快照序号")
            if not after_seq <= through <= seq:
                _fail("invalid_counter", "对话分页不属于当前历史快照。")
            rows = conn.execute(
                "SELECT seq, message_id, author, specialist, body, recorded_at FROM trip_visible_messages WHERE scope_key = ? AND seq > ? AND seq <= ? ORDER BY seq LIMIT ?",
                (key, after_seq, through, limit),
            ).fetchall()
        messages = [
            {"seq": row["seq"], "messageId": row["message_id"], "author": row["author"],
             "specialist": row["specialist"], "text": row["body"], "recordedAt": row["recorded_at"]}
            for row in rows
        ]
        next_after = rows[-1]["seq"] if rows else after_seq
        return {"messages": messages, "historySeq": through, "nextAfterSeq": next_after, "hasMore": next_after < through}
