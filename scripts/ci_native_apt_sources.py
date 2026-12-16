#!/usr/bin/env python3
"""Exclude only Microsoft-only package sources on disposable GitHub-hosted CI.

PostgreSQL/browser qualification does not use Microsoft's feed. A 403 on that
unrelated feed must not stop apt before the signed Ubuntu/PGDG indexes are read.
No signature checks, package versions or official sources are relaxed.
"""
import os
import re
import subprocess
import sys
import unittest
from pathlib import Path
from urllib.parse import urlsplit

def microsoft_only(name: str, text: str) -> bool:
    active = "\n".join(line.split("#", 1)[0].strip() for line in text.splitlines())
    if name.endswith(".sources") and re.search(r"(?im)^Enabled:\s*no\s*$", active):
        return False
    urls = re.findall(r"(?:https?|mirror\+https?)://[^\s\]<>]+", active)
    hosts = {urlsplit(url.replace("mirror+", "", 1)).hostname for url in urls}
    if "packages.microsoft.com" not in hosts:
        return False
    # Do not move mixed files; that could remove an official OS/PGDG source.
    if hosts != {"packages.microsoft.com"}:
        raise ValueError("mixed apt sources require explicit review")
    if name.endswith(".list"):
        for line in active.splitlines():
            if line and not re.match(r"^deb(?:-src)?\s", line):
                raise ValueError("unrecognized apt list syntax")
    elif name.endswith(".sources"):
        if not re.search(r"(?im)^URIs:\s*https?://packages\.microsoft\.com(?:/|\s|$)", active):
            raise ValueError("unrecognized apt deb822 syntax")
    else:
        return False
    return True

def require_ephemeral_runner(environment, platform):
    if (platform != "linux" or environment.get("GITHUB_ACTIONS") != "true"
            or environment.get("RUNNER_ENVIRONMENT") != "github-hosted"):
        raise RuntimeError("native apt preparation is restricted to GitHub-hosted Linux CI")

def main():
    require_ephemeral_runner(os.environ, sys.platform)
    directory = Path("/etc/apt/sources.list.d")
    candidates = []
    for path in sorted(directory.iterdir()):
        if path.suffix not in {".list", ".sources"}:
            continue
        if path.is_symlink() or not path.is_file():
            raise RuntimeError("unexpected apt source file type")
        if microsoft_only(path.name, path.read_text(encoding="utf-8")):
            target = path.with_name(path.name + ".strata-ci-disabled")
            if target.exists():
                raise RuntimeError("apt source backup already exists")
            candidates.append((path, target))
    # Complete classification before changing any files.
    for source, destination in candidates:
        subprocess.run(["sudo", "-n", "mv", "--", str(source), str(destination)], check=True)
        print("Excluded unrelated CI-only package source:", source.name)
    print("Native package sources checked; Ubuntu/PGDG signature verification unchanged.")

class SourceTests(unittest.TestCase):
    def test_microsoft_list(self):
        self.assertTrue(microsoft_only("microsoft-prod.list",
            "deb [arch=amd64 signed-by=/usr/share/keyrings/microsoft.gpg] https://packages.microsoft.com/ubuntu/24.04/prod noble main"))
    def test_official_sources_preserved(self):
        for url in ["http://archive.ubuntu.com/ubuntu", "http://security.ubuntu.com/ubuntu",
                    "https://apt.postgresql.org/pub/repos/apt"]:
            self.assertFalse(microsoft_only("official.list", "deb "+url+" noble main"))
    def test_comments_not_active(self):
        self.assertFalse(microsoft_only("example.list", "# deb https://packages.microsoft.com/ubuntu noble main"))
    def test_deb822(self):
        self.assertTrue(microsoft_only("microsoft.sources",
            "Types: deb\nURIs: https://packages.microsoft.com/ubuntu/24.04/prod\nSuites: noble\nComponents: main\nSigned-By: /usr/share/keyrings/microsoft.gpg"))
        self.assertFalse(microsoft_only("microsoft.sources",
            "Enabled: no\nURIs: https://packages.microsoft.com/ubuntu/24.04/prod"))
    def test_mixed_sources_refused(self):
        with self.assertRaises(ValueError):
            microsoft_only("mixed.list", "deb https://packages.microsoft.com/ubuntu noble main\ndeb http://archive.ubuntu.com/ubuntu noble main")
    def test_lookalike_host_not_removed(self):
        self.assertFalse(microsoft_only("other.list", "deb https://packages.microsoft.com.example.org/ubuntu noble main"))
    def test_guard_rejects_local_production_and_self_hosted(self):
        for environment,platform in [({}, "linux"),({"GITHUB_ACTIONS":"true"}, "linux"),
            ({"GITHUB_ACTIONS":"true","RUNNER_ENVIRONMENT":"self-hosted"}, "linux"),
            ({"GITHUB_ACTIONS":"true","RUNNER_ENVIRONMENT":"github-hosted"}, "win32")]:
            with self.assertRaises(RuntimeError):
                require_ephemeral_runner(environment,platform)
        require_ephemeral_runner({"GITHUB_ACTIONS":"true","RUNNER_ENVIRONMENT":"github-hosted"}, "linux")

if __name__ == "__main__":
    if sys.argv[1:] == ["--self-test"]:
        unittest.main(argv=[sys.argv[0]], verbosity=2)
    elif not sys.argv[1:]:
        main()
    else:
        raise SystemExit("Expected no arguments or --self-test")
