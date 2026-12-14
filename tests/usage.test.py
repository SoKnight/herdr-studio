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
            "HERDR_STUDIO_GROK_AUTH_PATH": str(self.tmp / "missing-grok-auth.json"),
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
        by_pane = {s["paneId"]: s for s in report["sessions"]}
        self.assertEqual(by_pane["t1"]["cwd"], "/tmp/demo-repo")
        self.assertEqual(by_pane["t2"]["cwd"], "/tmp/demo-repo2")
        self.assertEqual(report["summary"]["minLeftPct"], 15.0)
        self.assertTrue(any(a["threshold"] == 20 for a in report["summary"]["alerts"]))

    def test_exact_terminal_match_does_not_regress_to_stale_other_project_session(self):
        sdir = self.tmp / "state" / "claude" / "sessions"
        sdir.mkdir(parents=True, exist_ok=True)
        now_ms = int(time.time() * 1000)
        # Older session on same terminal in a previous project (3 days ago, non-zero tokens)
        (sdir / "old-infra.json").write_text(json.dumps({
            "provider": "claude",
            "session_id": "old-infra",
            "cwd": "/tmp/infrastructure",
            "model": "Opus",
            "context_tokens": 90000,
            "window_tokens": 1000000,
            "context_pct": 9.0,
            "updated_at_ms": now_ms - 3 * 86400 * 1000,
            "herdr_terminal": "t3t",
        }), encoding="utf-8")
        # Current session on same terminal in new project (just resumed/cleared, 0 tokens)
        (sdir / "new-gate.json").write_text(json.dumps({
            "provider": "claude",
            "session_id": "new-gate",
            "cwd": "/tmp/universe-gate",
            "model": "Opus",
            "context_tokens": 0,
            "window_tokens": 1000000,
            "context_pct": 0.0,
            "updated_at_ms": now_ms,
            "herdr_terminal": "t3t",
        }), encoding="utf-8")

        panes = json.dumps([
            {"paneId": "workstation/t3t", "agent": "claude", "label": "gate", "cwd": "/tmp/infrastructure"},
        ])
        r = subprocess.run([str(COLLECT), "--panes", panes], text=True, capture_output=True, env=self.env, check=True)
        sessions = json.loads(r.stdout)["sessions"]
        self.assertEqual(len(sessions), 1)
        self.assertEqual(sessions[0]["cwd"], "/tmp/universe-gate")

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

    def test_grok_hook_collect_throttle_and_hints(self):
        now = int(time.time())
        grok_env = {**self.env, "HC_TERMINAL_ID": "t30"}
        grok_env.pop("HERDR_TERMINAL", None)
        grok_payload = {
            "session_id": "g-sess-1",
            "model": {"id": "grok-4.5", "display_name": "Grok 4.5"},
            "workspace": {"current_dir": "/tmp/demo-grok"},
            "context_window": {
                "context_window_size": 256000,
                "context_tokens": 64000,
                "used_percentage": 25,
                "session_usage": {
                    "input_tokens": 2000,
                    "cache_creation_input_tokens": 3000,
                    "cache_read_input_tokens": 45000,
                },
            },
            "cost": {"total_cost_usd": 0.12},
        }
        r_hook = subprocess.run([str(HOOK), "grok"], input=json.dumps(grok_payload), text=True, capture_output=True, env=grok_env, check=True)
        self.assertIn("Grok 4.5", r_hook.stdout)
        self.assertIn("25%", r_hook.stdout)

        # Without auth.json -> helpful grok login hint
        r_noauth = subprocess.run([str(COLLECT), "--panes", "[]"], text=True, capture_output=True, env=self.env, check=True)
        grok_noauth = {p["id"]: p for p in json.loads(r_noauth.stdout)["providers"]}["grok"]
        self.assertEqual(grok_noauth["status"], "no-data")
        self.assertIn("grok login", grok_noauth["hint"])
        self.assertTrue(grok_noauth["iconTint"])

        # Mock grok usage --json + counter file to verify 60s throttle & --force-grok
        counter_file = self.tmp / "grok-poll-count.txt"
        mock_grok = self.tmp / "mock-grok-usage"
        mock_grok.write_text(
            f"""#!/usr/bin/env python3
import json, time
from pathlib import Path
cpath = Path({str(counter_file)!r})
n = int(cpath.read_text()) + 1 if cpath.exists() else 1
cpath.write_text(str(n))
now_ms = int(time.time() * 1000)
print(json.dumps({{
    "planName": "SuperGrok",
    "planUsage": {{"period": "weekly", "usedPercent": 40.0 + n, "resetsAtMs": now_ms + 3600_000}},
    "payAsYouGo": {{"mode": "limited", "usedCents": 250, "limitCents": 1000}},
}}))
""",
            encoding="utf-8",
        )
        mock_grok.chmod(0o755)

        mock_ctl = self.tmp / "mock-proxy-ctl"
        mock_ctl.write_text(
            '#!/usr/bin/env python3\nimport json\nprint(json.dumps({"available": True, "groups": [{"name": "xAI • Grok", "now": "FI-01", "items": [{"name": "FI-01", "delay": 31}]}]}))\n',
            encoding="utf-8",
        )
        mock_ctl.chmod(0o755)
        iso_cfg = self.tmp / "isolation.json"
        iso_cfg.write_text(json.dumps({
            "statusCommand": [str(mock_ctl)],
            "providers": {"grok": {"profile": "FI", "tz": "Europe/Helsinki", "group": "xAI • Grok"}},
        }), encoding="utf-8")

        env_live = {
            **self.env,
            "HERDR_STUDIO_GROK_USAGE_CMD": str(mock_grok),
            "HERDR_STUDIO_ISOLATION_CONFIG": str(iso_cfg),
        }
        panes = json.dumps([
            {"paneId": "t30", "agent": "grok-build", "label": "Grok Tab", "cwd": "/tmp/demo-grok"},
        ])
        r1 = subprocess.run([str(COLLECT), "--panes", panes], text=True, capture_output=True, env=env_live, check=True)
        rep1 = json.loads(r1.stdout)
        grok_p1 = {p["id"]: p for p in rep1["providers"]}["grok"]
        self.assertEqual(grok_p1["status"], "ok")
        self.assertEqual(grok_p1["plan"], "SuperGrok")
        self.assertEqual(grok_p1["isolation"]["node"], "FI-01")
        win_map = {w["key"]: w for w in grok_p1["windows"]}
        self.assertAlmostEqual(win_map["weekly"]["usedPct"], 41.0)
        self.assertAlmostEqual(win_map["payg"]["usedPct"], 25.0)
        self.assertEqual(len(rep1["sessions"]), 1)
        self.assertEqual(rep1["sessions"][0]["agent"], "grok")
        self.assertEqual(rep1["sessions"][0]["contextTokens"], 64000)
        self.assertAlmostEqual(rep1["sessions"][0]["cacheHitPct"], 90.0)

        # Second call within 60s uses cached limits without re-running mock_grok
        r2 = subprocess.run([str(COLLECT), "--panes", "[]"], text=True, capture_output=True, env=env_live, check=True)
        grok_p2 = {p["id"]: p for p in json.loads(r2.stdout)["providers"]}["grok"]
        self.assertEqual(int(counter_file.read_text()), 1)
        self.assertAlmostEqual(grok_p2["windows"][0]["usedPct"], 41.0)

        # --force-grok bypasses 60s cache TTL
        r3 = subprocess.run([str(COLLECT), "--force-grok", "--panes", "[]"], text=True, capture_output=True, env=env_live, check=True)
        grok_p3 = {p["id"]: p for p in json.loads(r3.stdout)["providers"]}["grok"]
        self.assertEqual(int(counter_file.read_text()), 2)
        self.assertAlmostEqual(grok_p3["windows"][0]["usedPct"], 42.0)

        # Team-managed response renders informative note
        team_dir = self.tmp / "team-state"
        mock_team = self.tmp / "mock-grok-team"
        mock_team.write_text('#!/usr/bin/env python3\nimport json\nprint(json.dumps({"kind": "managedByTeam"}))\n', encoding="utf-8")
        mock_team.chmod(0o755)
        env_team = {**self.env, "HERDR_STUDIO_USAGE_DIR": str(team_dir), "HERDR_STUDIO_GROK_USAGE_CMD": str(mock_team)}
        r4 = subprocess.run([str(COLLECT), "--force-grok", "--panes", "[]"], text=True, capture_output=True, env=env_team, check=True)
        grok_p4 = {p["id"]: p for p in json.loads(r4.stdout)["providers"]}["grok"]
        self.assertEqual(grok_p4["status"], "no-data")
        self.assertEqual(grok_p4["hint"], "Usage limits are managed by your team.")

    def test_claude_plan_resolution_from_oauth_and_credentials(self):
        fake_home = self.tmp / "home1"
        fake_home.mkdir(parents=True, exist_ok=True)
        (fake_home / ".claude.json").write_text(json.dumps({
            "oauthAccount": {
                "emailAddress": "dev@example.com",
                "billingType": "stripe_subscription",
                "organizationType": "claude_max",
                "organizationRateLimitTier": "default_claude_max_5x",
            }
        }), encoding="utf-8")
        env1 = {**self.env, "HOME": str(fake_home)}
        r1 = subprocess.run([str(COLLECT), "--panes", "[]"], text=True, capture_output=True, env=env1, check=True)
        claude1 = {p["id"]: p for p in json.loads(r1.stdout)["providers"]}["claude"]
        self.assertEqual(claude1["identity"], "dev@example.com")
        self.assertEqual(claude1["plan"], "Max 5x")

        fake_home2 = self.tmp / "home2"
        (fake_home2 / ".claude").mkdir(parents=True, exist_ok=True)
        (fake_home2 / ".claude.json").write_text(json.dumps({
            "oauthAccount": {"emailAddress": "pro@example.com"}
        }), encoding="utf-8")
        (fake_home2 / ".claude" / ".credentials.json").write_text(json.dumps({
            "claudeAiOauth": {"subscriptionType": "pro"}
        }), encoding="utf-8")
        env2 = {**self.env, "HOME": str(fake_home2)}
        r2 = subprocess.run([str(COLLECT), "--panes", "[]"], text=True, capture_output=True, env=env2, check=True)
        claude2 = {p["id"]: p for p in json.loads(r2.stdout)["providers"]}["claude"]
        self.assertEqual(claude2["plan"], "Pro")


if __name__ == "__main__":
    unittest.main()
