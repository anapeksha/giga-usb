//! HTTP-only Wi-Fi admission; cooperative M7 executor, no cross-core hardware.
use crate::{ota_control, wifi_credentials::Credentials};
use core::{cell::RefCell, fmt::Write, net::Ipv4Addr};
use heapless::String;
use serde::Serialize;
use shared::ipc_delivery::Queue;

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    Setup,
    Station,
    Connecting,
    Error,
}
#[derive(Clone, Serialize)]
pub struct Status {
    pub mode: Mode,
    pub ssid: Option<String<32>>,
    pub ip: Option<String<15>>,
    pub saved: bool,
    pub busy: bool,
    pub operation: u32,
    pub message: &'static str,
    pub storage_ready: bool,
}
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum WriteOutcome {
    Durable,
    Unchanged,
    Uncertain,
}
impl WriteOutcome {
    pub fn classify(started: bool, verified: bool) -> Self {
        if verified {
            Self::Durable
        } else if started {
            Self::Uncertain
        } else {
            Self::Unchanged
        }
    }
}

pub enum Request {
    Connect(Credentials),
    Forget,
}
pub struct Control {
    pub epoch: core::cell::Cell<u32>,
    status: RefCell<Status>,
    saved: RefCell<Option<Credentials>>,
    pub requests: Queue<Request, 1>,
    pub writes: Queue<Option<Credentials>, 1>,
    pub completed: Queue<WriteOutcome, 1>,
    uncertain: core::cell::Cell<bool>,
}
impl Default for Control {
    fn default() -> Self {
        Self::new()
    }
}
impl Control {
    pub const fn new() -> Self {
        Self {
            epoch: core::cell::Cell::new(0),
            status: RefCell::new(Status {
                mode: Mode::Connecting,
                ssid: None,
                ip: None,
                saved: false,
                busy: true,
                operation: 0,
                message: "starting Wi-Fi",
                storage_ready: false,
            }),
            saved: RefCell::new(None),
            requests: Queue::new(),
            writes: Queue::new(),
            completed: Queue::new(),
            uncertain: core::cell::Cell::new(false),
        }
    }
    #[inline(never)]
    pub fn status(&self) -> Status {
        self.status.borrow().clone()
    }
    pub fn set(&self, f: impl FnOnce(&mut Status)) {
        f(&mut self.status.borrow_mut());
    }
    pub fn saved(&self) -> Option<Credentials> {
        self.saved.borrow().clone()
    }
    pub fn loaded(&self, saved: Option<Credentials>, ready: bool) {
        self.set(|s| {
            s.saved = saved.is_some();
            s.storage_ready = ready;
        });
        *self.saved.borrow_mut() = saved;
    }
    pub fn admit(&self, request: Request, ota: &ota_control::Control, now: u64) -> bool {
        ota.expire_unused(now);
        let o = ota.status();
        let mut s = self.status.borrow_mut();
        if s.busy
            || s.mode == Mode::Error
            || !o.confirmed
            || o.maintenance
            || o.busy
            || o.token.is_some()
            || !matches!(
                o.phase,
                ota_control::Phase::Idle | ota_control::Phase::Cancelled
            )
            || s.operation == u32::MAX
            || matches!(&request, Request::Connect(c) if !c.valid())
        {
            return false;
        }
        if self.requests.push_back(request).is_err() {
            return false;
        }
        s.operation += 1;
        s.busy = true;
        s.message = if self.uncertain.get() {
            "credential save uncertain; reset/recovery required"
        } else if !s.storage_ready {
            "offline credential storage recovery required"
        } else {
            "Wi-Fi request queued"
        };
        true
    }
    #[inline(never)]
    pub fn network(
        &self,
        mode: Mode,
        ssid: Option<&str>,
        ip: Option<Ipv4Addr>,
        message: &'static str,
    ) {
        let mut s = self.status.borrow_mut();
        let before_mode = s.mode;
        let before_ip = s.ip.clone();
        {
            s.mode = mode;
            s.ssid = ssid.and_then(|v| String::try_from(v).ok());
            s.ip = ip.map(|ip| {
                let mut text = String::new();
                let _ = write!(text, "{ip}");
                text
            });
            s.message = if self.uncertain.get() {
                "credential save uncertain; reset/recovery required"
            } else if !s.storage_ready {
                "offline credential storage recovery required"
            } else {
                message
            };
        }
        if before_mode != s.mode || before_ip != s.ip {
            self.epoch.set(self.epoch.get().wrapping_add(1));
        }
    }
    pub fn write_finished(&self, outcome: WriteOutcome, forget: bool) {
        if outcome == WriteOutcome::Uncertain {
            self.uncertain.set(true);
        }
        self.set(|s| {
            if self.uncertain.get() {
                s.storage_ready = false;
                s.message = "credential save uncertain; reset/recovery required";
            } else if !s.storage_ready {
                s.message = "offline credential storage recovery required";
            } else {
                s.message = match (outcome, forget) {
                    (WriteOutcome::Durable, true) => "forgotten; not secure erasure",
                    (WriteOutcome::Durable, false) => "station connected; credentials saved",
                    _ => "credential request not written; saved record unchanged",
                };
            }
        });
    }
    pub fn current_ip(&self) -> Option<Ipv4Addr> {
        let s = self.status.borrow();
        if !matches!(s.mode, Mode::Setup | Mode::Station) {
            return None;
        }
        s.ip.as_deref()?.parse().ok()
    }
}
pub fn trusted_origin(ip: Option<Ipv4Addr>, origin: Option<&[u8]>) -> bool {
    let Some(ip) = ip else {
        return false;
    };
    let mut expected = String::<32>::new();
    let _ = write!(expected, "http://{ip}");
    origin == Some(expected.as_bytes())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn committed_record_with_failed_final_verify_is_never_reported_unchanged() {
        use crate::wifi_credentials::{Record, decode, encode};
        let c = Control::new();
        c.loaded(None, true);
        let record = Record {
            generation: 1,
            credentials: Some(Credentials {
                ssid: String::try_from("new").unwrap(),
                password: String::new(),
            }),
        };
        let flash = encode(&record); // Commit is durable, but the final read fails.
        assert!(decode(&flash).unwrap().credentials.is_some());
        let outcome = WriteOutcome::classify(true, false);
        assert!(outcome == WriteOutcome::Uncertain);
        c.write_finished(outcome, false);
        assert!(!c.status().saved); // Last known, not a claim about uncertain flash.
        assert!(!c.status().storage_ready);
        assert_eq!(
            c.status().message,
            "credential save uncertain; reset/recovery required"
        );
        c.network(
            Mode::Setup,
            Some("GigaUSB"),
            Some(Ipv4Addr::new(192, 168, 4, 1)),
            "ready",
        );
        c.write_finished(WriteOutcome::Unchanged, true);
        assert_eq!(
            c.status().message,
            "credential save uncertain; reset/recovery required"
        );
        let clean = Control::new();
        clean.loaded(None, false);
        clean.write_finished(WriteOutcome::Unchanged, true);
        assert_eq!(
            clean.status().message,
            "offline credential storage recovery required"
        );
        assert!(WriteOutcome::classify(false, false) == WriteOutcome::Unchanged);
    }
    #[test]
    fn unused_authorization_expires_at_wifi_admission_but_staging_does_not() {
        let c = Control::new();
        let ota = ota_control::Control::new();
        c.set(|s| s.busy = false);
        ota.healthy();
        assert!(ota.authorize(10));
        assert!(!c.admit(Request::Forget, &ota, 120009));
        assert!(c.admit(Request::Forget, &ota, 120010));
        assert!(ota.status().token.is_none());
        c.requests.pop_front();
        c.set(|s| s.busy = false);
        ota.set(|s| {
            s.phase = ota_control::Phase::Receiving;
            s.token = Some(7);
            s.maintenance = true;
        });
        assert!(!c.admit(Request::Forget, &ota, u64::MAX));
        assert_eq!(ota.status().token, Some(7));
    }
    #[test]
    fn origin_tracks_only_assigned_address() {
        let ip = Some(Ipv4Addr::new(10, 0, 0, 7));
        assert!(trusted_origin(ip, Some(b"http://10.0.0.7")));
        for origin in [
            b"http://192.168.4.1".as_slice(),
            b"http://10.0.0.7:80",
            b"http://10.0.0.7/",
            b"https://10.0.0.7",
        ] {
            assert!(!trusted_origin(ip, Some(origin)));
        }
        assert!(!trusted_origin(None, Some(b"http://10.0.0.7")));
    }
    #[test]
    fn status_never_contains_password_and_transition_invalidates_origin() {
        let c = Control::new();
        let saved = Credentials {
            ssid: String::try_from("saved").unwrap(),
            password: String::try_from("secret-passphrase").unwrap(),
        };
        c.loaded(Some(saved), true);
        c.network(
            Mode::Setup,
            Some("GigaUSB"),
            Some(Ipv4Addr::new(192, 168, 4, 1)),
            "ready",
        );
        let epoch = c.epoch.get();
        c.network(Mode::Connecting, Some("candidate"), None, "joining");
        assert_ne!(c.epoch.get(), epoch);
        assert!(c.current_ip().is_none());
        assert!(c.status().saved);
        assert_eq!(c.saved().unwrap().ssid.as_str(), "saved");
        let mut bytes = [0; 768];
        let n = serde_json_core::to_slice(&c.status(), &mut bytes).unwrap();
        let json = core::str::from_utf8(&bytes[..n]).unwrap();
        assert!(!json.contains("password"));
        assert!(!json.contains("secret-passphrase"));
        let ota = ota_control::Control::new();
        ota.healthy();
        c.set(|s| {
            s.busy = false;
            s.operation = u32::MAX;
        });
        assert!(!c.admit(Request::Forget, &ota, 0));
        assert_eq!(c.status().operation, u32::MAX);
        c.set(|s| {
            s.operation = 0;
            s.mode = Mode::Error;
        });
        assert!(!c.admit(Request::Forget, &ota, 0));
    }

    #[test]
    fn admission_is_serial_and_never_marks_credentials_durable() {
        let c = Control::new();
        let ota = ota_control::Control::new();
        c.set(|s| s.busy = false);
        assert!(!c.admit(Request::Forget, &ota, 0));
        ota.healthy();
        assert!(c.admit(Request::Forget, &ota, 0));
        assert_eq!(c.status().operation, 1);
        assert!(!c.admit(Request::Forget, &ota, 0));
        assert!(!c.status().saved);
        c.requests.pop_front();
        c.set(|s| s.busy = false);
        assert!(ota.authorize(0));
        assert!(!c.admit(Request::Forget, &ota, 0));
    }
}
