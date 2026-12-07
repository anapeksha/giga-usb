# Local cyw43 0.7.0 patch

## Provenance and scope

Copied from the crates.io `cyw43` 0.7.0 registry package. Its registry VCS metadata
identifies embassy-rs/embassy commit
`50c6aac5b9b3b0af18f5a7d61725cc8e4d1f7acb`, path `cyw43`.
The package remains licensed `MIT OR Apache-2.0`; existing license declarations
and source notices are preserved.

Upstream already has the corresponding SDIO actual-length fix:
https://github.com/embassy-rs/embassy/commit/a52524892bb7dd6128952a38c046dadcb952c7e3

This minimal vendored patch keeps the project's 0.7.0 dependency baseline while
correcting CMD53 read/write splitting: `size_of_val` on `Aligned<A4, [u8]>`
includes alignment padding, whereas `buf.len()` is the actual transfer length.
Both partition calculations, raw block slice counts and size logging use the
actual length. Write failure messages also identify writes correctly. No new
runtime dependencies are added.

## Local station-to-AP security reset

Separately from the upstream-derived SDIO correction, `src/control.rs` contains
an application-requested local mode-transition fix. The supplicant ordering now
matches merged Embassy PR #7705: after bringing Wi-Fi down, `start_ap` disables
`bsscfg:sup_wpa` for index 0 before disabling APSTA and bringing Wi-Fi up again.
The previous local ordering issued this iovar after APSTA was disabled; the GIGA
radio returned status -7 and the runner panicked during bootstrap startup.
Before enabling AP mode, the local reset also clears MFP to `MFP_NONE` and sets
station WPA authentication to `WPA_AUTH_DISABLED`.
`leave()` alone only sends Disassoc and does not clear those settings. AP BSS
WPA authentication is then explicitly set for both open (`0`) and WPA2 (`0x0084`)
APs, rather than leaving an open AP dependent on previous station settings.
The supplicant-disable and WPA-disable commands reuse the existing open-join
operations; MFP uses the existing join iovar and `MFP_NONE` constant.

The station-only `secure_network` atomic and runner link semantics are unchanged;
this fix does not make station link events represent AP availability. It does not
add rollback or cancellation guarantees to multi-command mode transitions.
Development bootstrap startup on the GIGA now reaches setup AP availability and
application confirmation. Physical secured-station-to-AP fallback, client
association, DHCP delivery and HTTP validation remain unqualified.

## Local Wi-Fi log payload redaction

A separate local security fix replaces raw iovar values, IOCTL request/response
buffers, SDPCM receive/transmit dumps, Ethernet/BDC payload snippets and Wi-Fi
event payloads with metadata (names, commands, interfaces and lengths). Secured
join and AP setup pass passwords or key material through these buffers; filtering
only the named credential commands would leave generic transport dumps and
possible echoed responses exposed. The optional `firmware-logs` console also
reports line lengths only, because firmware text cannot be assumed secret-free.
This applies regardless of host log level or `log`/`defmt` backend. MAC addresses,
protocol headers, status/register diagnostics and unrelated Bluetooth HCI logging
remain unchanged. Payloads still reach the radio; this is log redaction, not
credential erasure or encryption, and it cannot retract previously collected logs.
No upstream provenance is claimed for this local fix.

The existing mocked control command-sequence tests remain the behavior regression;
no source-string assertion or global test logger is added. Native default/`log`
tests and Thumb `defmt` compilation check software behavior/buildability, not
physical provisioning or an exhaustive runtime audit of radio firmware.

## Local oversized receive-frame rejection

`src/runner.rs` rejects data-channel BDC payloads larger than the channel MTU
(1514 bytes) before borrowing a receive buffer. SDPCM framing and BDC optional
header removal still run first; the limit applies to the resulting Ethernet
frame, not the transport headers. Oversized frames are dropped whole, not
truncated. The warning reports only length and preserves payload log redaction.
No upstream provenance is claimed for this local fix.

The runner regression calls the actual `Runner::rx` with constructed SDPCM/BDC
frames and a bus mock that panics on any hardware access. It checks rejection of
1515-, 1516- and 2000-byte payloads with and without BDC optional headers, no
published rejected packets, all four receive slots remaining usable, exact valid
payload delivery including the 1514-byte boundary, and rejection while full.
Without the guard it reproduces the slice panic (1515 against 1514); with the guard
all six native vendor tests pass in default and `log` modes using the manifest
commands below. These are native software regressions, not OTA startup or radio
hardware validation.

## Host regression tests

`src/sdio_tests.rs` invokes the real private `cmd53_read` and `cmd53_write`
functions through a mock `SdioBusCyw43`. Each direction covers every length
`0..=2048`, checking command count/order, direction, function, block/byte mode,
incrementing addresses, encoded counts and actual bus slice lengths. Reads check
patterned data and prefix/suffix guards; writes check exact bytes and unchanged
source storage. Futures must complete on a single poll with a core noop waker.

`src/control.rs` tests drive actual `Control::join`, `leave`, `start_ap_open` and
`start_ap_wpa2` futures through a mocked `IoctlState` consumer. They capture and
acknowledge IOCTL buffers, cancel each secured join after SetSsid (without
fabricating association events), and check the exact AP command sequence and
bytes through BSS-up. WPA2 and WPA3 station attempts cover open fallback; a WPA3
attempt also covers WPA2 AP authentication and passphrase setup. These verify
host command construction/order, not successful station association or radio state.

An additional regression drops the actual join future with SetSsid consumed but
not acknowledged, then reuses the same Control for explicit leave and open AP.
It injects late responses after cancellation, while Disassoc is Pending, and
while Disassoc is Sent; only the matching Disassoc response completes leave.
The runner's existing ID/status response handling is extracted unchanged into
`complete_ioctl_response` so these injections exercise production filtering,
not a test copy. The test supplies wire IDs (41/42); it does not exercise bus
framing or transmission/ID allocation. Both WPA2 and WPA3 attempts check exact
open-AP commands through BSS-up. No concrete stale-ID bug was found or fixed.
Unsolicited late association/link events have no IOCTL ID and are not covered;
this is not a full radio lifecycle or physical fallback guarantee.

The expanded suite passes all five native tests with default features and with
`log`; the Thumb `defmt` library check also passes (existing unused cortex-m and
cortex-m-rt dependency warnings remain).

`no_main` is disabled only for tests. Dev-only `embassy-time/std`,
`embassy-time/generic-queue-8` and `critical-section/std` support native linking
and polling real timer-using control futures with a non-Embassy waker; runtime
features are unchanged. No dependencies were added.

Validation on aarch64 macOS:

```sh
cargo test --manifest-path vendor/cyw43/Cargo.toml --target aarch64-apple-darwin --lib
# Also passed separately with --features log and --features defmt.
```

The parent workspace must exclude this crate (parent integration is outside this
patch). For local validation before that exclusion existed, an empty `[workspace]`
was temporarily added to this manifest and removed afterward. Both tests were
first run against the original length calculations: both failed at length 61
with a 64-byte slice-bounds panic. After applying the fix, both tests passed.
These are host mock tests, not hardware, AP/HTTP or SDIO electrical validation.

For the added AP-transition regressions, all four native tests passed with default
features and separately with `log`. Thumb library checks passed with default
features and separately with `defmt`. Native `defmt` tests compile but cannot link
these newly exercised control paths without a host defmt logger/panic backend
(unresolved `_defmt_*` symbols); the earlier SDIO-only result above does not imply
that this expanded test suite passes native `defmt`. No backend or dependency was
added solely to bypass that limitation.

Registry-only `.cargo-ok`, `.cargo_vcs_info.json`, `Cargo.toml.orig` and the
library's copied/generated `Cargo.lock` are omitted. Provenance is retained above;
the integrating application's lockfile controls dependency resolution.
