"""Tests for credit routing, in-flight reservation, and failover logic."""
from __future__ import annotations

import pytest

from studio_backend.credit_router import (
    GPU_RATES_PER_SEC,
    NoEligibleAccountError,
    CreditRouter,
)
from studio_backend.schemas import AccountStatus, RoutingPolicy


class FakeBridge:
    """Bridge stub with a mutable policy and per-profile snapshot."""

    def __init__(self, snapshots=None):
        self.policy = RoutingPolicy()
        self.snapshots = snapshots or {}

    def get_policy(self):
        return self.policy

    def fetch_account_snapshot(self, profile):
        if profile in self.snapshots:
            return self.snapshots[profile]
        # Unlisted profiles hold zero effective credit so they are filtered out.
        return make_status(profile, remaining=0.0, deployed=[])


def make_status(profile, remaining=30.0, deployed=None, warm=None, enabled=True):
    if deployed is None:
        deployed = ["uncensored-creative", "studio-image-service"]
    return AccountStatus(
        profile=profile,
        enabled=enabled,
        monthly_credit_usd=30.0,
        compute_spent_usd=30.0 - remaining,
        reported_remaining_usd=remaining,
        effective_remaining_usd=remaining,
        deployed_apps=deployed,
        warm_tasks=warm or [],
    )


def test_estimate_job_cost_scaledown():
    cost = CreditRouter.estimate_job_cost("H100", 100.0, include_scaledown=True)
    assert cost == pytest.approx(0.001097 * (100 + 90 + 30), rel=1e-6)


def test_estimate_job_cost_no_scaledown():
    cost = CreditRouter.estimate_job_cost("H200", 50.0, include_scaledown=False, warm=True)
    assert cost == pytest.approx(0.001261 * 50, rel=1e-6)


def test_gpu_rates():
    assert GPU_RATES_PER_SEC["H200"] > GPU_RATES_PER_SEC["H100"]


def test_hard_cap_enforcement():
    bridge = FakeBridge({
        "account-a": make_status("account-a", remaining=29.5),
        "account-b": make_status("account-b", remaining=29.2),
    })
    router = CreditRouter(bridge)
    # est_cost for H200 scales ~$0.001261/sec; a 30k-sec job costs ~$38,
    # way past hard_stop. Both accounts must be filtered out.
    with pytest.raises(NoEligibleAccountError):
        router.select_account("studio-image-service", "H200", 30000.0)


def test_in_flight_reservation_prevents_race():
    bridge = FakeBridge({
        "account-a": make_status("account-a", remaining=1.5),
        "account-b": make_status("account-b", remaining=1.5),
    })
    router = CreditRouter(bridge)

    # Reserve a large in-flight cost on account-a.
    router.reserve_for_profile("account-a", "job-a", 0.8)
    status = router.get_status("account-a")
    assert router.effective_remaining(status) == pytest.approx(0.7, rel=1e-6)

    # Releasing frees the reservation.
    router.release_for_profile("job-a")
    assert router.effective_remaining(router.get_status("account-a")) == pytest.approx(1.5, rel=1e-6)


def test_concurrent_reservations_sum():
    bridge = FakeBridge({"account-a": make_status("account-a", remaining=5.0)})
    router = CreditRouter(bridge)
    router.reserve_for_profile("account-a", "j1", 1.0)
    router.reserve_for_profile("account-a", "j2", 2.0)
    assert router.sum_active_reservations("account-a") == pytest.approx(3.0)
    assert router.effective_remaining(router.get_status("account-a")) == pytest.approx(2.0)


def test_warm_container_affinity():
    warm = [{"task_id": "t1", "app_name": "studio-image-service"}]
    bridge = FakeBridge({
        "account-a": make_status("account-a", remaining=10.0, warm=[]),
        "account-b": make_status("account-b", remaining=20.0, warm=warm),
    })
    router = CreditRouter(bridge)
    profile, _ = router.select_account("studio-image-service", "H100", 30.0)
    # account-b has lower credit but a warm container; affinity must win.
    assert profile == "account-b"


def test_highest_credit_first_without_warm():
    bridge = FakeBridge({
        "account-a": make_status("account-a", remaining=10.0),
        "account-b": make_status("account-b", remaining=20.0),
        "account-c": make_status("account-c", remaining=15.0),
    })
    router = CreditRouter(bridge)
    bridge.policy.prefer_warm_container = False
    profile, _ = router.select_account("studio-image-service", "H100", 30.0)
    assert profile == "account-b"


def test_failover_cooldown_is_scoped_to_profile_and_app():
    apps = ["wan-video", "studio-image-service", "uncensored-creative"]
    router = CreditRouter(FakeBridge({
        "account-a": make_status("account-a", remaining=20.0, deployed=apps),
        "account-b": make_status("account-b", remaining=20.0, deployed=apps),
    }))
    router.mark_error("account-a", "wan-video", cooldown_sec=60)
    assert router.select_account("wan-video", "H200", 30.0)[0] == "account-b"
    assert router.select_account("studio-image-service", "H100", 30.0)[0] == "account-a"
    assert router.select_account("uncensored-creative", "H100", 30.0)[0] == "account-a"


def test_chat_reservation_prevents_overspend_during_and_after_request(monkeypatch):
    from studio_backend import credit_router

    clock = 100.0
    monkeypatch.setattr(credit_router.time, "monotonic", lambda: clock)
    profile = "account-a"
    router = CreditRouter(FakeBridge({profile: make_status(profile, remaining=1.0)}))
    with router.reserve_for_chat(profile, 0.4):
        assert router.sum_active_reservations(profile) == pytest.approx(0.4)
        with pytest.raises(NoEligibleAccountError):
            with router.reserve_for_chat(profile, 0.2):
                pytest.fail("Accepted a reservation above the hard cap")
    assert router.sum_active_reservations(profile) == 0
    assert router.effective_remaining(router.get_status(profile)) == pytest.approx(0.6)
    with pytest.raises(NoEligibleAccountError):
        with router.reserve_for_chat(profile, 0.2):
            pytest.fail("Accepted a reservation while billing lagged")
    clock += 16
    assert router.effective_remaining(router.get_status(profile)) == pytest.approx(1.0)


def test_duration_scales_by_batch_and_frames():
    estimate = CreditRouter.estimate_job_cost
    assert estimate("H100", 10, warm=True, num_images=4) == pytest.approx(0.001097 * 130)
    assert estimate("H200", 81, warm=True, num_frames=161) == pytest.approx(0.001261 * 251)


def test_allow_overage_override():
    # Insufficient credit would normally reject; allow_overage bypasses budget.
    bridge = FakeBridge({"account-a": make_status("account-a", remaining=0.3)})
    bridge.policy.allow_overage = True
    router = CreditRouter(bridge)
    profile, _ = router.select_account("studio-image-service", "H100", 30.0)
    assert profile == "account-a"


def test_disabled_account_skipped():
    bridge = FakeBridge({
        "account-a": make_status("account-a", remaining=20.0, enabled=False),
        "account-b": make_status("account-b", remaining=20.0),
    })
    router = CreditRouter(bridge)
    profile, _ = router.select_account("studio-image-service", "H100", 30.0)
    assert profile == "account-b"


def test_missing_app_skipped():
    bridge = FakeBridge({
        "account-a": make_status("account-a", remaining=20.0, deployed=[]),
        "account-b": make_status("account-b", remaining=20.0, deployed=["wan-video"]),
    })
    router = CreditRouter(bridge)
    profile, _ = router.select_account("wan-video", "H200", 30.0)
    assert profile == "account-b"


def test_no_eligible_error_lists_reasons():
    bridge = FakeBridge({"account-a": make_status("account-a", remaining=1.0)})
    router = CreditRouter(bridge)
    with pytest.raises(NoEligibleAccountError) as exc:
        router.select_account("studio-image-service", "H200", 30000.0)
    assert exc.value.reasons


def test_pin_account_respected():
    bridge = FakeBridge({
        "account-a": make_status("account-a", remaining=5.0),
        "account-b": make_status("account-b", remaining=20.0),
    })
    router = CreditRouter(bridge)
    profile, _ = router.select_account("studio-image-service", "H100", 30.0, pin_account="account-a")
    assert profile == "account-a"
