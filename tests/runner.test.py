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

    def test_parse_live_gradle_8_workers_and_task_statuses(self) -> None:
        raw = "\n".join([
            "> Task :modules:core:checkKotlinGradlePluginConfigurationErrors SKIPPED",
            "> Task :modules:core:generateRes UP-TO-DATE",
            "> Task :modules:api:compileJava FROM-CACHE",
            "> Task :modules:cli:processResources NO-SOURCE",
            "> Task :modules:core:compileKotlin",
            "|.............| 0% INITIALIZING [263ms]",
            "<======-------> 54% EXECUTING [12s]",
            "> :modules:app:compileKotlin > Compiling with Kotlin compiler daemon",
            "> :modules:ui:compileJava",
            "> IDLE",
            "> IDLE",
            "> :modules:core:test > Executing test AppTest",
            "> IDLE",
            "> :modules:pack:jar",
            "> IDLE",
            "",
            "",
        ])
        parsed = runner.parse_run_output(raw)
        self.assertEqual(parsed["build"]["phase"], "EXECUTING")
        self.assertEqual(parsed["build"]["percent"], 54)
        self.assertEqual(parsed["build"]["elapsed"], "12s")
        self.assertIsNone(parsed["build"]["outcome"])

        workers = parsed["workers"]
        self.assertEqual(len(workers), 8)
        self.assertEqual(parsed["stats"]["activeWorkers"], 4)
        self.assertEqual(parsed["stats"]["idleWorkers"], 4)
        self.assertEqual(workers[0]["task"], ":modules:app:compileKotlin")
        self.assertEqual(workers[0]["detail"], "Compiling with Kotlin compiler daemon")
        self.assertEqual(workers[2]["state"], "idle")

        by_task = {t["path"]: t for t in parsed["tasks"]}
        self.assertEqual(by_task[":modules:core:checkKotlinGradlePluginConfigurationErrors"]["status"], "skipped")
        self.assertEqual(by_task[":modules:core:generateRes"]["status"], "up-to-date")
        self.assertEqual(by_task[":modules:api:compileJava"]["status"], "from-cache")
        self.assertEqual(by_task[":modules:cli:processResources"]["status"], "no-source")
        self.assertEqual(by_task[":modules:core:compileKotlin"]["status"], "executed")
        self.assertEqual(by_task[":modules:app:compileKotlin"]["status"], "running")
        self.assertEqual(by_task[":modules:core:compileKotlin"]["module"], ":modules:core")

    def test_parse_completed_gradle_build_summary(self) -> None:
        raw = "\n".join([
            "Reusing configuration cache.",
            "> Task :build",
            "> Task :modules:core:test UP-TO-DATE",
            "",
            "BUILD SUCCESSFUL in 14s",
            "42 actionable tasks: 12 executed, 20 from cache, 10 up-to-date",
        ])
        parsed = runner.parse_run_output(raw)
        self.assertEqual(parsed["build"]["outcome"], "success")
        self.assertEqual(parsed["build"]["duration"], "14s")
        self.assertEqual(parsed["build"]["configCache"], "reused")
        self.assertEqual(parsed["build"]["percent"], 100)
        self.assertEqual(len(parsed["workers"]), 0)
        self.assertIn("42 actionable tasks", parsed["build"]["actionableSummary"])

    def test_parse_plugin_kotlin_java_test_and_jvm_diagnostics(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            (repo / "build.gradle.kts").write_text("plugins {}\n", encoding="utf-8")
            foo_kt = repo / "src" / "main" / "kotlin" / "org" / "example" / "Foo.kt"
            foo_kt.parent.mkdir(parents=True)
            foo_kt.write_text("package org.example\nclass Foo\n", encoding="utf-8")
            app_kt = repo / "src" / "main" / "kotlin" / "com" / "example" / "App.kt"
            app_kt.parent.mkdir(parents=True)
            app_kt.write_text("package com.example\nfun main() {}\n", encoding="utf-8")
            test_kt = repo / "src" / "test" / "kotlin" / "org" / "example" / "AppTest.kt"
            test_kt.parent.mkdir(parents=True)
            test_kt.write_text("package org.example\nclass AppTest\n", encoding="utf-8")
            mod_info = repo / "module-info.java"
            mod_info.write_text("module demo {}\n", encoding="utf-8")

            raw = "\n".join([
                "> Task :modules:core:compileKotlin FAILED",
                f"w: file://{foo_kt}:10:5 Unused variable 'x'.",
                f"e: file://{foo_kt}:42:13 Unresolved reference 'bar'.",
                "> Task :modules:api:compileJava FAILED",
                f"{mod_info}:12: error: module not found: org.foo",
                "requires org.foo;",
                "> Task :modules:app:test FAILED",
                "org.example.AppTest > testLogin() FAILED",
                "    org.opentest4j.AssertionFailedError: expected 200",
                "        at org.example.AppTest.testLogin(AppTest.kt:58)",
                'Exception in thread "main" java.lang.IllegalStateException: Config missing',
                "\tat java.base/java.util.Objects.requireNonNull(Objects.java:233)",
                "\tat com.example.AppKt.main(App.kt:27)",
                "FAILURE: Build failed with an exception.",
                "* Where:",
                f"Build file '{repo / 'build.gradle.kts'}' line: 6",
                "* What went wrong:",
                "Plugin [id: 'org.example.plugin', version: '2.5', artifact: 'org.example:plugin:2.5'] was not found in any of the following sources:",
                "- Gradle Central Plugin Repository",
                "* Try:",
                "> Run with --stacktrace",
                "BUILD FAILED in 7s",
            ])

            parsed = runner.parse_run_output(raw, repo_dir=repo, cwd_dir=repo, kind="gradle")
            self.assertEqual(parsed["build"]["outcome"], "failed")
            issues = parsed["issues"]
            by_kind = {iss["kind"]: iss for iss in issues}

            self.assertEqual(by_kind["plugin"]["title"], "Plugin 'org.example.plugin:2.5' not found")
            self.assertIn("Artifact: org.example:plugin:2.5", by_kind["plugin"]["detail"])
            self.assertIn("Searched: Gradle Central", by_kind["plugin"]["detail"])
            self.assertNotIn("Included Builds", by_kind["plugin"]["detail"])
            self.assertNotIn("Gradle Core Plugins", by_kind["plugin"]["detail"])
            self.assertEqual(by_kind["plugin"]["ref"]["line"], 6)
            self.assertEqual(by_kind["plugin"]["ref"]["displayPath"], "build.gradle.kts")
            self.assertTrue(by_kind["plugin"]["ref"]["exists"])

            kt_err = next(iss for iss in issues if iss["kind"] == "kotlin" and iss["severity"] == "error")
            self.assertEqual(kt_err["ref"]["line"], 42)
            self.assertEqual(kt_err["ref"]["column"], 13)
            self.assertEqual(kt_err["task"], ":modules:core:compileKotlin")
            self.assertTrue(kt_err["ref"]["exists"])

            kt_warn = next(iss for iss in issues if iss["kind"] == "kotlin" and iss["severity"] == "warning")
            self.assertEqual(kt_warn["ref"]["line"], 10)
            self.assertEqual(issues[-1]["severity"], "warning")  # errors sorted before warnings

            self.assertEqual(by_kind["java"]["ref"]["line"], 12)
            self.assertIn("requires org.foo", by_kind["java"]["detail"])

            self.assertEqual(by_kind["test"]["title"], "AppTest > testLogin()")
            self.assertEqual(by_kind["test"]["ref"]["line"], 58)
            self.assertEqual(by_kind["test"]["ref"]["displayPath"], "src/test/kotlin/org/example/AppTest.kt")
            self.assertTrue(by_kind["test"]["ref"]["exists"])

            self.assertEqual(by_kind["jvm"]["ref"]["line"], 27)
            self.assertEqual(by_kind["jvm"]["ref"]["displayPath"], "src/main/kotlin/com/example/App.kt")
            self.assertTrue(by_kind["jvm"]["ref"]["exists"])

    def test_parse_gradle_failure_essence_strips_boilerplate(self) -> None:
        dep_raw = "\n".join([
            "FAILURE: Build failed with an exception.",
            "* What went wrong:",
            "Execution failed for task ':app:compileClasspath'.",
            "Could not resolve all files for configuration ':app:compileClasspath'.",
            "> Could not find com.acme:missing:1.0.",
            "  Searched in the following locations:",
            "    - https://repo.maven.apache.org/maven2/com/acme/missing/1.0/missing-1.0.pom",
            "    - file:/home/user/.m2/repository/com/acme/missing/1.0/missing-1.0.pom",
            "  Required by:",
            "      project :app",
            "* Try:",
            "> Run with --stacktrace",
            "BUILD FAILED in 1s",
        ])
        # Note: if first line is Execution failed..., let's test the direct dependency block shape too:
        dep_direct = "\n".join([
            "FAILURE: Build failed with an exception.",
            "* What went wrong:",
            "Could not resolve all files for configuration ':app:compileClasspath'.",
            "> Could not find com.acme:missing:1.0.",
            "  Searched in the following locations:",
            "    - https://repo.maven.apache.org/maven2/com/acme/missing/1.0/missing-1.0.pom",
            "    - file:/home/user/.m2/repository/com/acme/missing/1.0/missing-1.0.pom",
            "  Required by:",
            "      project :app",
            "* Try:",
            "BUILD FAILED in 1s",
        ])
        p_dep = runner.parse_run_output(dep_direct)
        dep_iss = p_dep["issues"][0]
        self.assertEqual(dep_iss["kind"], "dependency")
        self.assertEqual(dep_iss["title"], "Could not find com.acme:missing:1.0.")
        self.assertIn("Configuration: :app:compileClasspath", dep_iss["detail"])
        self.assertIn("Required by:", dep_iss["detail"])
        self.assertNotIn("missing-1.0.pom", dep_iss["detail"])
        self.assertTrue(p_dep["build"]["outcome"] == "failed" and len(dep_raw) > 0)

        task_raw = "\n".join([
            "FAILURE: Build failed with an exception.",
            "* What went wrong:",
            "Execution failed for task ':modules:core:compileKotlin'.",
            "> A failure occurred while executing org.jetbrains.kotlin.compilerRunner.GradleCompilerRunnerWithWorkers$GradleKotlinCompilerWorkAction",
            "   > Compilation error. See log for more details",
            "* Try:",
            "BUILD FAILED in 2s",
        ])
        t_iss = runner.parse_run_output(task_raw)["issues"][0]
        self.assertEqual(t_iss["kind"], "task")
        self.assertEqual(t_iss["title"], "Task :modules:core:compileKotlin failed")
        self.assertNotIn("A failure occurred while executing", t_iss["detail"])
        self.assertIn("Compilation error. See log for more details", t_iss["detail"])

        eval_raw = "\n".join([
            "FAILURE: Build failed with an exception.",
            "* Where:",
            "Build file '/tmp/demo/build.gradle.kts' line: 12",
            "* What went wrong:",
            "A problem occurred evaluating root project 'demo'.",
            "> Property 'fooToken' is missing from gradle.properties",
            "* Try:",
            "BUILD FAILED in 1s",
        ])
        e_iss = runner.parse_run_output(eval_raw)["issues"][0]
        self.assertEqual(e_iss["kind"], "gradle")
        self.assertEqual(e_iss["title"], "Property 'fooToken' is missing from gradle.properties")
        self.assertIn("A problem occurred evaluating root project 'demo'.", e_iss["detail"])
        self.assertEqual(e_iss["ref"]["line"], 12)

    def test_gradle_9_unicode_progress_and_console_verbose_injection(self) -> None:
        cfg_raw = "\n".join([
            "│███████████████│ 100% CONFIGURING [3m 55s]",
            "> IDLE",
            "> Storing configuration cache state > : > kotlin-reflect-2.4.20.jar > 1.3 MiB/3.6 MiB downloaded",
            "> : > something",
            "> IDLE",
        ])
        cfg_parsed = runner.parse_run_output(cfg_raw)
        self.assertEqual(cfg_parsed["build"]["phase"], "CONFIGURING")
        self.assertEqual(cfg_parsed["build"]["percent"], 100)
        self.assertEqual(cfg_parsed["build"]["elapsed"], "3m 55s")
        self.assertEqual(len(cfg_parsed["workers"]), 4)
        self.assertEqual(cfg_parsed["tasks"], [])

        exec_raw = "\n".join([
            "> Task :modules:core:compileKotlin",
            "│███████        │ 48% EXECUTING [19s]",
            "> :modules:app:compileKotlin > Compiling",
            "> IDLE",
        ])
        exec_parsed = runner.parse_run_output(exec_raw)
        self.assertEqual(exec_parsed["build"]["phase"], "EXECUTING")
        self.assertEqual(exec_parsed["build"]["percent"], 48)
        self.assertEqual(exec_parsed["build"]["elapsed"], "19s")
        self.assertEqual(len(exec_parsed["workers"]), 2)
        by_task = {t["path"]: t for t in exec_parsed["tasks"]}
        self.assertEqual(by_task[":modules:core:compileKotlin"]["status"], "executed")
        self.assertEqual(by_task[":modules:app:compileKotlin"]["status"], "running")

        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            (repo / "gradlew").write_text("#!/bin/sh\n", encoding="utf-8")
            (repo / "gradlew").chmod(0o755)
            (repo / "build.gradle.kts").write_text("// root\n", encoding="utf-8")

            g_cfg = {"name": "Build", "kind": "gradle", "tasks": ["build"], "args": []}
            argv, _, _ = runner.build_argv_for_config(g_cfg, repo, "r1", "run", [], None)
            self.assertIn("--console=verbose", argv)

            g_plain = {"name": "Build", "kind": "gradle", "tasks": ["build"], "args": ["--console=plain"]}
            argv_plain, _, _ = runner.build_argv_for_config(g_plain, repo, "r2", "run", [], None)
            self.assertNotIn("--console=verbose", argv_plain)

            g_prop = {"name": "Build", "kind": "gradle", "tasks": ["build"], "args": []}
            argv_prop, _, _ = runner.build_argv_for_config(g_prop, repo, "r3", "run", ["-Dorg.gradle.console=rich"], None)
            self.assertNotIn("--console=verbose", argv_prop)

            jvm_cfg = {"name": "App", "kind": "jvm", "mainClass": "com.example.MainKt", "module": ""}
            jvm_argv, _, _ = runner.build_argv_for_config(jvm_cfg, repo, "r4", "run", [], None)
            self.assertIn("--console=verbose", jvm_argv)


if __name__ == "__main__":
    unittest.main()
