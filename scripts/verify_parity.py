#!/usr/bin/env uv run
"""Verify parity of Modal apps across all four profiles.

Uses the real Modal 1.6.4 control-plane gRPC API (``modal.client._Client`` +
``api_pb2``): WorkspaceBillingSummary / AppList / VolumeList / SecretList /
TaskList. Never prints raw tokens or secrets.

Usage:
    uv run python scripts/verify_parity.py [--json] [--cap <usd>]
"""
from __future__ import annotations

import asyncio
import json
import os
import sys
import tomllib
from datetime import datetime, timezone
from pathlib import Path

from modal_proto import api_pb2

from modal.client import _Client

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

DEFAULT_CAP_USD = 30.0
ENV_NAME = "main"


def load_profile_creds(profile: str, modal_toml: str | None = None) -> tuple[str, str]:
    """Return (token_id, token_secret) from a top-level [<profile>] section.

    Never logs or echoes the credential values.
    """
    path = Path(modal_toml or os.path.expanduser("~/.modal.toml"))
    try:
        with path.open("rb") as fh:
            data = tomllib.load(fh)
    except (FileNotFoundError, OSError, ValueError) as exc:
        raise RuntimeError(f"unable to read Modal config ({exc.__class__.__name__})") from None

    section = data.get(profile)
    if not isinstance(section, dict):
        raise RuntimeError(f"profile '{profile}' missing")
    token_id = section.get("token_id")
    token_secret = section.get("token_secret")
    if not (isinstance(token_id, str) and isinstance(token_secret, str) and token_id and token_secret):
        raise RuntimeError(f"profile '{profile}' has incomplete credentials")
    return token_id, token_secret


EXPECTED_APPS = (
    "uncensored-creative",
    "uncensored-coding",
    "uncensored-hard",
    "studio-image-service",
    "studio-edit-service",
    "wan-video",
    "ltx-video",
)
EXPECTED_VOLUMES = (
    "hf-cache",
    "vllm-cache",
    "img-models",
    "studio-loras",
    "custom-loras",
    "studio-edit-models",
    "wan-video-weights",
    "studio-next-models",
)
EXPECTED_SECRETS = (
    "llm-api-key",
    "huggingface",
)
PROFILES = ("account-a", "account-b", "account-c", "account-d")


def _compute_spent(resp: api_pb2.WorkspaceBillingSummaryResponse) -> float:
    """Compute spend from the metered breakdown (excluding free allowances)."""
    breakdown = dict(getattr(resp, "metered_cost_breakdown", {}) or {})
    app_costs = sum(
        float(v) for k, v in breakdown.items() if k in ("Deployed Apps", "Ephemeral Apps")
    )
    if breakdown:
        return app_costs
    # Fallback: metered_cost includes free storage/egress allowances — subtract them.
    adjustments = dict(getattr(resp, "adjustments", {}) or {})
    free_storage = abs(float(adjustments.get("Free Storage", 0.0)))
    free_egress = abs(float(adjustments.get("Network Egress Allowance", 0.0)))
    return max(0.0, float(resp.metered_cost or 0.0) - free_storage - free_egress)


async def fetch_profile(profile: str, cap_usd: float) -> dict:
    """Gather the full parity snapshot for a single profile."""
    out: dict = {
        "profile": profile,
        "error": None,
        "compute_spent_usd": None,
        "remaining_credit_usd": None,
        "apps": {},
        "deployed_apps_count": None,
        "volumes": {},
        "secrets": {},
        "running_tasks": None,
    }
    try:
        token_id, token_secret = load_profile_creds(profile)
        client = await _Client.from_credentials(token_id, token_secret)
    except Exception as exc:
        out["error"] = f"client init failed: {exc}"
        return out

    try:
        billing_req = api_pb2.WorkspaceBillingSummaryRequest()
        billing_req.start_timestamp.FromDatetime(
            datetime.now(timezone.utc).replace(
                day=1, hour=0, minute=0, second=0, microsecond=0
            )
        )
        billing, apps_resp, vols_resp, secs_resp, tasks_resp = await asyncio.gather(
            client.stub.WorkspaceBillingSummary(billing_req),
            client.stub.AppList(api_pb2.AppListRequest(environment_name=ENV_NAME)),
            client.stub.VolumeList(api_pb2.VolumeListRequest(environment_name=ENV_NAME)),
            client.stub.SecretList(api_pb2.SecretListRequest(environment_name=ENV_NAME)),
            client.stub.TaskList(api_pb2.TaskListRequest(environment_name=ENV_NAME)),
        )

        spent = round(_compute_spent(billing), 4)
        remaining = round(max(0.0, cap_usd - spent), 4)
        out["compute_spent_usd"] = spent
        out["remaining_credit_usd"] = remaining

        app_map: dict[str, api_pb2.AppListItem] = {}
        for app in apps_resp.apps:
            name = app.description or app.name or app.app_id
            if app.state in (api_pb2.APP_STATE_DEPLOYED, api_pb2.APP_STATE_EPHEMERAL):
                app_map[name] = app
        for expected in EXPECTED_APPS:
            app = app_map.get(expected)
            if app is None:
                out["apps"][expected] = {"deployed": False}
            else:
                out["apps"][expected] = {
                    "deployed": True,
                    "app_id": app.app_id,
                    "state": int(app.state),
                    "running_tasks": app.n_running_tasks,
                }
        out["deployed_apps_count"] = sum(
            1 for e in EXPECTED_APPS if out["apps"][e]["deployed"]
        )
        out["extra_deployed_apps"] = sorted(set(app_map) - set(EXPECTED_APPS))

        out["volumes"] = {
            item.label: {"present": True, "volume_id": item.volume_id}
            if item.label in EXPECTED_VOLUMES
            else {"present": True, "expected": False, "volume_id": item.volume_id}
            for item in vols_resp.items
        }
        out["missing_volumes"] = sorted(set(EXPECTED_VOLUMES) - set(out["volumes"]))

        out["secrets"] = {
            item.label: {"present": True} for item in secs_resp.items if item.label
        }
        out["missing_secrets"] = sorted(set(EXPECTED_SECRETS) - set(out["secrets"]))

        out["running_tasks"] = len(tasks_resp.tasks)

    except Exception as exc:
        out["error"] = f"{exc.__class__.__name__}: {exc}"
    return out


async def run(cap_usd: float) -> dict[str, dict]:
    """Fetch parity snapshots for all four profiles concurrently."""
    profiles = list(PROFILES)
    rows = await asyncio.gather(*(fetch_profile(p, cap_usd) for p in profiles))
    return dict(zip(profiles, rows))


def render_text(results: dict[str, dict]) -> None:
    """Print the human-readable parity matrix."""
    print("Modal Profile Parity Matrix (all 4 profiles)")
    print("=" * 78)
    header = (
        f"{'profile':<14} {'spent':>7} {'remain':>7} {'apps':>6} "
        f"{'vols':>6} {'secrets':>5} {'gpu tasks':>10}  status"
    )
    print(header)
    print("-" * 78)
    for profile, data in results.items():
        if data.get("error"):
            print(f"{profile:<14} {'-':>7} {'-':>7} {'-':>6} {'-':>6} {'-':>5} {'-':>10}  ERROR: {data['error']}")
            continue
        remaining = data["remaining_credit_usd"]
        status = "OK" if data["deployed_apps_count"] == len(EXPECTED_APPS) else "INCOMPLETE"
        if remaining is not None and remaining <= 0:
            status = "CAP EXHAUSTED"
        print(
            f"{profile:<14} "
            f"${data['compute_spent_usd']:>6.2f} "
            f"${remaining:>6.2f} "
            f"{data['deployed_apps_count']:>3}/{len(EXPECTED_APPS):<2} "
            f"{len(EXPECTED_VOLUMES) - len(data['missing_volumes']):>3}/{len(EXPECTED_VOLUMES):<2} "
            f"{len(EXPECTED_SECRETS) - len(data['missing_secrets']):>3}/{len(EXPECTED_SECRETS):<2} "
            f"{data['running_tasks']:>10}  {status}"
        )

    print("=" * 78)
    for profile, data in results.items():
        print(f"\n{profile}:")
        if data.get("error"):
            print(f"  ERROR: {data['error']}")
            continue
        missing_apps = [a for a in EXPECTED_APPS if not data["apps"][a]["deployed"]]
        present_apps = [a for a in EXPECTED_APPS if data["apps"][a]["deployed"]]
        print(f"  Deployed apps ({len(present_apps)}/{len(EXPECTED_APPS)}): {', '.join(present_apps) or 'none'}")
        if missing_apps:
            print(f"  MISSING apps: {', '.join(missing_apps)}")
        if data.get("extra_deployed_apps"):
            print(f"  Extra deployed apps: {', '.join(data['extra_deployed_apps'])}")
        if data["missing_volumes"]:
            print(f"  MISSING volumes: {', '.join(data['missing_volumes'])}")
        if data["missing_secrets"]:
            print(f"  MISSING secrets: {', '.join(data['missing_secrets'])}")
        warm = {a: data["apps"][a]["running_tasks"] for a in present_apps if data["apps"][a]["running_tasks"]}
        if warm:
            print(f"  Warm (running tasks): {warm}")
        print(f"  Running tasks (total): {data['running_tasks']}")


async def main(json_output: bool, cap_usd: float) -> int:
    results = await run(cap_usd)
    if json_output:
        print(json.dumps(results, indent=2))
    else:
        render_text(results)
    return 0


if __name__ == "__main__":
    json_output = "--json" in sys.argv
    cap_usd = DEFAULT_CAP_USD
    if "--cap" in sys.argv:
        i = sys.argv.index("--cap")
        if i + 1 < len(sys.argv):
            cap_usd = float(sys.argv[i + 1])
    sys.exit(asyncio.run(main(json_output, cap_usd)))