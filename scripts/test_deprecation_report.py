"""Unit tests for scripts/deprecation_report.py (M6 observation).

Run: python3 -m unittest discover -s scripts -p 'test_deprecation_report.py' -v
"""

import importlib.util
import sys
import unittest
from pathlib import Path

_spec = importlib.util.spec_from_file_location(
    "deprecation_report", Path(__file__).with_name("deprecation_report.py"))
report = importlib.util.module_from_spec(_spec)
sys.modules[_spec.name] = report
_spec.loader.exec_module(report)

DAY = 86_400
SINCE = report.parse_time("2027-01-01T00:00:00Z")


def line(item, ts, detail="x"):
    return f"PANGHU_DEPRECATION v=1 ts={int(ts)} item={item} detail={detail}"


def build(lines, *, as_of, since=SINCE, coverage=True, **kwargs):
    hits, malformed, unknown = report.parse_lines(lines)
    result = report.build_report(
        hits, since=since, as_of=as_of, required_days=14,
        coverage_start=since if coverage else None,
        coverage_end=as_of if coverage else None,
        malformed=malformed, unknown=unknown, **kwargs)
    return {row["item"]: row for row in result["items"]}, result


class DeprecationReportTest(unittest.TestCase):
    def test_exactly_14_zero_days_is_eligible_one_second_less_is_not(self):
        rows, _ = build([], as_of=SINCE + 14 * DAY)
        self.assertTrue(rows["legacy-env-guard"]["retirement_eligible"])
        self.assertEqual(rows["legacy-env-guard"]["zero_days"], 14)
        rows, _ = build([], as_of=SINCE + 14 * DAY - 1)
        self.assertFalse(rows["legacy-env-guard"]["retirement_eligible"])
        self.assertEqual(rows["legacy-env-guard"]["zero_days"], 13)

    def test_hit_resets_zero_window(self):
        hit_at = SINCE + 10 * DAY
        rows, _ = build([line("legacy-env-guard", hit_at)],
                        as_of=SINCE + 20 * DAY)
        row = rows["legacy-env-guard"]
        self.assertEqual((row["calls_total"], row["calls_in_window"],
                          row["zero_days"]), (1, 1, 10))
        self.assertFalse(row["retirement_eligible"])
        rows, _ = build([line("legacy-env-guard", hit_at)],
                        as_of=hit_at + 14 * DAY)
        self.assertTrue(rows["legacy-env-guard"]["retirement_eligible"])

    def test_hit_before_since_does_not_extend_window(self):
        rows, _ = build([line("legacy-env-guard", SINCE - DAY)],
                        as_of=SINCE + 14 * DAY)
        row = rows["legacy-env-guard"]
        self.assertEqual((row["calls_total"], row["calls_in_window"]), (1, 0))
        self.assertTrue(row["retirement_eligible"])

    def test_no_since_or_no_coverage_never_eligible(self):
        rows, _ = build([], as_of=SINCE + 365 * DAY, since=None)
        self.assertIsNone(rows["legacy-env-guard"]["zero_days"])
        self.assertIn("observation-start-not-set",
                      rows["legacy-env-guard"]["blocked_by"])
        rows, _ = build([], as_of=SINCE + 365 * DAY, coverage=False)
        self.assertIn("coverage-not-attested",
                      rows["legacy-env-guard"]["blocked_by"])

    def test_coverage_gap_blocks(self):
        hits, _, _ = report.parse_lines([])
        result = report.build_report(
            hits, since=SINCE, as_of=SINCE + 30 * DAY, required_days=14,
            coverage_start=SINCE + DAY, coverage_end=SINCE + 30 * DAY)
        row = result["items"][0]
        self.assertIn("coverage-gap", row["blocked_by"])
        self.assertFalse(row["retirement_eligible"])

    def test_client_partial_and_none_scopes_are_gated(self):
        rows, _ = build([], as_of=SINCE + 30 * DAY)
        self.assertFalse(rows["legacy-auth-storage-purge"]
                         ["retirement_eligible"])
        self.assertFalse(rows["legacy-envelope-marker-neutralize"]
                         ["retirement_eligible"])
        self.assertFalse(rows["legacy-protocol-alias"]
                         ["retirement_eligible"])
        rows, _ = build([], as_of=SINCE + 30 * DAY,
                        allow_client=True, allow_partial=True)
        self.assertTrue(rows["legacy-auth-storage-purge"]
                        ["retirement_eligible"])
        self.assertTrue(rows["legacy-envelope-marker-neutralize"]
                        ["retirement_eligible"])
        # Even with every attestation, "no alias exists" is not a
        # zero-call retirement decision.
        self.assertFalse(rows["legacy-protocol-alias"]
                         ["retirement_eligible"])

    def test_future_hit_blocks_and_is_not_counted_as_last(self):
        rows, _ = build([line("legacy-env-guard", SINCE + 40 * DAY)],
                        as_of=SINCE + 30 * DAY)
        row = rows["legacy-env-guard"]
        self.assertEqual((row["calls_total"], row["future_calls"]), (0, 1))
        self.assertIn("future-hit-clock-skew", row["blocked_by"])

    def test_malformed_unknown_and_noise_lines(self):
        lines = [
            "ordinary log line",
            "PANGHU_DEPRECATION v=2 ts=1 item=legacy-env-guard",
            "PANGHU_DEPRECATION v=1 item=legacy-env-guard",
            "PANGHU_DEPRECATION v=1 ts=nope item=legacy-env-guard",
            line("some-unknown-item", SINCE),
            # Prefixed log lines (container timestamps) still parse, and
            # ISO timestamps are accepted.
            "2027-01-02T00:00:00Z " + line(
                "legacy-env-guard", SINCE).replace(
                    f"ts={int(SINCE)}", "ts=2027-01-01T12:00:00Z"),
        ]
        hits, malformed, unknown = report.parse_lines(lines)
        self.assertEqual((len(hits), malformed, unknown),
                         (1, 3, ["some-unknown-item"]))

    def test_dedupe_exact_lines_only_when_requested(self):
        lines = [line("legacy-env-guard", SINCE)] * 3
        self.assertEqual(len(report.parse_lines(lines)[0]), 3)
        self.assertEqual(len(report.parse_lines(lines, dedupe=True)[0]), 1)

    def test_parse_time_forms(self):
        self.assertEqual(report.parse_time("2027-01-01"), SINCE)
        self.assertEqual(report.parse_time(str(int(SINCE))), SINCE)
        self.assertEqual(
            report.parse_time("2027-01-01T08:00:00+08:00"), SINCE)
        with self.assertRaises(ValueError):
            report.parse_time("yesterday-ish")


if __name__ == "__main__":
    unittest.main()
