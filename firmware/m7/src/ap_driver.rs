//! Mode-aware link adapter: cyw43 station state does not track an AP.
use core::{cell::RefCell, task::Context};
use embassy_sync::waitqueue::WakerRegistration;

#[derive(Clone, Copy)]
pub enum Mode {
    Down,
    AccessPoint,
    Station,
}
pub struct Link(RefCell<(Mode, WakerRegistration)>);
impl Default for Link {
    fn default() -> Self {
        Self::new()
    }
}
impl Link {
    pub const fn new() -> Self {
        Self(RefCell::new((Mode::Down, WakerRegistration::new())))
    }
    pub fn set(&self, mode: Mode) {
        let mut state = self.0.borrow_mut();
        state.0 = mode;
        state.1.wake();
    }
}
use embassy_net_driver::{Capabilities, Driver, HardwareAddress, LinkState};

pub struct ApDriver<'a, D>(pub D, pub &'a Link);

impl<D: Driver> Driver for ApDriver<'_, D> {
    type RxToken<'a>
        = D::RxToken<'a>
    where
        Self: 'a;
    type TxToken<'a>
        = D::TxToken<'a>
    where
        Self: 'a;

    fn receive(&mut self, cx: &mut Context<'_>) -> Option<(Self::RxToken<'_>, Self::TxToken<'_>)> {
        self.0.receive(cx)
    }
    fn transmit(&mut self, cx: &mut Context<'_>) -> Option<Self::TxToken<'_>> {
        self.0.transmit(cx)
    }
    fn link_state(&mut self, cx: &mut Context<'_>) -> LinkState {
        let station = self.0.link_state(cx);
        let mut state = self.1.0.borrow_mut();
        state.1.register(cx.waker());
        match state.0 {
            Mode::Down => LinkState::Down,
            Mode::AccessPoint => LinkState::Up,
            Mode::Station => station,
        }
    }
    fn capabilities(&self) -> Capabilities {
        self.0.capabilities()
    }
    fn hardware_address(&self) -> HardwareAddress {
        self.0.hardware_address()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use core::task::Waker;
    use embassy_net_driver::{RxToken, TxToken};

    struct Token;
    impl RxToken for Token {
        fn consume<R, F>(self, f: F) -> R
        where
            F: FnOnce(&mut [u8]) -> R,
        {
            f(&mut [])
        }
    }
    impl TxToken for Token {
        fn consume<R, F>(self, len: usize, f: F) -> R
        where
            F: FnOnce(&mut [u8]) -> R,
        {
            let mut bytes = [0; 64];
            f(&mut bytes[..len])
        }
    }
    struct Radio {
        station: LinkState,
        rx_polls: usize,
        tx_polls: usize,
    }
    impl Driver for Radio {
        type RxToken<'a> = Token;
        type TxToken<'a> = Token;
        fn receive(&mut self, _: &mut Context<'_>) -> Option<(Token, Token)> {
            self.rx_polls += 1;
            None
        }
        fn transmit(&mut self, _: &mut Context<'_>) -> Option<Token> {
            self.tx_polls += 1;
            Some(Token)
        }
        fn link_state(&mut self, _: &mut Context<'_>) -> LinkState {
            self.station
        }
        fn capabilities(&self) -> Capabilities {
            Capabilities::default()
        }
        fn hardware_address(&self) -> HardwareAddress {
            HardwareAddress::Ethernet([2, 1, 2, 3, 4, 5])
        }
    }

    #[test]
    fn mode_change_wakes_pending_stack() {
        use std::sync::{
            Arc,
            atomic::{AtomicUsize, Ordering},
        };
        struct Wake(AtomicUsize);
        impl std::task::Wake for Wake {
            fn wake(self: Arc<Self>) {
                self.0.fetch_add(1, Ordering::Relaxed);
            }
        }
        let wake = Arc::new(Wake(AtomicUsize::new(0)));
        let waker = Waker::from(wake.clone());
        let mut cx = Context::from_waker(&waker);
        let link = Link::new();
        let mut driver = ApDriver(
            Radio {
                station: LinkState::Down,
                rx_polls: 0,
                tx_polls: 0,
            },
            &link,
        );
        assert!(driver.link_state(&mut cx) == LinkState::Down);
        link.set(Mode::AccessPoint);
        assert_eq!(wake.0.load(Ordering::Relaxed), 1);
        assert!(driver.link_state(&mut cx) == LinkState::Up);
        link.set(Mode::Station);
        assert_eq!(wake.0.load(Ordering::Relaxed), 2);
        assert!(driver.link_state(&mut cx) == LinkState::Down);
    }

    #[test]
    fn ap_stays_up_without_station_and_preserves_io() {
        let link = Link::new();
        link.set(Mode::AccessPoint);
        let mut driver = ApDriver(
            Radio {
                station: LinkState::Down,
                rx_polls: 0,
                tx_polls: 0,
            },
            &link,
        );
        let mut cx = Context::from_waker(Waker::noop());
        assert!(driver.link_state(&mut cx) == LinkState::Up);
        assert!(driver.receive(&mut cx).is_none());
        assert!(driver.transmit(&mut cx).is_some());
        assert_eq!(driver.0.rx_polls, 1);
        assert_eq!(driver.0.tx_polls, 1);
        assert_eq!(
            driver.hardware_address(),
            HardwareAddress::Ethernet([2, 1, 2, 3, 4, 5])
        );
        link.set(Mode::Down);
        assert!(driver.link_state(&mut cx) == LinkState::Down);
        link.set(Mode::Station);
        assert!(driver.link_state(&mut cx) == LinkState::Down);
        driver.0.station = LinkState::Up;
        assert!(driver.link_state(&mut cx) == LinkState::Up);
        link.set(Mode::AccessPoint);
        for station in [LinkState::Up, LinkState::Down, LinkState::Down] {
            driver.0.station = station;
            assert!(driver.link_state(&mut cx) == LinkState::Up);
        }
    }
}
