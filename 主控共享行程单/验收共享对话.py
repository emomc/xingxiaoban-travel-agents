"""Run with `python 验收共享对话.py`; uses only temporary files and synthetic IDs."""

import json
import secrets
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier

from 共享对话存储 import ConversationScope, ConversationStoreError, SQLiteConversationStore, VisibleMessage
from 行程状态 import StateError, apply_confirmation


class SharedConversationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.db_path = Path(self.temp.name) / "memory.sqlite3"
        self.secret = secrets.token_bytes(32)
        self.store = SQLiteConversationStore(self.db_path, scope_secret=self.secret)
        self.scope = ConversationScope("test-tenant/user-a", "test-conversation-1")
        self.sample = json.loads((Path(__file__).resolve().parents[1] / "平台总控联动任务流" /
                                  "研学行程单_乌兰察布_试运行.json").read_text(encoding="utf-8"))

    def assert_error(self, code, callback, cls=ConversationStoreError):
        with self.assertRaises(cls) as caught:
            callback()
        self.assertEqual(caught.exception.code, code)

    def test_shared_roles_read_same_dialogue_after_reopening(self):
        incoming = VisibleMessage("question-1", "user", "打开研学行程单")
        a = self.store.create(self.scope, self.sample, messages=(incoming,))
        changed = apply_confirmation(a["tripState"], {"selectedDestination": "包头"}, expected_revision=1)
        answer = VisibleMessage("answer-2", "assistant", "本次已选包头。", specialist="02")
        self.store.commit(self.scope, changed, expected_revision=1, expected_history_seq=1, messages=(answer,))
        other_role = SQLiteConversationStore(self.db_path, scope_secret=self.secret)
        b = other_role.load(self.scope)
        history = other_role.history(self.scope)
        self.assertEqual(b["tripState"]["selection"]["selectedDestination"], "包头")
        self.assertEqual(b["historySeq"], 2)
        self.assertEqual([item["text"] for item in history["messages"]], [incoming.text, answer.text])
        self.assertEqual(history["messages"][1]["specialist"], "02")

    def test_isolation_covers_both_owner_and_conversation(self):
        original = self.store.create(self.scope, self.sample)
        different_owner = ConversationScope("test-tenant/user-b", self.scope.conversation_id)
        different_conversation = ConversationScope(self.scope.owner_id, "test-conversation-2")
        for scope in (different_owner, different_conversation):
            self.assert_error("conversation_not_found", lambda: self.store.history(scope))
            own = self.store.create(scope)
            self.assertNotEqual(own["tripState"]["tripId"], original["tripState"]["tripId"])
            self.assertIsNone(own["tripState"]["selection"]["selectedDestination"])
            self.assert_error("wrong_trip", lambda: self.store.commit(scope, original["tripState"], expected_revision=1), StateError)
        self.assert_error("unverified_scope", lambda: self.store.load(ConversationScope("0", self.scope.conversation_id)))

    def test_history_paginates_without_duplication_and_rolls_back_conflicts(self):
        a = VisibleMessage("event-a", "user", "第一条")
        b = VisibleMessage("event-b", "assistant", "第二条", specialist="03")
        c = VisibleMessage("event-c", "user", "第三条")
        self.store.create(self.scope, self.sample, messages=(a, b))
        first = self.store.history(self.scope, limit=1)
        self.assertTrue(first["hasMore"])
        self.assertEqual(self.store.append(self.scope, (b, c)), 3)
        second = self.store.history(self.scope, after_seq=first["nextAfterSeq"], through_seq=first["historySeq"])
        self.assertEqual([item["messageId"] for item in second["messages"]], [b.message_id])
        self.assertFalse(second["hasMore"])
        self.assert_error("history_conflict", lambda: self.store.append(self.scope, (c,), expected_history_seq=2))
        latest = self.store.load(self.scope)
        altered = apply_confirmation(latest["tripState"], {"selectedDestination": "北京"}, expected_revision=1)
        attempted = VisibleMessage("event-d", "user", "未成功提交的修改")
        collision = VisibleMessage(b.message_id, "assistant", "不应覆盖第二条", specialist="03")
        self.assert_error("message_conflict", lambda: self.store.commit(self.scope, altered, expected_revision=1,
                                                                         messages=(attempted, collision)))
        self.assertEqual(self.store.load(self.scope), latest)
        self.assertEqual(len(self.store.history(self.scope)["messages"]), 3)

    def test_concurrent_revision_writers_cannot_both_succeed(self):
        original = self.store.create(self.scope, self.sample)["tripState"]
        barrier = Barrier(2, timeout=5)

        def writer(budget):
            updated = apply_confirmation(original, {"conditions": {"budgetLimit": budget}}, expected_revision=1)
            barrier.wait()
            try:
                self.store.commit(self.scope, updated, expected_revision=1,
                                  messages=(VisibleMessage(f"budget-{budget}", "assistant", str(budget), specialist="06"),))
            except ConversationStoreError as exc:
                return exc.code
            return budget

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(writer, (450, 400)))
        self.assertEqual(results.count("revision_conflict"), 1)
        winner = next(item for item in results if type(item) is int)
        self.assertEqual(self.store.load(self.scope)["tripState"]["selection"]["conditions"]["budgetLimit"], winner)
        self.assertEqual([item["text"] for item in self.store.history(self.scope)["messages"]], [str(winner)])


if __name__ == "__main__":
    unittest.main(verbosity=2)
