"""Unit tests for linux/soak_metrics.py (stdlib only, no I/O)."""
import copy, pathlib, sys, unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from soak_metrics import summarize

EXACT_KEYS = {
    "verified",
    "failed",
    "unfinished",
    "activeSeconds",
    "idleSeconds",
    "elapsedSeconds",
    "peakRssKiB",
}


def rec(slot_id, rev="r1", started=100, finished=120, verified=True):
    return {
        "id": slot_id,
        "revision": rev,
        "started": started,
        "finished": finished,
        "verified": verified,
    }


class SoakMetricsTests(unittest.TestCase):
    def _assert_exact_summary(self, got, expected):
        self.assertEqual(set(got.keys()), EXACT_KEYS)
        self.assertEqual(got, expected)
        for key in ("verified", "failed", "unfinished", "activeSeconds", "idleSeconds", "elapsedSeconds"):
            self.assertIs(type(got[key]), int, f"{key} must be exact int, got {got[key]!r}")
        if got["peakRssKiB"] is not None:
            self.assertIs(type(got["peakRssKiB"]), int)

    def test_empty_window_real_idle_delay_and_rss_handling(self):
        # 5-hour (18000s) idle window with omitted peak_rss_kib: never fabricates RSS or cost
        self._assert_exact_summary(
            summarize([], started=1000, now=19000),
            {
                "verified": 0,
                "failed": 0,
                "unfinished": 0,
                "activeSeconds": 0,
                "idleSeconds": 18000,
                "elapsedSeconds": 18000,
                "peakRssKiB": None,
            },
        )
        # Zero-length window, explicit None, zero RSS, and positive RSS returned unchanged
        self._assert_exact_summary(
            summarize([], started=500, now=500, peak_rss_kib=None),
            {
                "verified": 0,
                "failed": 0,
                "unfinished": 0,
                "activeSeconds": 0,
                "idleSeconds": 0,
                "elapsedSeconds": 0,
                "peakRssKiB": None,
            },
        )
        self._assert_exact_summary(
            summarize([], started=500, now=560, peak_rss_kib=0),
            {
                "verified": 0,
                "failed": 0,
                "unfinished": 0,
                "activeSeconds": 0,
                "idleSeconds": 60,
                "elapsedSeconds": 60,
                "peakRssKiB": 0,
            },
        )
        self._assert_exact_summary(
            summarize([], started=500, now=560, peak_rss_kib=262144),
            {
                "verified": 0,
                "failed": 0,
                "unfinished": 0,
                "activeSeconds": 0,
                "idleSeconds": 60,
                "elapsedSeconds": 60,
                "peakRssKiB": 262144,
            },
        )

    def test_overlap_adjacency_revisions_and_no_input_mutation(self):
        # Unsorted intervals:
        #   [100, 140] U [120, 170] U [125, 135] = [100, 170] (70s)
        #   [200, 230] U [230, 250] = [200, 250] (50s, adjacent)
        #   [260, 260] = 0s (zero-duration terminal attempt)
        # Total active = 120s in [100, 400] (elapsed 300s -> idle 180s).
        attempts = [
            rec("s2", "r1", 230, 250, True),
            rec("s1", "r2", 120, 170, True),  # same id, distinct revision allowed
            rec("s1", "r1", 100, 140, True),
            rec("s3", "r1", 125, 135, True),  # contained inside [100, 170]
            rec("s4", "r1", 200, 230, True),  # adjacent to s2
            rec("s5", "r1", 260, 260, True),  # zero-length terminal
        ]
        snap = copy.deepcopy(attempts)
        got = summarize(attempts, started=100, now=400, peak_rss_kib=128000)
        self._assert_exact_summary(
            got,
            {
                "verified": 6,
                "failed": 0,
                "unfinished": 0,
                "activeSeconds": 120,
                "idleSeconds": 180,
                "elapsedSeconds": 300,
                "peakRssKiB": 128000,
            },
        )
        self.assertEqual(attempts, snap)

    def test_failed_time_retained_and_unfinished_runs_through_now(self):
        # Sole failed attempt retains its active time and counts as failed, not verified
        self._assert_exact_summary(
            summarize([rec("f1", "r1", 110, 140, False)], started=100, now=200),
            {
                "verified": 0,
                "failed": 1,
                "unfinished": 0,
                "activeSeconds": 30,
                "idleSeconds": 70,
                "elapsedSeconds": 100,
                "peakRssKiB": None,
            },
        )
        # Sole unfinished attempt runs [150, 200] and is never counted as verified or failed
        self._assert_exact_summary(
            summarize([rec("u1", "r1", 150, None, None)], started=100, now=200),
            {
                "verified": 0,
                "failed": 0,
                "unfinished": 1,
                "activeSeconds": 50,
                "idleSeconds": 50,
                "elapsedSeconds": 100,
                "peakRssKiB": None,
            },
        )
        # Mixed verified + failed + unfinished with overlap:
        # [100, 130] verified, [120, 150] failed, [170, 200] unfinished -> 50 + 30 = 80s active
        attempts = [
            rec("v1", "r1", 100, 130, True),
            rec("f1", "r1", 120, 150, False),
            rec("u1", "r1", 170, None, None),
        ]
        self._assert_exact_summary(
            summarize(attempts, started=100, now=200, peak_rss_kib=4096),
            {
                "verified": 1,
                "failed": 1,
                "unfinished": 1,
                "activeSeconds": 80,
                "idleSeconds": 20,
                "elapsedSeconds": 100,
                "peakRssKiB": 4096,
            },
        )

    def test_clipping_to_window_bounds(self):
        # Attempt starting before window clips to [started, finished]; wholly prior clips to 0
        attempts = [
            rec("pre", "r1", 50, 90, True),
            rec("cross", "r1", 80, 120, False),
        ]
        self._assert_exact_summary(
            summarize(attempts, started=100, now=200),
            {
                "verified": 1,
                "failed": 1,
                "unfinished": 0,
                "activeSeconds": 20,
                "idleSeconds": 80,
                "elapsedSeconds": 100,
                "peakRssKiB": None,
            },
        )
        # Unfinished attempt started before window clips to full [started, now]
        self._assert_exact_summary(
            summarize([rec("u_pre", "r1", 80, None, None)], started=100, now=200),
            {
                "verified": 0,
                "failed": 0,
                "unfinished": 1,
                "activeSeconds": 100,
                "idleSeconds": 0,
                "elapsedSeconds": 100,
                "peakRssKiB": None,
            },
        )

    def test_rejects_duplicate_id_revision_and_invalid_chronology(self):
        bad_cases = (
            ("dup_same_outcome", [rec("a", "r1", 100, 110, True), rec("a", "r1", 120, 130, True)], 100, 200, None),
            ("dup_mixed_state", [rec("a", "r1", 100, 110, False), rec("a", "r1", 120, None, None)], 100, 200, None),
            ("now_before_started", [], 200, 199, None),
            ("finish_before_start", [rec("a", "r1", 150, 149, True)], 100, 200, None),
            ("finish_after_now", [rec("a", "r1", 150, 201, True)], 100, 200, None),
            ("start_after_now_done", [rec("a", "r1", 201, 201, True)], 100, 200, None),
            ("start_after_now_open", [rec("a", "r1", 201, None, None)], 100, 200, None),
            ("open_with_verified_true", [rec("a", "r1", 110, None, True)], 100, 200, None),
            ("open_with_verified_false", [rec("a", "r1", 110, None, False)], 100, 200, None),
            ("closed_with_verified_none", [rec("a", "r1", 110, 120, None)], 100, 200, None),
            ("negative_rss", [], 100, 200, -1),
        )
        for label, attempts, started, now, rss in bad_cases:
            with self.subTest(case=label):
                with self.assertRaises(ValueError):
                    summarize(attempts, started=started, now=now, peak_rss_kib=rss)

    def test_rejects_invalid_shapes_times_and_types(self):
        bad_cases = (
            ("bool_window_started", [], True, 200, None),
            ("bool_window_now", [], 0, True, None),
            ("float_window_started", [], 100.0, 200, None),
            ("str_window_now", [], 100, "200", None),
            ("bool_rss_true", [], 100, 200, True),
            ("bool_rss_false", [], 100, 200, False),
            ("float_rss", [], 100, 200, 128.0),
            ("str_rss", [], 100, 200, "128"),
            ("bool_attempt_started", [rec("a", "r1", True, 120, True)], 0, 200, None),
            ("bool_attempt_finished", [rec("a", "r1", 0, True, True)], 0, 200, None),
            ("float_attempt_started", [rec("a", "r1", 100.0, 120, True)], 100, 200, None),
            ("float_attempt_finished", [rec("a", "r1", 100, 120.5, True)], 100, 200, None),
            ("none_attempt_started", [rec("a", "r1", None, None, None)], 100, 200, None),
            ("int_verified", [rec("a", "r1", 100, 120, 1)], 100, 200, None),
            ("str_verified", [rec("a", "r1", 100, 120, "true")], 100, 200, None),
            ("missing_key", [{"id": "a", "revision": "r1", "started": 100, "finished": 120}], 100, 200, None),
            ("extra_key", [{**rec("a"), "cost": 0}], 100, 200, None),
            ("empty_id", [rec("", "r1", 100, 120, True)], 100, 200, None),
            ("none_id", [rec(None, "r1", 100, 120, True)], 100, 200, None),
            ("none_revision", [rec("a", None, 100, 120, True)], 100, 200, None),
            ("non_dict_attempt", ["not-a-dict"], 100, 200, None),
            ("non_list_attempts", "not-a-list", 100, 200, None),
            ("dict_attempts", {"a": rec("a")}, 100, 200, None),
        )
        for label, attempts, started, now, rss in bad_cases:
            with self.subTest(case=label):
                with self.assertRaises((ValueError, TypeError)):
                    summarize(attempts, started=started, now=now, peak_rss_kib=rss)


if __name__ == "__main__":
    unittest.main()
