#!/usr/bin/env uv run
"""Setup and verify Modal profiles from ~/.modal.toml.

Usage:
    uv run python scripts/setup_profiles.py
"""
from __future__ import annotations

import os
import stat
import sys
import tomllib
from pathlib import Path


def mask_token_id(token_id: str) -> str:
    """Mask token ID showing only first 3 and last 4 chars."""
    if len(token_id) < 7:
        return token_id
    return token_id[:3] + "..." + token_id[-4:]


def main() -> int:
    """Verify all 4 profiles exist and permissions are 0600."""
    modal_toml = Path.home() / ".modal.toml"

    if not modal_toml.exists():
        print("ERROR: ~/.modal.toml not found")
        return 1

    perms = modal_toml.stat().st_mode
    if perms & 0o777 != 0o600:
        print(f"WARNING: ~/.modal.toml permissions are {oct(perms & 0o777)}, expected 0600")

    try:
        with modal_toml.open("rb") as f:
            data = tomllib.load(f)
    except Exception as e:
        print(f"ERROR: Failed to parse ~/.modal.toml: {e}")
        return 1

    profiles = data.get("profiles") if isinstance(data.get("profiles"), dict) else data
    expected = ("account-a", "account-b", "account-c", "account-d")

    print("Modal Profile Verification")
    print("-" * 50)

    missing = []
    for profile in expected:
        if profile in profiles:
            creds = profiles[profile]
            token_id = creds.get("token_id", "")
            print(f"✓ {profile}: token_id={mask_token_id(token_id)}")
        else:
            print(f"✗ {profile}: MISSING")
            missing.append(profile)

    print("-" * 50)
    if missing:
        print(f"ERROR: Missing profiles: {', '.join(missing)}")
        return 1

    print("All 4 profiles verified successfully")
    return 0


if __name__ == "__main__":
    sys.exit(main())
