"""Credit-aware account routing with in-flight reservation and failover.

The key correctness property enforced here: a live, expensive job must be
accounted for *before* Modal's billing meter catches up, otherwise concurrent
jobs can race past ``hard_stop_usd`` while the meter still reports headroom.

We maintain a cached ``AccountStatus`` per profile (refreshed via the bridge
every 60s and after recent spend is ready to reconcile), plus a reservation
ledger for in-flight and recently completed work.
"""
from __future__ import annotations

import asyncio
import time
from contextlib import contextmanager
from inspect import iscoroutinefunction
from typing import Any
from uuid import uuid4

from .schemas import AccountStatus, RoutingPolicy

GPU_RATES_PER_SEC = {
    "H100": 0.001097,
    "H200": 0.001261,
    "B200": 0.001736,
    "L40S": 0.000542,
    "A100-80GB": 0.000694,
}

DEFAULT_PROFILES = ("account-a", "account-b", "account-c", "account-d")

REFRESH_INTERVAL_SEC = 60.0
RECENT_SPEND_SEC = 15.0


class NoEligibleAccountError(RuntimeError):
    """Raised when no account satisfies the routing constraints.

    ``reasons`` maps profile -> human-readable skip explanation so the caller
    can surface a clear, actionable message to the user.
    """

    def __init__(self, message: str, reasons: dict[str, str] | None = None):
        super().__init__(message)
        self.reasons = reasons or {}


class CreditRouter:
    """Routes a job to the best eligible Modal profile for a GPU budget."""

    def __init__(self, bridge: Any, profiles: tuple[str, ...] = DEFAULT_PROFILES):
        self._bridge = bridge
        self._profiles = profiles
        self._cache: dict[str, AccountStatus] = {}
        self._cache_ts: dict[str, float] = {}
        self._reservations: dict[str, tuple[str, float]] = {}
        self._recent_spend: list[tuple[str, float, float]] = []
        self._refresh_lock = asyncio.Lock()
        self._cooldown: dict[tuple[str, str], float] = {}

    # -- account cache ---------------------------------------------------- #
    def get_status(self, profile: str, force_refresh: bool = False) -> AccountStatus:
        now = time.time()
        cached = self._cache.get(profile)
        if (
            not force_refresh
            and cached is not None
            and now - self._cache_ts.get(profile, 0.0) < REFRESH_INTERVAL_SEC
            and not self._spend_refresh_due(profile)
        ):
            return cached
        if iscoroutinefunction(self._bridge.fetch_account_snapshot):
            return cached or self._unavailable_status(profile)
        status = self._bridge.fetch_account_snapshot(profile)
        self.set_status(profile, status)
        return status

    def refresh_all(self) -> dict[str, AccountStatus]:
        for profile in self._profiles:
            self.get_status(profile, force_refresh=True)
        return dict(self._cache)

    @staticmethod
    def _unavailable_status(profile: str) -> AccountStatus:
        return AccountStatus(
            profile=profile, state="error", last_error="Account telemetry unavailable",
            reported_remaining_usd=0.0, effective_remaining_usd=0.0,
        )

    async def refresh_snapshots(self, force: bool = False) -> None:
        fetch = self._bridge.fetch_account_snapshot
        if not iscoroutinefunction(fetch):
            if force:
                self.refresh_all()
            return

        async def refresh(profile: str) -> None:
            try:
                status = await fetch(profile)
            except Exception:
                status = self._unavailable_status(profile)
            self.set_status(profile, status)

        async with self._refresh_lock:
            now = time.time()
            await asyncio.gather(*(
                refresh(profile) for profile in self._profiles
                if force or now - self._cache_ts.get(profile, 0) >= REFRESH_INTERVAL_SEC
                or self._spend_refresh_due(profile)
            ))

    def set_status(self, profile: str, status: AccountStatus) -> None:
        self._cache[profile] = status
        self._cache_ts[profile] = time.time()
        if status.state != "error":
            now = time.monotonic()
            self._recent_spend = [
                entry for entry in self._recent_spend if entry[0] != profile or entry[2] > now
            ]

    def _spend_refresh_due(self, profile: str) -> bool:
        now = time.monotonic()
        return any(owner == profile and deadline <= now for owner, _, deadline in self._recent_spend)

    # -- in-flight reservation ledger ------------------------------------- #
    def reserve_for_profile(self, profile: str, job_id: str, est_cost_usd: float) -> None:
        status = self.get_status(profile)
        policy = self._bridge.get_policy() or RoutingPolicy()
        if status.state == "error" or not status.enabled or not policy.account_enabled.get(profile, True):
            raise NoEligibleAccountError("Account is unavailable")
        if not self._fits_budget(status, self.effective_remaining(status), est_cost_usd, policy):
            raise NoEligibleAccountError("Insufficient credit for reservation")
        self._reservations[job_id] = (profile, est_cost_usd)

    def release_for_profile(self, job_id: str, *, incurred: bool = False) -> None:
        reservation = self._reservations.pop(job_id, None)
        if incurred and reservation:
            profile, cost = reservation
            self._recent_spend.append((profile, cost, time.monotonic() + RECENT_SPEND_SEC))

    @contextmanager
    def reserve_for_chat(self, profile: str, est_cost: float):
        reservation_id = uuid4().hex
        self.reserve_for_profile(profile, reservation_id, est_cost)
        try:
            yield
        finally:
            self.release_for_profile(reservation_id, incurred=True)

    def sum_active_reservations(self, profile: str) -> float:
        return sum(cost for owner, cost in self._reservations.values() if owner == profile)

    def effective_remaining(self, status: AccountStatus) -> float:
        recent = sum(cost for owner, cost, _ in self._recent_spend if owner == status.profile)
        return max(0.0, status.reported_remaining_usd - self.sum_active_reservations(status.profile) - recent)

    @staticmethod
    def _fits_budget(status: AccountStatus, effective: float, cost: float, policy: RoutingPolicy) -> bool:
        threshold = max(0.0, status.monthly_credit_usd - policy.hard_stop_usd)
        # The spent check also handles balances clamped to zero in telemetry.
        return policy.allow_overage or (
            cost <= effective - threshold and status.compute_spent_usd + cost <= policy.hard_stop_usd
        )

    # -- cost estimation -------------------------------------------------- #
    @staticmethod
    def estimate_job_cost(
        gpu: str, est_runtime_sec: float, include_scaledown: bool = True, *,
        warm: bool = False, num_images: int = 1, num_frames: int = 81,
    ) -> float:
        runtime = est_runtime_sec * num_images * (num_frames / 81)
        overhead = (90.0 if include_scaledown else 0.0) + (0.0 if warm else 30.0)
        return round(GPU_RATES_PER_SEC[gpu] * (runtime + overhead), 6)

    @staticmethod
    def _is_warm(status: AccountStatus, app_name: str) -> bool:
        return any(task.get("app_name") == app_name and task.get("count", 1) > 0 for task in status.warm_tasks)

    def estimate_for_profile(self, profile: str, app_name: str, gpu: str, runtime: float, **size) -> float:
        return self.estimate_job_cost(gpu, runtime, warm=self._is_warm(self.get_status(profile), app_name), **size)

    # -- circuit breaker -------------------------------------------------- #
    def mark_error(self, profile: str, app_name: str, cooldown_sec: int = 60) -> None:
        self._cooldown[profile, app_name] = time.monotonic() + cooldown_sec

    def _on_cooldown(self, profile: str, app_name: str) -> bool:
        return time.monotonic() < self._cooldown.get((profile, app_name), 0.0)

    # -- selection -------------------------------------------------------- #
    def select_account(
        self,
        app_name: str,
        gpu: str,
        est_runtime_sec: float,
        pin_account: str | None = None,
        exclude: set[str] | None = None,
        *, num_images: int = 1, num_frames: int = 81,
    ) -> tuple[str, str | None]:
        exclude = exclude or set()
        policy = self._bridge.get_policy() or RoutingPolicy()

        candidates: list[tuple[str, float, AccountStatus]] = []
        skip_reasons: dict[str, str] = {}

        profiles = [pin_account] if pin_account else list(self._profiles)

        for profile in profiles:
            if profile not in self._profiles:
                skip_reasons[profile] = "unknown account"
                continue
            if profile in exclude:
                skip_reasons[profile] = "explicitly excluded by caller"
                continue
            if not policy.account_enabled.get(profile, True):
                skip_reasons[profile] = "account disabled by routing policy"
                continue
            if self._on_cooldown(profile, app_name):
                skip_reasons[profile] = "in failover cooldown"
                continue

            status = self.get_status(profile)
            if not status.enabled or status.state == "error":
                skip_reasons[profile] = "account marked disabled in status"
                continue

            deployed = status.deployed_apps
            if deployed is not None and app_name not in deployed:
                skip_reasons[profile] = f"app '{app_name}' not deployed"
                continue

            effective = self.effective_remaining(status)
            est_cost = self.estimate_job_cost(
                gpu, est_runtime_sec, warm=self._is_warm(status, app_name),
                num_images=num_images, num_frames=num_frames,
            )
            if not self._fits_budget(status, effective, est_cost, policy):
                skip_reasons[profile] = "insufficient credit"
                continue

            candidates.append((profile, effective, status))

        if not candidates:
            raise NoEligibleAccountError(
                f"no eligible account for app '{app_name}' on GPU {gpu}",
                reasons=skip_reasons,
            )

        # Warm-container affinity: prefer an account already warm for this app.
        if policy.prefer_warm_container:
            for _, _, status in candidates:
                if self._is_warm(status, app_name):
                    return status.profile, None

        # Otherwise, highest effective remaining credit wins.
        _, _, best = max(candidates, key=lambda c: c[1])
        return best.profile, None
