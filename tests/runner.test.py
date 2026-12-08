#!/usr/bin/env python3
"""Unit tests for studio-runner config discovery, JDK matching, and Gradle argv building."""

from __future__ import annotations

import importlib.machinery
import importlib.util
import os
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RUNNER_PATH = ROOT / "bin" / "studio-runner"

loader = importlib.machinery.SourceFileLoader("studio_runner_mod", str(RUNNER_PATH))
spec = importlib.util.spec_from_loader("studio_runner_mod", loader)
runner = importlib.util.module_from_spec(spec)
loader.exec_module(runner)


class StudioRunnerTests(unittest.TestCase):
    def test_discover_idea_and_toml_configs(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            (repo / ".run").mkdir()
            (repo / "modules" / "app").mkdir(parents=True)
            (repo / "modules" / "app" / "build.gradle.kts").write_text("// app\n", encoding="utf-8")
            (repo / "gradlew").write_text("#!/bin/sh\n", encoding="utf-8")
            (repo / "pnpm-lock.yaml").write_text("lockfileVersion: '9.0'\n", encoding="utf-8")
            (repo / "dev.env").write_text("# comment\nDB_PASS=\"s3cr3t\"\nexport APP_PORT=8080\n", encoding="utf-8")

            # IDEA Gradle config
            (repo / ".run" / "Run App.run.xml").write_text(
                """<component name="ProjectRunConfigurationManager">
  <configuration default="false" name="Run App" type="GradleRunConfiguration" factoryName="Gradle">
    <ExternalSystemSettings>
      <option name="env"><map><entry key="CHANNEL" value="dev" /></map></option>
      <option name="externalProjectPath" value="$PROJECT_DIR$" />
      <option name="scriptParameters" value="-x test" />
      <option name="taskNames"><list><option value="build" /><option value="run" /></list></option>
      <option name="vmOptions" value="-Xmx512m" />
    </ExternalSystemSettings>
  </configuration>
</component>
""",
                encoding="utf-8",
            )

            # IDEA Ktor config
            (repo / ".run" / "Ktor App.run.xml").write_text(
                """<component name="ProjectRunConfigurationManager">
  <configuration default="false" name="Ktor App" type="KtorApplicationConfigurationType" factoryName="Ktor">
    <option name="envFilePaths"><option value="$PROJECT_DIR$/dev.env" /></option>
    <option name="MAIN_CLASS_NAME" value="com.example.AppKt" />
    <module name="repo.modules.app.main" />
    <option name="VM_PARAMETERS" value="--enable-native-access=ALL-UNNAMED" />
    <option name="PROGRAM_PARAMETERS" value="--port 9090" />
  </configuration>
</component>
""",
                encoding="utf-8",
            )

            # IDEA npm config
            (repo / ".run" / "Web Dev.run.xml").write_text(
                """<component name="ProjectRunConfigurationManager">
  <configuration default="false" name="Web Dev" type="js.build_tools.npm">
    <package-json value="$PROJECT_DIR$/package.json" />
    <command value="run" />
    <scripts><script value="dev" /></scripts>
  </configuration>
</component>
""",
                encoding="utf-8",
            )

            # Native studio-run.toml
            (repo / "studio-run.toml").write_text(
                """[defaults]
jdk = "21"
env_files = ["dev.env"]

[[run]]
name = "Quick Check"
kind = "shell"
command = "echo ok"
args = ["--fast"]
""",
                encoding="utf-8",
            )

            configs = runner.discover_configs(repo)
            by_name = {c["name"]: c for c in configs}

            self.assertEqual(set(by_name), {"Run App", "Ktor App", "Web Dev", "Quick Check"})
            self.assertEqual(by_name["Run App"]["kind"], "gradle")
            self.assertEqual(by_name["Run App"]["tasks"], ["build", "run"])
            self.assertEqual(by_name["Run App"]["args"], ["-x", "test"])
            self.assertEqual(by_name["Run App"]["env"]["CHANNEL"], "dev")

            self.assertEqual(by_name["Ktor App"]["kind"], "jvm")
            self.assertEqual(by_name["Ktor App"]["mainClass"], "com.example.AppKt")
            self.assertEqual(runner.resolve_gradle_project_path(repo, by_name["Ktor App"]["module"]), ":modules:app")
            eff_env = runner.build_effective_env(by_name["Ktor App"], repo, None)
            self.assertEqual(eff_env["DB_PASS"], "s3cr3t")
            self.assertEqual(eff_env["APP_PORT"], "8080")

            self.assertEqual(by_name["Web Dev"]["packageManager"], "pnpm")
            self.assertEqual(by_name["Web Dev"]["args"], ["run", "dev"])

            self.assertEqual(by_name["Quick Check"]["format"], "toml")
            self.assertEqual(by_name["Quick Check"]["jdk"], "21")

    def test_jdk_resolution_and_profile_init_script(self) -> None:
        jdks = [
            {"id": "25.0.5.1+2-zulu", "label": "25.0.5.1+2-zulu", "path": "/opt/jdk25", "hasJcmd": True, "hasJfr": True, "isDefault": True},
            {"id": "21.0.13.0-fx+3.1-zulu", "label": "21.0.13.0-fx+3.1-zulu", "path": "/opt/jdk21fx", "hasJcmd": True, "hasJfr": True, "isDefault": False},
            {"id": "21.0.13.1+2-zulu", "label": "21.0.13.1+2-zulu", "path": "/opt/jdk21", "hasJcmd": True, "hasJfr": True, "isDefault": False},
        ]
        self.assertEqual(runner.resolve_jdk("21-fx", jdks)["path"], "/opt/jdk21fx")
        self.assertEqual(runner.resolve_jdk("21", jdks)["path"], "/opt/jdk21")
        self.assertEqual(runner.resolve_jdk("current", jdks)["path"], "/opt/jdk25")

        with tempfile.TemporaryDirectory() as tmp:
            old_env = os.environ.get("HERDR_STUDIO_STATE_DIR")
            os.environ["HERDR_STUDIO_STATE_DIR"] = tmp
            try:
                jfr_out = Path(tmp) / "profiles" / "prof-1" / "recording.jfr"
                init_p = runner.write_gradle_profile_init_script("run123", jfr_out)
                txt = init_p.read_text(encoding="utf-8")
                self.assertIn("tasks.withType(JavaExec)", txt)
                self.assertIn("-XX:StartFlightRecording=", txt)
                self.assertIn(str(jfr_out), txt)
            finally:
                if old_env is None:
                    os.environ.pop("HERDR_STUDIO_STATE_DIR", None)
                else:
                    os.environ["HERDR_STUDIO_STATE_DIR"] = old_env

    def test_crlf_gradlew_fallback_to_wrapper_jar(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            gw = repo / "gradlew"
            gw.write_bytes(b"#!/bin/sh\r\necho crlf\r\n")
            gw.chmod(0o755)
            jar = repo / "gradle" / "wrapper" / "gradle-wrapper.jar"
            jar.parent.mkdir(parents=True)
            jar.write_bytes(b"PK")

            cmd = runner.resolve_gradle_command(repo, repo, java_bin="/opt/jdk21/bin/java")
            self.assertEqual(cmd[0], "/opt/jdk21/bin/java")
            self.assertIn("--enable-native-access=ALL-UNNAMED", cmd)
            self.assertIn(str(jar), cmd)
            self.assertEqual(cmd[-1], "org.gradle.wrapper.GradleWrapperMain")

            for legacy_bin in ("/opt/jdk11/bin/java", "/opt/8.0.514.0+1-zulu/bin/java"):
                legacy_cmd = runner.resolve_gradle_command(repo, repo, java_bin=legacy_bin)
                self.assertEqual(legacy_cmd[0], legacy_bin)
                self.assertNotIn("--enable-native-access=ALL-UNNAMED", legacy_cmd)
                self.assertEqual(legacy_cmd[-1], "org.gradle.wrapper.GradleWrapperMain")

            gw_lf = repo / "sub" / "gradlew"
            gw_lf.parent.mkdir()
            gw_lf.write_bytes(b"#!/bin/sh\necho lf\n")
            gw_lf.chmod(0o755)
            self.assertEqual(runner.resolve_gradle_command(gw_lf.parent, repo), [str(gw_lf)])

    def test_gradle_opts_native_access_gating(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            cfg = {"name": "Gradle Task", "kind": "gradle"}
            old_gradle_opts = os.environ.get("GRADLE_OPTS")
            try:
                os.environ["GRADLE_OPTS"] = "-Dorg.gradle.daemon=false"
                for jdk_id, jdk_path in (
                    ("25.0.5.1+2-zulu", "/opt/jdk25"),
                    ("21.0.13.1+2-zulu", "/opt/jdk21"),
                    ("17.0.21.1+2-zulu", "/opt/jdk17"),
                ):
                    eff = runner.build_effective_env(
                        cfg,
                        repo,
                        {"id": jdk_id, "path": jdk_path},
                        local_machine=False,
                    )
                    self.assertIn("-Dorg.gradle.daemon=false", eff["GRADLE_OPTS"])
                    self.assertIn("--enable-native-access=ALL-UNNAMED", eff["GRADLE_OPTS"])

                os.environ["GRADLE_OPTS"] = "--enable-native-access=ALL-UNNAMED -Xmx128m"
                for jdk_id, jdk_path in (
                    ("11.0.33.1+1-zulu", "/opt/jdk11"),
                    ("8.0.514.0+1-zulu", "/opt/jdk8"),
                ):
                    eff = runner.build_effective_env(
                        cfg,
                        repo,
                        {"id": jdk_id, "path": jdk_path},
                        local_machine=False,
                    )
                    self.assertNotIn("--enable-native-access=ALL-UNNAMED", eff["GRADLE_OPTS"])
                    self.assertIn("-Xmx128m", eff["GRADLE_OPTS"])
            finally:
                if old_gradle_opts is None:
                    os.environ.pop("GRADLE_OPTS", None)
                else:
                    os.environ["GRADLE_OPTS"] = old_gradle_opts


if __name__ == "__main__":
    unittest.main()
