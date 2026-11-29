"""Isolated tests for pure B05 host-counter and process-snapshot validation."""

import unittest

from b05_source_validation import calculate_host_cpu_percent, validate_process_samples, validate_process_snapshot


class ProcessSnapshotValidationTests(unittest.TestCase):
    def test_accepts_complete_snapshot_containing_root(self):
        entries = [{"pid": 10, "name": "electron.exe"}, {"pid": 11, "name": "child.exe"}]
        self.assertEqual(validate_process_snapshot(entries, True, 10), [10, 11])

    def test_rejects_partial_nonempty_snapshot(self):
        entries = [{"pid": 10, "name": "electron.exe"}]
        with self.assertRaisesRegex(ValueError, "incomplete"):
            validate_process_snapshot(entries, False, 10)

    def test_rejects_missing_root_pid(self):
        entries = [{"pid": 11, "name": "child.exe"}]
        with self.assertRaisesRegex(ValueError, "absent"):
            validate_process_snapshot(entries, True, 10)


class ProcessSampleCompletenessTests(unittest.TestCase):
    def sample(self, pid):
        return {"Id": pid, "WorkingSet64": 10, "PrivateMemorySize64": 8,
                "TotalProcessorTime": {"TotalSeconds": 1.0}}

    def test_accepts_exact_required_pid_set(self):
        self.assertEqual(validate_process_samples([10, 11], [self.sample(11), self.sample(10)]),
                         [self.sample(10), self.sample(11)])

    def test_partial_pid_sampling_fails_closed(self):
        with self.assertRaisesRegex(ValueError, "Missing required process samples"):
            validate_process_samples([10, 11], [self.sample(10)])

    def test_missing_tracked_pid_fails_closed(self):
        with self.assertRaisesRegex(ValueError, "Missing required process samples.*11"):
            validate_process_samples([10, 11], [self.sample(10)])

    def test_invalid_resource_sample_fails_closed(self):
        row = self.sample(10)
        row["WorkingSet64"] = -1
        with self.assertRaisesRegex(ValueError, "Invalid process sample"):
            validate_process_samples([10], [row])

    def test_rejects_duplicate_pids(self):
        entries = [{"pid": 10}, {"pid": 10}]
        with self.assertRaisesRegex(ValueError, "duplicate"):
            validate_process_snapshot(entries, True, 10)


class HostCpuDeltaTests(unittest.TestCase):
    def test_calculates_host_busy_percent_from_idle_kernel_user_deltas(self):
        self.assertEqual(calculate_host_cpu_percent((100, 200, 100), (120, 260, 140)), 80.0)

    def test_rejects_negative_component_delta(self):
        with self.assertRaisesRegex(ValueError, "Non-monotonic"):
            calculate_host_cpu_percent((100, 200, 100), (90, 260, 140))

    def test_rejects_zero_total_delta(self):
        with self.assertRaisesRegex(ValueError, "zero or negative"):
            calculate_host_cpu_percent((100, 200, 100), (100, 200, 100))

    def test_rejects_negative_busy_delta(self):
        with self.assertRaisesRegex(ValueError, "busy delta is negative"):
            calculate_host_cpu_percent((100, 100, 100), (130, 110, 110))


if __name__ == "__main__":
    unittest.main()
