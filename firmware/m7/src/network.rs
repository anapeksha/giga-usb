//! M7 owns Wi-Fi SDIO and every DMA buffer in AXI SRAM, never M4 SRAM.

use core::{fmt::Write, net::Ipv4Addr};
use cyw43::State;
use embassy_executor::Spawner;
use embassy_futures::join::{join, join3};
use embassy_net::{Config, ConfigV4, Ipv4Cidr, Stack, StackResources, StaticConfigV4};
use embassy_stm32::{
    Peri, bind_interrupts,
    gpio::{Level, Output, Speed},
    peripherals,
    sdmmc::{self, Sdmmc, sdio::SerialDataInterface},
    time::Hertz,
};
use embassy_time::{Delay, Duration, Instant, Timer, with_timeout};
use giga_r1::wifi::Wifi;
use leasehund::{DhcpConfigBuilder, DhcpServer};
use shared::{
    logging,
    usb::types::{HostCommand, NetworkInfo},
};

use crate::http;
use m7::{
    ap_driver::{ApDriver, Link, Mode as LinkMode},
    network_bus::Bus,
    wifi_control::{Mode, Request, WriteOutcome},
    wifi_credentials::Credentials,
    wifi_lifecycle::{
        AP_MS, Budget, CONFIRM_MS, StationRadio, StationResult, ap_ready, connect_station,
    },
};
use static_cell::StaticCell;

bind_interrupts!(struct Irqs { SDMMC1 => sdmmc::InterruptHandler<peripherals::SDMMC1>; });
static RADIO: StaticCell<State> = StaticCell::new();
static LINK: StaticCell<Link> = StaticCell::new();
static RESOURCES: StaticCell<StackResources<8>> = StaticCell::new();

pub struct Pins {
    pub sdmmc: Peri<'static, peripherals::SDMMC1>,
    pub clock: Peri<'static, peripherals::PC12>,
    pub command: Peri<'static, peripherals::PD2>,
    pub d0: Peri<'static, peripherals::PC8>,
    pub d1: Peri<'static, peripherals::PC9>,
    pub d2: Peri<'static, peripherals::PC10>,
    pub d3: Peri<'static, peripherals::PC11>,
    pub power: Peri<'static, peripherals::PB10>,
}

/// One radio controller owner; runner, stack and services remain concurrent.
#[embassy_executor::task]
pub async fn run(
    pins: Pins,
    bus: &'static Bus,
    spawner: Spawner,
    assets: &'static crate::assets::Assets,
    startup: Budget,
) {
    let mut sdmmc = Sdmmc::new_4bit(
        pins.sdmmc,
        Irqs,
        pins.clock,
        pins.command,
        pins.d0,
        pins.d1,
        pins.d2,
        pins.d3,
        Default::default(),
    );
    let wifi = Wifi::new(Output::new(pins.power, Level::Low, Speed::Low)).unwrap();
    let mut delay = Delay;
    let sdmmc = &mut sdmmc;
    let mut parts = match with_timeout(
        allowance(startup, 2_000, AP_MS + CONFIRM_MS),
        wifi.start_async_with(RADIO.init(State::new()), &mut delay, move || {
            SerialDataInterface::new(sdmmc, Hertz::khz(400))
        }),
    )
    .await
    {
        Ok(Ok(parts)) => parts,
        _ => {
            assets.wifi.network(
                Mode::Error,
                None,
                None,
                "radio state uncertain; reset required",
            );
            assets.wifi.set(|s| s.busy = false);
            logging::error!("Wi-Fi SDIO startup failed; USB diagnostics remain available");
            report_network(
                bus,
                &[0; 6],
                "error",
                None,
                Some("Wi-Fi SDIO startup failed"),
            );
            return;
        }
    };
    let runner = parts.take_runner().unwrap();
    let services = async {
        if with_timeout(
            allowance(startup, 4_000, AP_MS + CONFIRM_MS),
            parts.initialize(),
        )
        .await
        .is_err()
        {
            assets.wifi.network(
                Mode::Error,
                None,
                None,
                "radio state uncertain; reset required",
            );
            assets.wifi.set(|s| s.busy = false);
            report_network(
                bus,
                &[0; 6],
                "error",
                None,
                Some("radio initialization timed out"),
            );
            return;
        }
        let Ok(mac) = with_timeout(
            allowance(startup, 1_000, AP_MS + CONFIRM_MS),
            parts.control.address(),
        )
        .await
        else {
            assets.wifi.network(
                Mode::Error,
                None,
                None,
                "radio state uncertain; reset required",
            );
            assets.wifi.set(|s| s.busy = false);
            return;
        };

        let link = LINK.init(Link::new());
        let config = Config::dhcpv4(Default::default());
        // Fixed seed for TCP sequence/port selection; not security-grade randomness.
        let (stack, mut net) = embassy_net::new(
            ApDriver(parts.device, link),
            config,
            RESOURCES.init(StackResources::new()),
            0x4749_4741_5553_4201,
        );
        let _ = bus.command(HostCommand::Status);
        for _ in 0..3 {
            spawner.spawn(http::serve(stack, bus, assets).unwrap());
        }
        join3(
            net.run(),
            dhcp(stack, bus, assets),
            manage(&mut parts.control, link, stack, bus, assets, mac, startup),
        )
        .await;
    };
    join(runner.run(), services).await;
}

fn allowance(budget: Budget, cap: u64, reserve: u64) -> Duration {
    Duration::from_millis(budget.allowance(Instant::now().as_millis(), cap, reserve))
}

async fn station(
    control: &mut cyw43::Control<'_>,
    link: &Link,
    stack: Stack<'_>,
    c: &Credentials,
    budget: Budget,
) -> StationResult {
    connect_station(
        &mut StationAdapter {
            control,
            link,
            stack,
            credentials: c,
        },
        budget,
        || Instant::now().as_millis(),
    )
    .await
}

struct StationAdapter<'a, 'radio, 'net> {
    control: &'a mut cyw43::Control<'radio>,
    link: &'a Link,
    stack: Stack<'net>,
    credentials: &'a Credentials,
}

impl StationRadio for StationAdapter<'_, '_, '_> {
    fn start_fresh(&mut self) {
        self.link.set(LinkMode::Down);
        self.stack.set_config_v4(ConfigV4::Dhcp(Default::default()));
        self.link.set(LinkMode::Station);
    }

    async fn join(&mut self, allowance_ms: u64) -> bool {
        let c = self.credentials;
        let options = if c.password.is_empty() {
            cyw43::JoinOptions::new_open()
        } else {
            cyw43::JoinOptions::new(c.password.as_bytes())
        };
        matches!(
            with_timeout(
                Duration::from_millis(allowance_ms),
                self.control.join(&c.ssid, options)
            )
            .await,
            Ok(Ok(()))
        )
    }

    async fn configure(&mut self, allowance_ms: u64) -> bool {
        with_timeout(Duration::from_millis(allowance_ms), async {
            loop {
                if self.stack.is_link_up() && self.stack.config_v4().is_some() {
                    break;
                }
                Timer::after_millis(20).await;
            }
        })
        .await
        .is_ok()
    }

    fn link_down(&mut self) {
        self.link.set(LinkMode::Down);
    }

    async fn leave(&mut self, allowance_ms: u64) -> bool {
        with_timeout(Duration::from_millis(allowance_ms), self.control.leave())
            .await
            .is_ok()
    }
}

async fn setup(
    control: &mut cyw43::Control<'_>,
    link: &Link,
    stack: Stack<'_>,
    budget: Budget,
) -> Result<(), ()> {
    link.set(LinkMode::Down);
    let completed = with_timeout(
        allowance(budget, AP_MS, CONFIRM_MS),
        control.start_ap_open("GigaUSB", 6),
    )
    .await
    .is_ok();
    if !ap_ready(completed, budget, Instant::now().as_millis()) {
        return Err(());
    }
    stack.set_config_v4(ConfigV4::Static(StaticConfigV4 {
        address: Ipv4Cidr::new(Ipv4Addr::new(192, 168, 4, 1), 24),
        gateway: None,
        dns_servers: heapless::Vec::new(),
    }));
    link.set(LinkMode::AccessPoint);
    Ok(())
}

#[inline(never)]
fn publish(
    bus: &Bus,
    assets: &crate::assets::Assets,
    mac: &[u8; 6],
    mode: Mode,
    ssid: Option<&str>,
    ip: Option<Ipv4Addr>,
    message: &'static str,
) {
    assets.wifi.network(mode, ssid, ip, message);
    if mode == Mode::Station && ip.is_some() {
        bus.dhcp_started();
    } else if mode != Mode::Setup {
        bus.dhcp_stopped();
    }
    let name = match mode {
        Mode::Setup => "setup",
        Mode::Station => "station",
        Mode::Connecting => "connecting",
        Mode::Error => "error",
    };
    report_network(
        bus,
        mac,
        name,
        ip,
        if mode == Mode::Error {
            Some(message)
        } else {
            None
        },
    );
}

async fn persist(assets: &crate::assets::Assets, value: Option<Credentials>) -> WriteOutcome {
    if !assets.wifi.status().storage_ready || assets.wifi.writes.push_back(value).is_err() {
        return WriteOutcome::Unchanged;
    }
    // The actor owns this request even if its caller's transport disappears.
    loop {
        if let Some(success) = assets.wifi.completed.pop_front() {
            return success;
        }
        Timer::after_millis(10).await;
    }
}

async fn manage(
    control: &mut cyw43::Control<'_>,
    link: &Link,
    stack: Stack<'_>,
    bus: &Bus,
    assets: &crate::assets::Assets,
    mac: [u8; 6],
    startup: Budget,
) {
    let mut active = None;
    let mut fault = false;
    if let Some(c) = assets
        .wifi
        .saved()
        .filter(|_| startup.station_allowed(Instant::now().as_millis()))
    {
        publish(
            bus,
            assets,
            &mac,
            Mode::Connecting,
            Some(&c.ssid),
            None,
            "connecting to saved network",
        );
        match station(control, link, stack, &c, startup).await {
            StationResult::Connected => active = Some(c),
            StationResult::Fallback => {}
            StationResult::Fault => fault = true,
        }
    }
    if !fault && active.is_none() {
        fault = setup(control, link, stack, startup).await.is_err();
    }
    if fault {
        link.set(LinkMode::Down);
        publish(
            bus,
            assets,
            &mac,
            Mode::Error,
            None,
            None,
            "radio state uncertain; reset required",
        );
    } else if let Some(c) = &active {
        publish(
            bus,
            assets,
            &mac,
            Mode::Station,
            Some(&c.ssid),
            stack.config_v4().map(|v| v.address.address()),
            "connected to saved network",
        );
    } else {
        publish(
            bus,
            assets,
            &mac,
            Mode::Setup,
            Some("GigaUSB"),
            Some(Ipv4Addr::new(192, 168, 4, 1)),
            "setup AP ready",
        );
    }
    assets.wifi.set(|s| s.busy = false);
    let mut lost_since = None;
    loop {
        Timer::after_millis(50).await;
        if fault {
            continue;
        }
        let request = assets.wifi.requests.pop_front();
        let lost = active.is_some() && (!stack.is_link_up() || stack.config_v4().is_none());
        if lost {
            bus.dhcp_stopped();
            assets.wifi.network(
                Mode::Connecting,
                active.as_ref().map(|c| c.ssid.as_str()),
                None,
                "station connection lost",
            );
            let since = *lost_since.get_or_insert(Instant::now());
            if request.is_none() && since.elapsed() < Duration::from_millis(500) {
                continue;
            }
        } else {
            lost_since = None;
        }
        if request.is_none() && !lost {
            if let Some(c) = &active {
                let ip = stack.config_v4().map(|v| v.address.address());
                if assets.wifi.current_ip() != ip {
                    publish(
                        bus,
                        assets,
                        &mac,
                        Mode::Station,
                        Some(&c.ssid),
                        ip,
                        "station address updated",
                    );
                }
            }
            continue;
        }
        assets.wifi.set(|s| s.busy = true);
        // Give the accepting HTTP worker a chance to send 202, not a guarantee.
        if request.is_some() {
            Timer::after_millis(250).await;
        }
        let budget = Budget::new(Instant::now().as_millis());
        let was_ap = assets.wifi.status().mode == Mode::Setup;
        publish(
            bus,
            assets,
            &mac,
            Mode::Connecting,
            None,
            None,
            "changing Wi-Fi connection",
        );
        bus.dhcp_stopped();
        link.set(LinkMode::Down);
        // Let permanent HTTP workers and stack observe link-down before reconfiguring.
        Timer::after_millis(30).await;
        let clean = if was_ap {
            with_timeout(Duration::from_secs(1), control.close_ap())
                .await
                .is_ok()
        } else {
            with_timeout(Duration::from_secs(1), control.leave())
                .await
                .is_ok()
        };
        if !clean {
            fault = true;
        }
        let message = "connection failed; saved record unchanged";
        let (candidate, save, forget) = match request {
            Some(Request::Connect(c)) => (Some(c), true, false),
            Some(Request::Forget) => (None, false, true),
            None => (active.clone(), false, false),
        };
        active = None;
        if !fault && let Some(c) = candidate {
            publish(
                bus,
                assets,
                &mac,
                Mode::Connecting,
                Some(&c.ssid),
                None,
                "joining; waiting for DHCP",
            );
            match station(control, link, stack, &c, budget).await {
                StationResult::Connected => {
                    publish(
                        bus,
                        assets,
                        &mac,
                        Mode::Station,
                        Some(&c.ssid),
                        stack.config_v4().map(|v| v.address.address()),
                        "station connected",
                    );

                    active = Some(c);
                }
                StationResult::Fallback => {}
                StationResult::Fault => fault = true,
            }
        }
        if !fault && active.is_none() {
            if setup(control, link, stack, budget).await.is_err() {
                fault = true;
            } else {
                publish(
                    bus,
                    assets,
                    &mac,
                    Mode::Setup,
                    Some("GigaUSB"),
                    Some(Ipv4Addr::new(192, 168, 4, 1)),
                    message,
                );
            }
        }
        if !fault && (forget || (save && active.is_some())) {
            // Allow the AP DHCP server to establish readiness before persistence.
            Timer::after_millis(50).await;
            let outcome = persist(assets, active.clone()).await;
            assets.wifi.write_finished(outcome, forget);
        }
        if fault {
            link.set(LinkMode::Down);
            publish(
                bus,
                assets,
                &mac,
                Mode::Error,
                None,
                None,
                "radio state uncertain; reset required",
            );
        }
        lost_since = None;
        assets.wifi.set(|s| s.busy = false);
    }
}

#[inline(never)]
fn report_network(bus: &Bus, mac: &[u8; 6], mode: &str, ip: Option<Ipv4Addr>, error: Option<&str>) {
    let mut mode_text = heapless::String::new();
    let _ = mode_text.push_str(mode);
    let ip = ip.map(|address| {
        let mut text = heapless::String::new();
        let _ = write!(text, "{}", address);
        text
    });
    let error = error.map(|message| {
        let mut text = heapless::String::new();
        let _ = text.push_str(message);
        text
    });
    bus.set_network(NetworkInfo {
        mode: mode_text,
        mac: *mac,
        ip,
        error,
    });
}

async fn dhcp(stack: Stack<'_>, bus: &Bus, assets: &crate::assets::Assets) {
    let ip = Ipv4Addr::new(192, 168, 4, 1);
    let config = DhcpConfigBuilder::<1>::new()
        .server_ip(ip)
        .subnet_mask(Ipv4Addr::new(255, 255, 255, 0))
        .router(ip)
        .ip_pool(
            Ipv4Addr::new(192, 168, 4, 100),
            Ipv4Addr::new(192, 168, 4, 131),
        )
        .lease_time(3600)
        .build();
    loop {
        while assets.wifi.status().mode != Mode::Setup {
            Timer::after_millis(20).await;
        }
        let mut server: DhcpServer<32, 1> = DhcpServer::with_config(config.clone());
        bus.dhcp_started();
        let changed = async {
            while assets.wifi.status().mode == Mode::Setup {
                Timer::after_millis(20).await;
            }
        };
        embassy_futures::select::select(server.run_with_callback(stack, |_| {}), changed).await;
    }
}
