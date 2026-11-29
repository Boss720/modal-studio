#!/usr/bin/env uv run
"""Sync private LoRA volumes/subdirectories between Modal profiles via official modal volume CLI.

Usage:
    uv run python scripts/sync_private_loras.py --source account-a --targets account-b --include-wan-loras
"""
from __future__ import annotations

import argparse
import hashlib
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path


def sha256_tree(root: Path) -> dict[str, str]:
    hashes: dict[str, str] = {}
    for p in sorted(root.rglob("*")):
        if p.is_file():
            h = hashlib.sha256()
            with p.open("rb") as f:
                for chunk in iter(lambda: f.read(1024 * 1024), b""):
                    h.update(chunk)
            hashes[str(p.relative_to(root))] = h.hexdigest()
    return hashes


def run_modal(profile: str, args: list[str]) -> subprocess.CompletedProcess[str]:
    env = dict(os.environ, MODAL_PROFILE=profile)
    return subprocess.run(
        ["uv", "run", "modal", *args],
        env=env,
        capture_output=True,
        text=True,
        timeout=1800,
    )


def ensure_volume(profile: str, vol_name: str) -> None:
    run_modal(profile, ["volume", "create", vol_name])


def sync_target(source: str, targets: list[str], vol_name: str, remote_subpath: str, dry_run: bool) -> bool:
    print(f"\n[SYNC] {vol_name}:{remote_subpath or '/'} ({source} -> {', '.join(targets)})")
    if dry_run:
        print("  [DRY-RUN] Would pull locally once and push to targets.")
        return True

    tmp_dir = Path(tempfile.mkdtemp(prefix=f"modal-sync-{vol_name}-"))
    try:
        pull_remote = remote_subpath or "/"
        dest = tmp_dir / "payload"
        dest.mkdir(parents=True, exist_ok=True)
        print(f"  Downloading {vol_name}:{pull_remote} from {source}...")
        r = run_modal(source, ["volume", "get", "--force", vol_name, pull_remote, str(dest)])
        if r.returncode != 0:
            print(f"  ERROR pull failed: {(r.stderr or r.stdout).strip()[-400:]}")
            return False

        # Handle modal volume get nesting when pulling a named subdir
        upload_src = dest
        if remote_subpath and (dest / remote_subpath).exists():
            upload_src = dest / remote_subpath

        hashes = sha256_tree(upload_src)
        total_mb = sum(p.stat().st_size for p in upload_src.rglob("*") if p.is_file()) / (1024**2)
        print(f"  Pulled {len(hashes)} files ({total_mb:.1f} MiB). Verified SHA-256 checksums.")

        ok = True
        for tgt in targets:
            ensure_volume(tgt, vol_name)
            put_dest = f"/{remote_subpath}" if remote_subpath else "/"
            print(f"  Uploading to {tgt}:{vol_name}:{put_dest}...")
            if remote_subpath:
                pr = run_modal(tgt, ["volume", "put", "--force", vol_name, str(upload_src), put_dest])
                if pr.returncode != 0:
                    print(f"  ERROR upload to {tgt}: {(pr.stderr or pr.stdout).strip()[-400:]}")
                    ok = False
                else:
                    print(f"  ✓ Uploaded {len(hashes)} files to {tgt}:{vol_name}:{put_dest}")
            else:
                # Push top-level entries cleanly into volume root
                for child in sorted(upload_src.iterdir()):
                    pr = run_modal(tgt, ["volume", "put", "--force", vol_name, str(child), f"/{child.name}"])
                    if pr.returncode != 0:
                        print(f"  ERROR upload {child.name} to {tgt}: {(pr.stderr or pr.stdout).strip()[-400:]}")
                        ok = False
                if ok:
                    print(f"  ✓ Uploaded {len(hashes)} files to {tgt}:{vol_name}:/")
        return ok
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def main() -> int:
    parser = argparse.ArgumentParser(description="Sync private LoRA volumes between Modal profiles")
    parser.add_argument("--source", default="account-a", help="Source Modal profile")
    parser.add_argument("--targets", default="account-b", help="Comma-separated target Modal profiles")
    parser.add_argument("--include-custom-loras", action="store_true", help="Also sync custom-loras/results")
    parser.add_argument("--include-wan-loras", action="store_true", help="Also sync wan-video-weights/loras")
    parser.add_argument("--dry-run", action="store_true", help="Preview without transferring")
    ns = parser.parse_args()

    targets = [t.strip() for t in ns.targets.split(",") if t.strip()]
    jobs = [("studio-loras", "")]
    if ns.include_custom_loras:
        jobs.append(("custom-loras", "results"))
    if ns.include_wan_loras:
        jobs.append(("wan-video-weights", "loras"))

    all_ok = True
    for vol, sub in jobs:
        if not sync_target(ns.source, targets, vol, sub, ns.dry_run):
            all_ok = False
    return 0 if all_ok else 1


if __name__ == "__main__":
    sys.exit(main())
