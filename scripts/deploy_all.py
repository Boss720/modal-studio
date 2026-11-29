#!/usr/bin/env uv run
"""Deploy all 7 standardized Modal apps to selected profiles.

Usage:
    uv run python scripts/deploy_all.py [--profiles <p1,p2,...>] [--skip-sync] [--only <apps>] [--dry-run]
"""
from __future__ import annotations

import asyncio
import os
import sys
from collections.abc import Sequence

import modal


def parse_profiles(profiles_str: str | None) -> list[str]:
    """Parse comma-separated profiles or use default active profiles."""
    if profiles_str is None:
        return ["account-a", "account-b"]
    if profiles_str.strip().lower() == "all":
        from modal_apps.common import PROFILES
        return list(PROFILES)
    return [p.strip() for p in profiles_str.split(",") if p.strip()]


def parse_only(only_str: str | None) -> list[str]:
    """Parse comma-separated app list."""
    if only_str is None:
        return []
    return [a.strip() for a in only_str.split(",") if a.strip()]


SYNC_WEIGHTS_SCRIPT = "modal_apps/sync_weights.py"


async def deploy_app(app_name: str, profile: str, dry_run: bool) -> bool:
    """Deploy a single app to a profile."""
    if dry_run:
        print(f"  [DRY-RUN] Would deploy {app_name} to {profile}")
        return True

    try:
        cmd = [
            "uv", "run", "modal", "deploy",
            app_name,
        ]
        env = dict(os.environ, MODAL_PROFILE=profile)
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            env=env,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        stdout, stderr = await proc.communicate()
        if proc.returncode != 0:
            print(f"  ERROR: {app_name} failed (code {proc.returncode})")
            if stderr:
                print(f"    {stderr.decode()}")
            return False
        print(f"  ✓ {app_name} deployed")
        return True
    except Exception as e:
        print(f"  ERROR: {app_name} failed: {e}")
        return False


async def run_sync_weights(profile: str, dry_run: bool) -> bool:
    """Run weight sync for a profile."""
    if dry_run:
        print(f"  [DRY-RUN] Would run sync_weights.py for {profile}")
        return True

    try:
        cmd = [
            "uv", "run", "modal", "run", SYNC_WEIGHTS_SCRIPT,
        ]
        env = dict(os.environ, MODAL_PROFILE=profile)
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            env=env,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        stdout, stderr = await proc.communicate()
        if proc.returncode != 0:
            print(f"  ERROR: sync_weights.py failed for {profile} (code {proc.returncode})")
            if stderr:
                print(f"    {stderr.decode(errors='replace')[-600:]}")
            if stdout:
                print(f"    {stdout.decode(errors='replace')[-600:]}")
            return False
        print(f"  ✓ sync_weights.py completed for {profile}")
        return True
    except Exception as e:
        print(f"  ERROR: sync_weights.py failed for {profile}: {e}")
        return False


# The 7 standard deploy targets (verified against modal_apps/ sources):
#   vllm_apps.py defines App("uncensored-creative"/"uncensored-coding"/"uncensored-hard")
#   as app_creative/app_coding/app_hard; the other files each define one App.
STANDARD_APPS = [
    "modal_apps/vllm_apps.py::app_creative",
    "modal_apps/vllm_apps.py::app_coding",
    "modal_apps/vllm_apps.py::app_hard",
    "modal_apps/studio_image_service.py",
    "modal_apps/studio_edit_service.py",
    "modal_apps/wan_video.py",
    "modal_apps/ltx_video.py",
]


_APP_ALIASES: dict[str, set[str]] = {
    "modal_apps/vllm_apps.py::app_creative": {"app_creative", "uncensored_creative", "creative"},
    "modal_apps/vllm_apps.py::app_coding": {"app_coding", "uncensored_coding", "coding"},
    "modal_apps/vllm_apps.py::app_hard": {"app_hard", "uncensored_hard", "hard"},
}


def _norm(name: str) -> str:
    """Normalize an app name for matching: strip .py/`::` parts, use underscores."""
    name = name.strip()
    if "::" in name:
        name = name.split("::")[-1]
    name = name.split("/")[-1]
    return name.removesuffix(".py").replace("-", "_").lower()


def _matches_target(app_target: str, wanted: set[str]) -> bool:
    keys = {_norm(app_target)} | _APP_ALIASES.get(app_target, set())
    return bool(keys & wanted)


async def deploy_all(profiles: Sequence[str], skip_sync: bool, only_apps: Sequence[str], dry_run: bool) -> int:
    """Deploy all apps to all profiles."""
    standard_apps = list(STANDARD_APPS)

    if only_apps:
        wanted = {_norm(a) for a in only_apps}
        standard_apps = [a for a in standard_apps if _matches_target(a, wanted)]

    print(f"Deploying to profiles: {', '.join(profiles)}")
    if not standard_apps:
        print(
            "ERROR: --only matched 0 apps. Valid targets: "
            + ", ".join(
                f"{_norm(a)} ({a})" for a in STANDARD_APPS
            )
        )
        return 2
    if skip_sync:
        print("Skipping weight sync step")
    if only_apps:
        print(f"Only deploying: {', '.join(standard_apps)}")
    if dry_run:
        print("[DRY-RUN MODE - No changes made]")
    print("-" * 50)

    results: dict[str, dict[str, bool]] = {}
    failed = False

    for profile in profiles:
        print(f"\nProfile: {profile}")
        results[profile] = {}

        if not skip_sync:
            print("  Step 1: Weight sync")
            if not await run_sync_weights(profile, dry_run):
                failed = True

        print("  Step 2: Deploy apps")
        for app in standard_apps:
            if not await deploy_app(app, profile, dry_run):
                results[profile][app] = False
                failed = True
            else:
                results[profile][app] = True

    print("\n" + "-" * 50)
    print("Deployment Summary")
    print("-" * 50)
    for profile in profiles:
        deployed = sum(1 for v in results[profile].values() if v)
        total = len(results[profile])
        print(f"{profile}: {deployed}/{total} apps")
    print("-" * 50)

    if dry_run:
        print("DRY-RUN: No changes made. Omit --dry-run to apply.")
    if failed:
        return 1
    return 0


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description="Deploy all 7 standardized Modal Studio apps")
    parser.add_argument("--profiles", default=None, help="Comma-separated profiles or 'all' (default: account-a,account-b)")
    parser.add_argument("--skip-sync", action="store_true", help="Skip cloud CPU weight sync step")
    parser.add_argument("--only", default=None, help="Comma-separated subset of app targets to deploy")
    parser.add_argument("--dry-run", action="store_true", help="Print actions without deploying")
    ns = parser.parse_args()

    profiles = parse_profiles(ns.profiles)
    only_apps = parse_only(ns.only)
    sys.exit(asyncio.run(deploy_all(profiles, ns.skip_sync, only_apps, ns.dry_run)))
