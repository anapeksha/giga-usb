//! Absolute startup budget and fail-closed radio lifecycle sequencing.
pub const STARTUP_MS: u64 = 20_000;
pub const CONFIRM_MS: u64 = 2_000;
pub const AP_MS: u64 = 3_000;
pub const CLEANUP_MS: u64 = 1_000;
pub const JOIN_MS: u64 = 4_000;
pub const DHCP_MS: u64 = 3_000;

#[derive(Clone, Copy)]
pub struct Budget {
    pub deadline_ms: u64,
}
impl Budget {
    pub fn new(now: u64) -> Self {
        Self {
            deadline_ms: now.saturating_add(STARTUP_MS),
        }
    }
    pub fn allowance(self, now: u64, cap: u64, reserve: u64) -> u64 {
        self.deadline_ms
            .saturating_sub(now)
            .saturating_sub(reserve)
            .min(cap)
    }
    pub fn readiness_allowed(self, now: u64) -> bool {
        now <= self.deadline_ms.saturating_sub(CONFIRM_MS)
    }
    pub fn station_allowed(self, now: u64) -> bool {
        self.allowance(now, u64::MAX, CONFIRM_MS + AP_MS + CLEANUP_MS) >= JOIN_MS + DHCP_MS
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum StationResult {
    Connected,
    Fallback,
    Fault,
}
pub fn ap_ready(completed: bool, budget: Budget, now: u64) -> bool {
    completed && budget.readiness_allowed(now)
}

pub fn station_result(joined: bool, configured: bool, cleaned: bool) -> StationResult {
    if joined && configured {
        StationResult::Connected
    } else if cleaned {
        StationResult::Fallback
    } else {
        StationResult::Fault
    }
}

/// Operations retain their platform timeout implementation; allowances are milliseconds.
#[allow(async_fn_in_trait)]
pub trait StationRadio {
    /// Clear the old IP configuration with the link down before exposing station mode.
    fn start_fresh(&mut self);
    async fn join(&mut self, allowance_ms: u64) -> bool;
    async fn configure(&mut self, allowance_ms: u64) -> bool;
    fn link_down(&mut self);
    async fn leave(&mut self, allowance_ms: u64) -> bool;
}

pub async fn connect_station(
    radio: &mut impl StationRadio,
    budget: Budget,
    now: impl Fn() -> u64,
) -> StationResult {
    radio.start_fresh();
    let joined = radio
        .join(budget.allowance(now(), JOIN_MS, DHCP_MS + CLEANUP_MS + AP_MS + CONFIRM_MS))
        .await;
    if joined
        && radio
            .configure(budget.allowance(now(), DHCP_MS, CLEANUP_MS + AP_MS + CONFIRM_MS))
            .await
        && budget.readiness_allowed(now())
    {
        return StationResult::Connected;
    }
    // Cancelling a radio ioctl does not roll it back. Unknown cleanup forbids AP setup.
    radio.link_down();
    let cleaned = radio
        .leave(budget.allowance(now(), CLEANUP_MS, AP_MS + CONFIRM_MS))
        .await;
    station_result(joined, false, cleaned)
}

#[cfg(test)]
mod tests {
    use super::*;
    use core::{
        cell::Cell,
        future::Future,
        pin::pin,
        task::{Context, Poll, Waker},
    };
    use std::vec::Vec;

    struct Radio<'a> {
        now: &'a Cell<u64>,
        calls: Vec<(&'static str, u64)>,
        outcomes: [bool; 3],
        elapsed: [u64; 3],
        old_config: bool,
    }

    impl Radio<'_> {
        async fn operation(&mut self, index: usize, name: &'static str, cap: u64) -> bool {
            self.calls.push((name, cap));
            let mut pending = true;
            core::future::poll_fn(|cx| {
                if pending {
                    pending = false;
                    cx.waker().wake_by_ref();
                    Poll::Pending
                } else {
                    self.now.set(self.now.get() + self.elapsed[index].min(cap));
                    Poll::Ready(self.outcomes[index] && self.elapsed[index] <= cap)
                }
            })
            .await
        }
    }

    impl StationRadio for Radio<'_> {
        fn start_fresh(&mut self) {
            self.calls.push(("fresh", 0));
            self.old_config = false;
        }
        async fn join(&mut self, cap: u64) -> bool {
            assert!(!self.old_config, "old DHCP must be cleared before join");
            self.operation(0, "join", cap).await
        }
        async fn configure(&mut self, cap: u64) -> bool {
            assert!(!self.old_config);
            self.operation(1, "dhcp", cap).await
        }
        fn link_down(&mut self) {
            self.calls.push(("down", 0));
        }
        async fn leave(&mut self, cap: u64) -> bool {
            self.operation(2, "leave", cap).await
        }
    }

    fn run(future: impl Future<Output = StationResult>) -> StationResult {
        let mut future = pin!(future);
        let mut cx = Context::from_waker(Waker::noop());
        for _ in 0..10 {
            if let Poll::Ready(result) = future.as_mut().poll(&mut cx) {
                return result;
            }
        }
        panic!("controller did not complete within deterministic poll bound");
    }

    #[test]
    fn async_station_failure_paths_cleanup_before_fallback() {
        for (outcomes, elapsed, expected, dhcp) in [
            (
                [false, false, true],
                [10, 0, 10],
                StationResult::Fallback,
                false,
            ),
            (
                [true, false, true],
                [JOIN_MS + 1, 0, 10],
                StationResult::Fallback,
                false,
            ),
            (
                [true, false, true],
                [10, DHCP_MS + 1, 10],
                StationResult::Fallback,
                true,
            ),
            (
                [false, false, true],
                [10, 0, CLEANUP_MS + 1],
                StationResult::Fault,
                false,
            ),
            (
                [true, true, true],
                [10, 10, 0],
                StationResult::Connected,
                true,
            ),
        ] {
            let now = Cell::new(7_000);
            let mut radio = Radio {
                now: &now,
                calls: Vec::new(),
                outcomes,
                elapsed,
                old_config: true,
            };
            let result = run(connect_station(&mut radio, Budget::new(0), || now.get()));
            assert!(result == expected);
            let mut expected_calls = std::vec![("fresh", 0), ("join", JOIN_MS)];
            if dhcp {
                expected_calls.push(("dhcp", DHCP_MS));
            }
            if expected != StationResult::Connected {
                expected_calls.extend([("down", 0), ("leave", CLEANUP_MS)]);
            }
            assert_eq!(radio.calls, expected_calls);
        }
    }

    #[test]
    fn async_operations_consume_one_absolute_budget_not_fresh_stage_budgets() {
        let now = Cell::new(10_500);
        let mut radio = Radio {
            now: &now,
            calls: Vec::new(),
            outcomes: [true, true, true],
            elapsed: [1_000, 1, 1_000],
            old_config: true,
        };
        // A late caller cannot extend boot's deadline, even if operations succeed.
        assert!(
            run(connect_station(&mut radio, Budget::new(0), || now.get()))
                == StationResult::Fallback
        );
        assert_eq!(
            radio.calls,
            [
                ("fresh", 0),
                ("join", 500),
                ("down", 0),
                ("leave", CLEANUP_MS),
            ]
        );
        assert_eq!(now.get(), 12_000);
    }

    #[test]
    fn authentication_radio_and_fallback_share_one_deadline() {
        let b = Budget::new(100);
        assert_eq!(b.allowance(100, 8_000, 12_000), 8_000);
        assert!(!b.station_allowed(8_100 + 7_000));
        assert!(b.station_allowed(7_100));
        assert!(!b.station_allowed(7_101));
        assert_eq!(b.allowance(15_100, AP_MS, CONFIRM_MS), AP_MS);
        assert_eq!(b.allowance(19_100, AP_MS, CONFIRM_MS), 0);
        assert_eq!(b.allowance(30_000, AP_MS, 0), 0);
    }
    #[test]
    fn join_dhcp_cleanup_and_ap_deadlines_never_imply_readiness() {
        for (joined, configured) in [(false, false), (true, false)] {
            assert!(station_result(joined, configured, true) == StationResult::Fallback);
            assert!(station_result(joined, configured, false) == StationResult::Fault);
        }
        assert!(station_result(true, true, false) == StationResult::Connected);
        let b = Budget::new(0);
        // Worst successful fallback path after an admitted station attempt.
        let begin = 7_000;
        assert!(b.station_allowed(begin));
        let cleanup = begin + JOIN_MS + DHCP_MS;
        assert_eq!(
            b.allowance(cleanup, CLEANUP_MS, AP_MS + CONFIRM_MS),
            CLEANUP_MS
        );
        assert_eq!(b.allowance(cleanup + CLEANUP_MS, AP_MS, CONFIRM_MS), AP_MS);
        assert_eq!(b.allowance(18_001, AP_MS, CONFIRM_MS), 0);
        assert!(b.readiness_allowed(18_000));
        assert!(!b.readiness_allowed(18_001));
        assert!(!ap_ready(false, b, 10_000)); // AP ioctl timeout is not readiness.
        assert!(!ap_ready(true, b, 18_001));
        assert!(ap_ready(true, b, 18_000));
        // A runtime reconnect gets one fresh bounded attempt, never boot's expired budget.
        let reconnect = Budget::new(90_000);
        assert!(reconnect.station_allowed(90_000));
        assert!(!reconnect.station_allowed(110_000));
    }
}
