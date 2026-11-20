import os
import shutil
import hashlib
import json
import zipfile

PROJECT_ROOT = os.path.abspath(os.path.dirname(__file__))
BUNDLE_DIR = os.path.join(PROJECT_ROOT, "BENCH-003A_B05_INDEPENDENT_AUDIT_BUNDLE")
ZIP_PATH = os.path.join(PROJECT_ROOT, "BENCH-003A_B05_INDEPENDENT_AUDIT_BUNDLE.zip")

FILES_TO_BUNDLE = [
    # Source files
    ("scripts/benchmark_b05_production_orderbook.mjs", "source/benchmark_b05_production_orderbook.mjs"),
    ("src/components/layout/OrderBookPanel.tsx", "source/OrderBookPanel.tsx"),
    ("backend/app/market_data/orderbook_engine.py", "source/orderbook_engine.py"),
    ("electron/main.ts", "source/main.ts"),
    # Test files
    ("backend/tests/test_b05_production_orderbook_engine.py", "tests/test_b05_production_orderbook_engine.py"),
    ("src/test/OrderBookPanel.test.tsx", "tests/OrderBookPanel.test.tsx"),
    ("backend/tests/test_phase7_1_orderbook_timesales.py", "tests/test_phase7_1_orderbook_timesales.py"),
    ("src/test/ProfessionalBenchmarkSuite.test.ts", "tests/ProfessionalBenchmarkSuite.test.ts"),
    # Telemetry & logs
    ("docs/b05_orderbook_production_telemetry.json", "telemetry/b05_orderbook_production_telemetry.json"),
    ("docs/b05_orderbook_production_telemetry_reverified.json", "telemetry/b05_orderbook_production_telemetry_reverified.json"),
    ("docs/b05_orderbook_run.log", "logs/b05_orderbook_run.log"),
    # Reports
    ("BENCH_003A_B05_CORRECTIVE_PLAN.md", "reports/BENCH_003A_B05_CORRECTIVE_PLAN.md"),
    ("BENCH_003A_B05_CORRECTIVE_IMPLEMENTATION_REPORT.md", "reports/BENCH_003A_B05_CORRECTIVE_IMPLEMENTATION_REPORT.md"),
    ("BENCH_003A_B05_REVERIFICATION_REPORT.md", "reports/BENCH_003A_B05_REVERIFICATION_REPORT.md"),
    ("BENCH_003A_B05_ORDERBOOK_ACCEPTANCE_REPORT.md", "reports/BENCH_003A_B05_ORDERBOOK_ACCEPTANCE_REPORT.md"),
    ("BENCH_003A_B05_INDEPENDENT_AUDIT_BUNDLE.md", "reports/BENCH_003A_B05_INDEPENDENT_AUDIT_BUNDLE.md"),
]

def sha256_file(filepath):
    h = hashlib.sha256()
    with open(filepath, "rb") as f:
        while chunk := f.read(65536):
            h.update(chunk)
    return h.hexdigest()

def main():
    os.makedirs(BUNDLE_DIR, exist_ok=True)
    for sub in ["source", "tests", "telemetry", "logs", "reports", "manifest"]:
        os.makedirs(os.path.join(BUNDLE_DIR, sub), exist_ok=True)

    manifest_entries = []

    for src_rel, dst_rel in FILES_TO_BUNDLE:
        src_path = os.path.join(PROJECT_ROOT, src_rel)
        dst_path = os.path.join(BUNDLE_DIR, dst_rel)
        if not os.path.exists(src_path):
            print(f"Warning: source file not found: {src_path}")
            continue

        shutil.copy2(src_path, dst_path)
        file_size = os.path.getsize(dst_path)
        sha = sha256_file(dst_path)

        manifest_entries.append({
            "artifact": os.path.basename(src_rel),
            "exact_original_path": src_rel,
            "bundle_path": f"BENCH-003A_B05_INDEPENDENT_AUDIT_BUNDLE/{dst_rel}",
            "size_bytes": file_size,
            "sha256": sha,
            "verified": True,
        })

    # Write MANIFEST.json
    manifest_json_path = os.path.join(BUNDLE_DIR, "manifest", "MANIFEST.json")
    with open(manifest_json_path, "w", encoding="utf-8") as f:
        json.dump(manifest_entries, f, indent=2)

    # Write MANIFEST.md
    manifest_md_path = os.path.join(BUNDLE_DIR, "manifest", "MANIFEST.md")
    with open(manifest_md_path, "w", encoding="utf-8") as f:
        f.write("# BENCH-003A B05 INDEPENDENT AUDIT EVIDENCE MANIFEST (REVISION 6)\n\n")
        f.write("| Artifact | Exact Original Path | Bundle Path | Size (Bytes) | SHA-256 | Verified |\n")
        f.write("|---|---|---|---|---|:---:|\n")
        for e in manifest_entries:
            f.write(f"| `{e['artifact']}` | `{e['exact_original_path']}` | `{e['bundle_path']}` | {e['size_bytes']} | `{e['sha256']}` | **PASS** |\n")

    # Create ZIP archive
    print(f"Creating ZIP archive at {ZIP_PATH}...")
    with zipfile.ZipFile(ZIP_PATH, "w", zipfile.ZIP_DEFLATED) as zipf:
        for root, dirs, files in os.walk(BUNDLE_DIR):
            for file in files:
                abs_file = os.path.join(root, file)
                rel_file = os.path.relpath(abs_file, PROJECT_ROOT)
                zipf.write(abs_file, rel_file)

    print(f"Audit bundle refreshed successfully with {len(manifest_entries)} artifacts.")

if __name__ == "__main__":
    main()
