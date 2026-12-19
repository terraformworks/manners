import json
import subprocess
import sys
import unittest


class DemoTests(unittest.TestCase):
    def test_module_runs_without_a_live_service(self):
        report = json.loads(
            subprocess.check_output([sys.executable, "-m", "discreet"], text=True)
        )
        self.assertEqual(
            report["personal"]["correction"],
            {
                "private": "B",
                "group": None,
                "old_send": "hold",
                "unrelated": "confirmed",
            },
        )
        self.assertEqual(report["personal"]["reopened"], ["47 units", "scuffed label"])
        self.assertEqual(report["company"]["team"], [None, None, "net 30", None])
        self.assertEqual(
            report["company"]["withdrawal"],
            {"status": "unpaid", "promise": None, "old_send": "hold"},
        )

    def test_postgres_requires_explicit_fixture_socket(self):
        from unittest.mock import patch

        from discreet import Memory

        with (
            patch.dict(
                "os.environ", {"PGHOST": "/does-not-exist", "MEMORY_TEST_PG": "0"}
            ),
            self.assertRaisesRegex(ValueError, "fixture"),
        ):
            Memory("demo", None)

    def test_topic_demo_three_installs(self):
        payload = json.loads(
            subprocess.check_output(
                [sys.executable, "-m", "discreet.tour"], text=True
            )
        )
        self.assertEqual(payload["assistant"]["before"], ["morning"])
        self.assertEqual(payload["assistant"]["group_after"], [])
        self.assertEqual(payload["assistant"]["private_value"], "B")
        self.assertEqual(payload["company"]["before"], ["balance", "promise"])
        self.assertEqual(payload["company"]["after"], ["balance"])
        self.assertEqual(
            payload["learning"]["connections"], ["probability", "weighted sums"]
        )
        self.assertEqual(payload["learning"]["after"], ["weighted sums"])
        self.assertEqual(payload["learning"]["stranger"], [])
