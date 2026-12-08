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
        base_env = dict(os.environ)
        base_env.pop("HC_TERMINAL_ID", None)
        self.env = {
            **base_env,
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

    def test_same_cwd_panes_isolated_by_hc_terminal_id_and_fallback(self):
        shared_cwd = "/tmp/shared-repo"

        # Case A: HC_TERMINAL_ID separates two live agy sessions in the exact same cwd
        env_t10 = {**self.env, "HC_TERMINAL_ID": "t10"}
        env_t10.pop("HERDR_TERMINAL", None)
        payload_a = {
            "conversation_id": "conv-a",
            "model": {"display_name": "Model A"},
            "workspace": {"current_dir": shared_cwd},
            "context_window": {
                "total_input_tokens": 120000,
                "context_window_size": 1000000,
                "current_usage": {"input_tokens": 5000, "cache_creation_input_tokens": 0, "cache_read_input_tokens": 95000},
            },
        }
        subprocess.run([str(HOOK), "agy"], input=json.dumps(payload_a), text=True, capture_output=True, env=env_t10, check=True)

        env_t11 = {**self.env, "HC_TERMINAL_ID": "t11"}
        env_t11.pop("HERDR_TERMINAL", None)
        payload_b = {
            "conversation_id": "conv-b",
            "model": {"display_name": "Model B"},
            "workspace": {"current_dir": shared_cwd},
            "context_window": {
                "total_input_tokens": 30000,
                "context_window_size": 1000000,
                "current_usage": {"input_tokens": 6000, "cache_creation_input_tokens": 0, "cache_read_input_tokens": 24000},
            },
        }
        subprocess.run([str(HOOK), "agy"], input=json.dumps(payload_b), text=True, capture_output=True, env=env_t11, check=True)

        panes_ab = json.dumps([
            {"paneId": "t10", "agent": "agy", "label": "Tab 1", "cwd": shared_cwd},
            {"paneId": "t11", "agent": "agy", "label": "Tab 2", "cwd": shared_cwd},
        ])
        res_ab = subprocess.run([str(COLLECT), "--panes", panes_ab], text=True, capture_output=True, env=self.env, check=True)
        by_pane_ab = {s["paneId"]: s for s in json.loads(res_ab.stdout)["sessions"]}
        self.assertEqual(by_pane_ab["t10"]["contextTokens"], 120000)
        self.assertEqual(by_pane_ab["t11"]["contextTokens"], 30000)

        # Case B: Legacy unbound sessions in same cwd never duplicate and ignore newer 0-token stubs
        legacy_cwd = "/tmp/legacy-repo"
        sdir = self.tmp / "state" / "agy" / "sessions"
        sdir.mkdir(parents=True, exist_ok=True)
        now_ms = int(time.time() * 1000)
        (sdir / "anon-99999.json").write_text(json.dumps({
            "provider": "agy", "session_id": "anon-99999", "cwd": legacy_cwd, "model": "M",
            "context_tokens": 0, "window_tokens": 1000000, "context_pct": 0.0,
            "turn_cache_hit_pct": None, "updated_at_ms": now_ms, "herdr_terminal": "",
        }), encoding="utf-8")
        (sdir / "legacy-1.json").write_text(json.dumps({
            "provider": "agy", "session_id": "legacy-1", "cwd": legacy_cwd, "model": "M",
            "context_tokens": 90000, "window_tokens": 1000000, "context_pct": 9.0,
            "turn_cache_hit_pct": 91.0, "updated_at_ms": now_ms - 1000, "herdr_terminal": "",
        }), encoding="utf-8")
        (sdir / "legacy-2.json").write_text(json.dumps({
            "provider": "agy", "session_id": "legacy-2", "cwd": legacy_cwd, "model": "M",
            "context_tokens": 45000, "window_tokens": 1000000, "context_pct": 4.5,
            "turn_cache_hit_pct": 82.0, "updated_at_ms": now_ms - 2000, "herdr_terminal": "",
        }), encoding="utf-8")

        panes_legacy = json.dumps([
            {"paneId": "t20", "agent": "agy", "label": "Legacy 1", "cwd": legacy_cwd},
            {"paneId": "t21", "agent": "agy", "label": "Legacy 2", "cwd": legacy_cwd},
        ])
        res_leg = subprocess.run([str(COLLECT), "--panes", panes_legacy], text=True, capture_output=True, env=self.env, check=True)
        by_pane_leg = {s["paneId"]: s for s in json.loads(res_leg.stdout)["sessions"]}
        self.assertEqual(by_pane_leg["t20"]["contextTokens"], 90000)
        self.assertEqual(by_pane_leg["t21"]["contextTokens"], 45000)


if __name__ == "__main__":
    unittest.main()
