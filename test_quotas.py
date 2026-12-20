import unittest
from quotas import parse_agy, parse_claude, parse_codex, read_provider


class LimitsTest(unittest.TestCase):
    def test_weekly_only(self):
        row, = parse_codex({"rateLimits": {"primary": {"windowDurationMins": 10080, "usedPercent": 9}}})
        self.assertNotIn("5h", row)
        self.assertEqual(row["weekly"]["left"], 91)

    def test_codex_two_windows(self):
        row, = parse_codex({"rateLimitsByLimitId": {"codex": {
            "primary": {"windowDurationMins": 300, "usedPercent": 100},
            "secondary": {"windowDurationMins": 10080, "usedPercent": 0}}}})
        self.assertEqual(row["5h"]["left"], 0)
        self.assertEqual(row["weekly"]["left"], 100)

    def test_claude(self):
        row, = parse_claude({"five_hour": {"utilization": 12.5, "resets_at": "2026-01-01T00:00:00Z"},
                             "limits": [{"kind": "weekly_all", "percent": 61}]})
        self.assertEqual(row["5h"], {"left": 87.5, "reset": 1767225600})
        self.assertEqual(row["weekly"]["left"], 39)
        self.assertIsNone(parse_claude({"five_hour": None})[0]["5h"])

    def test_groups(self):
        rows = parse_agy({"command": {"data": {"groups": [
            {"name": "A", "buckets": [{"window": "5h", "remaining_fraction": 0.1}]},
            {"name": "B", "buckets": [{"window": "weekly", "remaining_fraction": 1}]}
        ]}}})
        self.assertEqual(rows[0]["5h"]["left"], 10)
        self.assertEqual(rows[1]["weekly"]["left"], 100)

    def test_error_redaction(self):
        def fail():
            raise OSError("private")
        self.assertNotIn("private", str(read_provider(fail)))
