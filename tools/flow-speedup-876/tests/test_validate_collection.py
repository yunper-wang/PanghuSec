import csv, os, sys, tempfile, unittest
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from validate_collection import validate, CONTRACT_COLUMNS

def row(**kw):
    r = {c: "" for c in CONTRACT_COLUMNS}
    r.update(contract_version="1.2", repo="yunper-wang/PanghuSec", run_id="1", job_id="9",
             decision_auto_advance="false", decision_tier="A",
             source_url="https://github.com/yunper-wang/PanghuSec/actions/runs/1",
             created_at_utc="2026-12-26T00:00:00Z", run_started_at_utc="2026-12-26T00:01:00Z",
             completed_at_utc="2026-12-26T00:07:14Z", queue_s="60", wall_s="374")
    r.update(kw); return r

def check(rows):
    with tempfile.NamedTemporaryFile("w", suffix=".csv", delete=False, newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=CONTRACT_COLUMNS); w.writeheader(); w.writerows(rows)
        path = fh.name
    try: return validate(path)
    finally: os.unlink(path)

class Contract(unittest.TestCase):
    def test_empty_and_good_row_ok(self):
        self.assertEqual(check([]), [])
        self.assertEqual(check([row(full_failed_n="0", missed_n="0", divergence_n="0",
            leak_status="unmeasured_no_full_failure", compare_valid="true", compare_pass="true")]), [])
    def test_leak_zero_faked_rejected(self):
        errs = check([row(full_failed_n="0", missed_n="0", leak_rate="0",
                          leak_status="measured")])
        self.assertTrue(any("leak_rate" in e for e in errs))
    def test_auto_advance_true_rejected(self):
        self.assertTrue(check([row(decision_auto_advance="true")]))
    def test_divergence_pass_rejected_and_dup_key(self):
        self.assertTrue(check([row(full_failed_n="2", missed_n="0", divergence_n="1",
            leak_rate="0", leak_status="measured", compare_valid="true", compare_pass="true")]))
        self.assertTrue(any("duplicate" in e for e in check([row(), row()])))
    def test_wall_inconsistent_rejected(self):
        self.assertTrue(check([row(wall_s="10")]))
if __name__ == "__main__": unittest.main()
