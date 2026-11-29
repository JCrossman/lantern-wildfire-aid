#!/usr/bin/env python3
"""Release gate: scan reachable Git history and current publishable files; never print values."""
import os
from pathlib import Path
import shutil
import subprocess
import sys


def git(*args):
    return subprocess.check_output(["git", *args])


os.chdir(git("rev-parse", "--show-toplevel").decode().strip())
names = ("AZURE_SUBSCRIPTION_ID", "AZURE_TENANT_ID", "COPILOT_GH_ACCOUNT_github_2E_com_jcrossman",
         "COORDINATOR_PASSCODE", "DESK_PASSCODE", "MERCHANT_PASSCODE", "GOV_PASSCODE")
missing = [name for name in names if not os.environ.get(name)]
if missing:
    sys.exit("Cannot attest exact-value checks; supply: " + ", ".join(missing))
if not shutil.which("gitleaks"):
    sys.exit("Install gitleaks before running the release scan.")

values = [(name, os.fsencode(os.environ[name])) for name in names]
failed = False


def scan(data, location):
    global failed
    for name, value in values:
        found = value.lower() in data.lower() if name.startswith("AZURE_") else value in data
        if found:
            # Locations may themselves contain sensitive strings; print only an identifier.
            print(f"BLOCK: exact {name} value in {location}", file=sys.stderr)
            failed = True


objects = git("rev-list", "--objects", "--all", "--no-object-names").splitlines()
with subprocess.Popen(["git", "cat-file", "--batch"], stdin=subprocess.PIPE, stdout=subprocess.PIPE) as batch:
    for oid in objects:
        batch.stdin.write(oid + b"\n")
        batch.stdin.flush()
        header = batch.stdout.readline().split()
        if len(header) != 3:
            sys.exit("Could not read a reachable Git object.")
        data = batch.stdout.read(int(header[2]))
        if batch.stdout.read(1) != b"\n":
            sys.exit("Incomplete Git object stream.")
        scan(data, f"Git object {oid.decode()}")
    batch.stdin.close()
    if batch.wait() != 0:
        sys.exit("Git object scan did not finish.")

worktree = git("ls-files", "-co", "--exclude-standard", "-z").split(b"\0")
count = 0
for raw in filter(None, worktree):
    path = Path(os.fsdecode(raw))
    if path.is_symlink() or not path.is_file():
        continue
    count += 1
    data = path.read_bytes()
    scan(data, f"publishable file #{count}")
    if subprocess.run(["gitleaks", "stdin", "--no-banner", "--redact=100",
                       "--log-level=error"], input=data).returncode:
        print(f"BLOCK: credential pattern or scanner failure in publishable file #{count}", file=sys.stderr)
        failed = True

result = subprocess.run(["gitleaks", "git", "--no-banner", "--redact=100",
                         "--gitleaks-ignore-path", "scripts/.gitleaksignore",
                         "--log-opts=--all", "."]).returncode
if result or failed:
    sys.exit("Secret scan failed. Do not publish; investigate privately and rotate exposed credentials.")
print(f"PASS: gitleaks history and exact-value checks ({len(objects)} reachable objects, {count} publishable files).")
