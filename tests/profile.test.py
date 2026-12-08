#!/usr/bin/env python3
"""Unit tests for studio-profile aggregation, dumps, diffs, and studio-mcp protocol."""

from __future__ import annotations

import importlib.machinery
import importlib.util
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PROFILE_PATH = ROOT / "bin" / "studio-profile"
MCP_PATH = ROOT / "bin" / "studio-mcp"

loader = importlib.machinery.SourceFileLoader("studio_profile_mod", str(PROFILE_PATH))
spec = importlib.util.spec_from_loader("studio_profile_mod", loader)
profiler = importlib.util.module_from_spec(spec)
loader.exec_module(profiler)


class StudioProfileAndMcpTests(unittest.TestCase):
    def test_jfr_aggregation_and_flamegraph(self) -> None:
        sample_doc = {
            "recording": {
                "events": [
                    {
                        "type": "jdk.ExecutionSample",
                        "values": {
                            "stackTrace": {
                                "frames": [
                                    {"method": {"type": {"name": "com/example/Worker"}, "name": "parseLine"}, "lineNumber": 42},
                                    {"method": {"type": {"name": "com/example/Worker"}, "name": "runLoop"}, "lineNumber": 18},
                                    {"method": {"type": {"name": "com/example/Main"}, "name": "main"}, "lineNumber": 10},
                                ]
                            }
                        },
                    },
                    {
                        "type": "jdk.ExecutionSample",
                        "values": {
                            "stackTrace": {
                                "frames": [
                                    {"method": {"type": {"name": "com/example/Worker"}, "name": "parseLine"}, "lineNumber": 42},
                                    {"method": {"type": {"name": "com/example/Main"}, "name": "main"}, "lineNumber": 10},
                                ]
                            }
                        },
                    },
                    {
                        "type": "jdk.ObjectAllocationOutsideTLAB",
                        "values": {
                            "objectClass": {"name": "[B"},
                            "allocationSize": 2097152,
                            "stackTrace": {
                                "frames": [
                                    {"method": {"type": {"name": "com/example/Worker"}, "name": "allocBuffer"}, "lineNumber": 77}
                                ]
                            },
                        },
                    },
                    {
                        "type": "jdk.JavaMonitorEnter",
                        "values": {
                            "monitorClass": {"name": "java/lang/Object"},
                            "duration": "PT0.125S",
                            "stackTrace": {
                                "frames": [
                                    {"method": {"type": {"name": "com/example/Cache"}, "name": "put"}, "lineNumber": 99}
                                ]
                            },
                        },
                    },
                    {
                        "type": "jdk.GarbageCollection",
                        "values": {"duration": "24.5 ms"},
                    },
                ]
            }
        }

        summary, collapsed = profiler.aggregate_jfr_json(sample_doc)
        self.assertEqual(summary["cpu"]["totalSamples"], 2)
        self.assertEqual(summary["cpu"]["topSelf"][0]["method"], "com.example.Worker.parseLine")
        self.assertEqual(summary["cpu"]["topSelf"][0]["pct"], 100.0)
        self.assertEqual(summary["alloc"]["topClasses"][0]["className"], "byte[]")
        self.assertEqual(summary["alloc"]["topClasses"][0]["mb"], 2.0)
        self.assertEqual(summary["locks"]["topContended"][0]["waitMs"], 125.0)
        self.assertEqual(summary["gc"]["collections"], 1)

        html_out = profiler.build_flamegraph_html("Test Recording", collapsed)
        self.assertIn("Test Recording", html_out)
        self.assertIn("com.example.Worker.parseLine", html_out)
        self.assertIn("<svg", html_out)

    def test_thread_dump_heap_and_diff(self) -> None:
        td_raw = """2026-12-08 12:00:00
"worker-1" #21 daemon prio=5 os_prio=0 tid=0x01 runnable
   java.lang.Thread.State: RUNNABLE
        at com.example.Worker.spin(Worker.java:15)

"worker-2" #22 daemon prio=5 os_prio=0 tid=0x02 waiting on condition
   java.lang.Thread.State: BLOCKED (on object monitor)
        at com.example.Cache.get(Cache.java:30)

Found one Java-level deadlock:
=============================
"worker-2":
  waiting to lock monitor 0x01
"""
        td = profiler.parse_thread_dump(td_raw)
        self.assertEqual(td["total"], 2)
        self.assertEqual(td["deadlockCount"], 1)
        self.assertEqual(td["states"]["RUNNABLE"], 1)

        heap_raw = """ num     #instances         #bytes  class name (module)
-------------------------------------------------------
   1:        120000       24000000  [B (java.base@25)
   2:         15000        1200000  java.lang.String (java.base@25)
Total        135000       25200000
"""
        hp = profiler.parse_heap_histogram(heap_raw)
        self.assertEqual(hp["totalInstances"], 135000)
        self.assertEqual(hp["topClasses"][0]["className"], "byte[]")

        with tempfile.TemporaryDirectory() as tmp:
            old_env = os.environ.get("HERDR_STUDIO_STATE_DIR")
            os.environ["HERDR_STUDIO_STATE_DIR"] = tmp
            try:
                p1 = Path(tmp) / "profiles" / "snap-a"
                p2 = Path(tmp) / "profiles" / "snap-b"
                profiler.atomic_write_json(p1 / "meta.json", {"id": "snap-a", "kind": "jfr"})
                profiler.atomic_write_json(p1 / "summary.json", {"cpu": {"topSelf": [{"method": "a.Foo.bar", "pct": 12.0}]}})
                profiler.atomic_write_json(p2 / "meta.json", {"id": "snap-b", "kind": "jfr"})
                profiler.atomic_write_json(p2 / "summary.json", {"cpu": {"topSelf": [{"method": "a.Foo.bar", "pct": 37.5}]}})

                diff = profiler.diff_snapshots("snap-a", "snap-b")
                self.assertEqual(diff["cpuPctDeltas"][0]["key"], "a.Foo.bar")
                self.assertEqual(diff["cpuPctDeltas"][0]["delta"], 25.5)
            finally:
                if old_env is None:
                    os.environ.pop("HERDR_STUDIO_STATE_DIR", None)
                else:
                    os.environ["HERDR_STUDIO_STATE_DIR"] = old_env

    def test_mcp_stdio_roundtrip(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            (repo / "studio-run.toml").write_text('[[run]]\nname = "Hello"\nkind = "shell"\ncommand = "echo hi"\n', encoding="utf-8")
            reqs = "\n".join([
                json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2024-11-05"}}),
                json.dumps({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}),
                json.dumps({"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "run_list", "arguments": {"repo": str(repo)}}}),
            ]) + "\n"

            proc = subprocess.run([str(MCP_PATH)], input=reqs, text=True, capture_output=True, timeout=10.0)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            lines = [json.loads(line) for line in proc.stdout.strip().splitlines() if line.strip()]
            self.assertEqual(len(lines), 3)
            self.assertEqual(lines[0]["result"]["serverInfo"]["name"], "herdr-studio-mcp")
            tool_names = {t["name"] for t in lines[1]["result"]["tools"]}
            self.assertIn("run_list", tool_names)
            self.assertIn("profile_diff", tool_names)
            payload = json.loads(lines[2]["result"]["content"][0]["text"])
            self.assertEqual(payload["configs"][0]["name"], "Hello")


if __name__ == "__main__":
    unittest.main()
