import json
import os
import shutil
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
HOOK = ROOT / "bin" / "studio-usage-hook"
COLLECT = ROOT / "bin" / "studio-usage-collect"


class UsageTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="herdr-studio-test-"))
        self.env = {
            **os.environ,
            "HERDR_STUDIO_USAGE_DIR": str(self.tmp / "state"),
            "HERDR_STUDIO_ISOLATION_CONFIG": str(self.tmp / "missing-isolation.json"),
            "HERDR_TERMINAL": "t1",
        }

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_claude_and_agy_hooks_collect_with_no_isolation(self):
        now = int(time.time())
        claude_payload = {
            "session_id": "c-sess-1",
            "model": {"id": "claude-sonnet-4-6", "display_name": "Sonnet 4.6"},
            "workspace": {"current_dir": "/tmp/demo-repo"},
            "context_window": {
                "context_window_size": 200000,
                "used_percentage": 34.0,
                "current_usage": {
                    "input_tokens": 2000,
                    "cache_creation_input_tokens": 4000,
                    "cache_read_input_tokens": 62000,
                },
            },
            "prompt_cache": {"expires_at": now + 220},
            "rate_limits": {
                "five_hour": {"used_percentage": 85.0, "resets_at": now + 3600},
                "seven_day": {"used_percentage": 20.0, "resets_at": now + 3 * 86400},
            },
        }
        r1 = subprocess.run([str(HOOK), "claude"], input=json.dumps(claude_payload), text=True, capture_output=True, env=self.env, check=True)
        self.assertIn("Sonnet 4.6", r1.stdout)
        self.assertIn("34%", r1.stdout)
        self.assertNotIn("5h", r1.stdout)

        agy_env = {**self.env, "HERDR_TERMINAL": "t2"}
        agy_payload = {
            "conversation_id": "a-conv-1",
            "model": {"display_name": "Gemini 3 Pro"},
            "workspace": {"current_dir": "/tmp/demo-repo2"},
            "context_window": {
                "total_input_tokens": 420000,
                "context_window_size": 1000000,
                "current_usage": {"input_tokens": 4000, "cache_creation_input_tokens": 0, "cache_read_input_tokens": 416000},
            },
            "quota": {
                "gemini-5h": {"remaining_fraction": 0.85, "reset_time": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now + 7200))},
                "gemini-weekly": {"remaining_fraction": 0.50, "reset_time": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now + 400000))},
                "3p-5h": {"remaining_fraction": 1.0, "reset_time": ""},
                "3p-weekly": {"remaining_fraction": 0.90, "reset_time": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now + 500000))},
            },
            "plan_tier": "Pro",
            "email": "user@example.com",
        }
        r2 = subprocess.run([str(HOOK), "agy"], input=json.dumps(agy_payload), text=True, capture_output=True, env=agy_env, check=True)
        self.assertIn("Gemini 3 Pro", r2.stdout)
        self.assertIn("42%", r2.stdout)
        self.assertNotIn("3P", r2.stdout)

        panes = json.dumps([
            {"paneId": "t1", "agent": "claude", "label": "repo-1", "cwd": "/tmp/demo-repo"},
            {"paneId": "t2", "agent": "agy", "label": "repo-2", "cwd": "/tmp/demo-repo2"},
        ])
        r3 = subprocess.run([str(COLLECT), "--panes", panes], text=True, capture_output=True, env=self.env, check=True)
        report = json.loads(r3.stdout)
        self.assertEqual(report["version"], 1)
        by_id = {p["id"]: p for p in report["providers"]}
        self.assertIsNone(by_id["claude"]["isolation"])
        self.assertIsNone(by_id["agy"]["isolation"])
        agy_win = {w["key"]: w for w in by_id["agy"]["windows"]}
        self.assertEqual(agy_win["gemini-5h"]["windowMinutes"], 300)
        self.assertEqual(agy_win["gemini-5h"]["groupLabel"], "Gemini")
        self.assertEqual(agy_win["3p-weekly"]["groupLabel"], "Claude/GPT")
        self.assertEqual(len(report["sessions"]), 2)
        self.assertEqual(report["summary"]["minLeftPct"], 15.0)
        self.assertTrue(any(a["threshold"] == 20 for a in report["summary"]["alerts"]))

    def test_optional_isolation_config(self):
        mock_ctl = self.tmp / "mock-proxy-ctl"
        mock_ctl.write_text(
            '#!/usr/bin/env python3\nimport json\nprint(json.dumps({"available": True, "groups": [{"name": "Anthropic", "now": "Berlin-01", "items": [{"name": "Berlin-01", "delay": 42}]}]}))\n',
            encoding="utf-8",
        )
        mock_ctl.chmod(0o755)
        iso_cfg = self.tmp / "isolation.json"
        iso_cfg.write_text(json.dumps({
            "statusCommand": [str(mock_ctl)],
            "providers": {
                "claude": {"profile": "EU", "tz": "Europe/Berlin", "group": "Anthropic"},
            },
        }), encoding="utf-8")

        env = {**self.env, "HERDR_STUDIO_ISOLATION_CONFIG": str(iso_cfg)}
        r = subprocess.run([str(COLLECT), "--panes", "[]"], text=True, capture_output=True, env=env, check=True)
        report = json.loads(r.stdout)
        by_id = {p["id"]: p for p in report["providers"]}
        self.assertEqual(by_id["claude"]["isolation"], {
            "profile": "EU",
            "tz": "Europe/Berlin",
            "up": True,
            "node": "Berlin-01",
            "delay": 42,
        })
        self.assertIsNone(by_id["agy"]["isolation"])


if __name__ == "__main__":
    unittest.main()
