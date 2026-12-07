# GigaUSB engineering guide

## Purpose

GigaUSB is a bare-metal Rust USB host and diagnostic tool for the Arduino GIGA
R1 WiFi (STM32H747XI). Build the host controller driver and USB protocol stack
here. Do not replace them with an existing USB host stack.

Capture means observing traffic initiated by this board. This hardware and
firmware cannot passively sniff the link between two external USB devices.
Do not describe completed host transactions as wire-level packet capture:
handshakes, CRCs, bus timing and arbitrary external traffic are not captured.

## Workspace and ownership

- Keep one four-member Cargo workspace: `firmware/m7`, `firmware/m4`,
  `firmware/shared` and `firmware/loader` (package `loader`).
  The standalone external loader is the explicit tooling exception; its unsafe
  boundary stays isolated and does not relax either application's unsafe forbid.
  Default builds refuse Write, SectorErase and MassErase. The tooling-only
  `programming` feature enables scoped Write/SectorErase qualification; MassErase
  always refuses. It does not add an application feature or authorize arbitrary
  writes. Full programming remains unqualified; see the external-loader
  section below for partial evidence and the blocked full backup. Build/test both
  loader modes separately; no hardware access is part of software checks.
- M7 owns USB-A host control, scheduling, capture, Wi-Fi, HTTP and OTA staging.
  Its additional `bootloader` binary owns reset-time swap/authentication and the
  first 128-KiB internal sector; it is a binary in M7, not a workspace member.
- M4 owns descriptor/HID processing and USB-C composite CDC/boot-HID output.
  Active proxy forwarding is opt-in and disabled at boot; never enable it as a
  side effect of Start, reconnect, status refresh, or snapshot replay.
- Shared contains only protocol, IPC, logging and Wi-Fi contracts, USB types,
  and shared HAL metadata. Its only feature is `defmt`; there are no `m7`/`m4`
  selectors.
- M7's native-testable library owns `firmware/m7/src/{status,network_bus,ipc_delivery}.rs`
  and `firmware/m7/src/usb/{host,host_logic,host_storage,storage}.rs`.
  `firmware/m7/src/boot.rs` owns M7-specific boot coordination and M4 validation.
- M4's native-testable library owns `firmware/m4/src/ui_bus.rs` and
  `firmware/m4/src/usb/{processor,hid}.rs`;
  `firmware/m4/src/boot.rs` owns M4-specific boot adoption.
- M7 owns USB_OTG_HS with its internal full-speed PHY, PB14/PB15, PA15 VBUS,
  SDMMC1, PB10, PC8–PC12/PD2, RGB LED PI12/PJ13/PE3 and TIM2.
- M7 also exclusively owns external-flash GPIO SPI routing PD11/PD12/PE2/PF6/
  PF10/PG6. Do not initialize QUADSPI concurrently. The OTA branch adds a bounded,
  cooperative NOR writer owned by its dedicated update task; asset reads use the
  same exclusive owner. Do not substitute unbounded BSP QSPI transfers or wrap
  them in an ineffective async timeout.
- M4 owns USB_OTG_FS, PA11/PA12 and TIM5. Never access one controller from both cores.
- Embassy provides cooperative executors, timers, HAL support and USB device
  transport. `giga-r1` provides board Wi-Fi support, IPC queues and MPU setup.
- Both applications forbid unsafe code. M7 uses safe typed PAC access rather
  than raw MMIO. Keep peripheral ownership explicit; do not move core-specific
  hardware access into shared.
- The isolated `firmware/m7/src/bootloader` reset binary has a reviewed unsafe
  boundary for RAM relocation, internal flashword writes and the application
  handoff. Neither application's unsafe-code prohibition is relaxed.
- Shared HAL metadata remains genuinely shared. Preserve its required linker
  attributes and the shared-memory reservations.

## Builds and tooling

Use stable Rust and `thumbv7em-none-eabihf`. Build/check each core separately;
Cargo cannot unify the CM7 and CM4 HAL chip features. Never use `--workspace`
or `--all-features` for firmware builds. Keep hardware dependencies behind safe
ownership boundaries; shared has no core-selector features.
`defmt` is the only optional application behavior. Logging is centralized in
`shared::logging` and calls a no-op when disabled.

Build the web bundle and separate `dist/dashboard.qspi.bin` container for deployment;
M7 no longer embeds `dist/index.html.gz`. UI-only changes need external asset
updates, not an M7 rebuild. See External dashboard provisioning below for the
format, preparation tool and verification requirements. Do not assume external
ranges are free. Future destructive updates require a verified full backup and
allocation approval, or explicit informed authorization to discard existing data,
and always require a validated part-specific loader. The user explicitly authorized
erasing existing board flash data and reflashing for the current 2026-11-22
operation; that one-time authorization supersedes its earlier preservation gate,
not loader validation or verification, and does not authorize future erases.
Installing M7 without valid assets serves a small 503 notice, not the dashboard.
Production firmware uses release builds; debug firmware can exceed flash capacity.
Preserve the single-file gzip build and serve it as HTML with
`Content-Encoding: gzip`, no-cache and ETag/conditional 304 support. JSON/SSE stay
uncompressed. The complete pinned offline USB registry lives in `web/src/lib`;
its BSD notices are in root `USB-IDS-LICENSE.txt`. Preserve original source bytes,
provenance, scoped lookup and license notices when updating. No runtime Internet registry fetch is permitted.

```sh
(cd web && npm ci && npm run check)
cargo fmt --all -- --check
cargo test -p loader --target aarch64-apple-darwin --locked
cargo clippy -p loader --target aarch64-apple-darwin --all-targets --locked -- -D warnings
cargo clippy -p loader --target thumbv7em-none-eabihf --release --locked -- -D warnings
cargo build -p loader --target thumbv7em-none-eabihf --release --locked
cargo clippy -p m7 --release --features defmt --locked -- -D warnings
cargo clippy -p m4 --release --features defmt --locked -- -D warnings
cargo test -p shared --target aarch64-apple-darwin --lib --locked
cargo test -p m7 --target aarch64-apple-darwin --lib --locked
cargo test -p m4 --target aarch64-apple-darwin --lib --locked
cargo build -p m4 --release --features defmt --locked
cargo build -p m7 --release --features defmt --locked
```

The loader's package-only `build.rs` applies its linker script only to its Thumb
binary; native binary tests exclude hardware and native builds use a no-op main.
For the `.stldr` ELF copy command and limits, see the
[external loader qualification section](#external-loader-qualification-candidate). Check both default and `--features programming` loader
builds; neither software checks nor the single page-crossing write establish a
qualified complete HEX programming procedure.

The host test target above is for Apple silicon; use the actual host target on
other machines. Keep the lockfiles reproducible. Also check logging-disabled
firmware when changing dependencies or the logging facade. M7 uses package-only
release `opt-level = "s"` to retain flash headroom with station support; dependencies
retain normal release optimization. Reinspect compiled frames, RAM/flash bounds
and timing when changing optimization. Size optimization is not hardware timing
qualification.

Zed uses its managed rust-analyzer. Package-specific compiler checks are required;
full HAL semantic analysis still has a Cargo workspace metadata feature-unification
limitation. Do not hide diagnostics or silently split the workspace. Keep only
the cargo-embed server task; CodeLLDB attaches to its GDB endpoint. Cargo-embed
is a GDB server, not a DAP server.

### External dashboard provisioning

- Allocation: external `0xF00000..0x1000000` on the measured 16-MiB JEDEC
  `1f8901` device. This format is not proof that the range is free. Internal
  firmware/RAM layouts are unchanged.
- Container: 32-byte header, ASCII `GIGAUI01` at bytes 0–7, little-endian gzip
  length at 8–11 (18 through 1 MiB minus 32), CRC-32/ISO-HDLC of the exact gzip
  at 12–15, zero reserved bytes at 16–31. Payload follows, padded with `0xFF`
  to sectors. CRC detects corruption, not authenticity; verify signed releases
  with an independently trusted key.
- M7 validates identity, bounds, reserved bytes, gzip magic and full CRC within a
  five-second cooperative startup budget. The safe GPIO SPI reader uses mode 0,
  `0x03` reads and `0x9F` identity only; IO2/IO3 stay high. Commands read at most
  16 bytes and deselect before yielding. HTTP buffers 256 bytes and releases the
  asset mutex before network writes. Do not initialize QUADSPI concurrently or
  substitute unbounded BSP transfers. Real throughput remains hardware-unverified.
- From `web/`, Node 24 offline preparation is
  `node src/asset-image.ts prepare ../dist/index.html.gz ../target/dashboard-approved.bin /absolute/path/to/external-backup.bin RECORDED_SHA256`.
  It checks a full 16-MiB backup's size/hash and touched sectors; append
  `replace-dashboard` only for an existing valid dashboard. It rejects arbitrary
  occupied data and creates output exclusively. It never accesses hardware or
  proves backup freshness. One-time erase authorization does not change that
  tool's checks; use only a separately validated destructive provisioning path.
- Normally take two independent full external reads, compare bytes, record
  JEDEC/SFDP and SHA-256, and keep two verified copies outside the repository.
  Confirm allocation before preparing an image. Explicit permission to discard
  data may waive preservation, but is not proof an erase/program path is safe.
- Identify/release the probe owner. Use a reviewed loader for the actual part and
  routing with bounded operations; never invent a Cube loader name. Routine
  updates erase/program only the image's 4-KiB-aligned range at `0xF00000`, with
  the header last. Compare fresh sectors against the backup before writing and
  keep a restore plan. A wider erase needs explicit authorization. Do not change
  option bytes or the development Mac's Wi-Fi.
- Read back exact programmed bytes and SHA-256; for preservation updates compare
  the entire external chip outside the changed range with the backup. Install
  matching M4 then M7, verify and system-reset. Separately validate HTTP
  length/gzip/ETag/304, downloaded bytes, browser rendering, missing/corrupt assets,
  cancellation, slow/concurrent clients and USB/AP coexistence. Startup and
  software tests do not establish these hardware results. Authorization alone
  is not evidence that provisioning or any hardware check completed.

### Intel HEX bootstrap

The Node installer and its CLI/build path have been removed. `web/src/ota/hex.ts`,
`build.ts` and `local.ts` generate offline artifacts only, with no board access.
`build.ts bootstrap` emits `bootstrap.hex` and `BOOTSTRAP-WARNING.txt`; the local
test builder emits `giga-usb-ota-bootstrap-test.hex`.

HEX maps the 128-KiB FF-padded bootloader at `0x08000000`, the `0x1E0000`-byte
padded ACTIVE at `0x08020000`, factory journal at `0x90200000`, allocation record
at `0x90202000`, signed manifest at `0x90220000` and dashboard A at `0x90F00000`.
External addresses are `0x90000000 + NOR offset`. No validated compatible external
loader is supplied: an actual-part- and board-routing-specific compatible loader
and reviewed procedure must be validated separately. No safe flashing command is
provided. HEX does not initialize QSPI, check allocations, take/preserve backups,
define erase policy or guarantee header-last writes. Unrepresented bytes are not
implicitly erased; scratch, metadata B and dashboard B are not populated.
Independently authenticate artifacts, establish allocation consent and backups,
and verify readback. First provisioning is not power-fail-safe; retain SWD recovery.
Do not mass erase or change option/protection/OTP/security settings.

### External loader qualification candidate

`firmware/loader/` is the standalone `loader` workspace
package. Its unsafe hardware boundary is isolated from the applications, which
continue to forbid unsafe code. From the repository root (native target below
is for Apple silicon; use `x86_64-unknown-linux-gnu` on Linux):

```sh
cargo test -p loader --target aarch64-apple-darwin --locked
cargo clippy -p loader --target aarch64-apple-darwin --all-targets --locked -- -D warnings
cargo clippy -p loader --target thumbv7em-none-eabihf --release --locked -- -D warnings
cargo build -p loader --target thumbv7em-none-eabihf --release --locked
cp target/thumbv7em-none-eabihf/release/loader target/GIGA_AT25_READONLY_UNQUALIFIED.stldr
```

The package build script supplies loader-only linker flags on the Thumb target;
native binary tests exclude all hardware code and native builds have a no-op
entry point. The `.stldr` copy retains the ELF's symbols and load segments; do
not use a raw objcopy binary. Record `rustc -Vv` for reproducibility; stable is
a moving toolchain. These commands do not access hardware. Read-only board
qualification passed on 2026-11-26 with CubeProgrammer 2.24.0. Default builds
still refuse Write, SectorErase and MassErase. A separately opted-in `programming`
build exists for controlled qualification; it is not yet qualified for the complete
bootstrap HEX.

ABI provenance:

- Official [ST memory loaders](https://github.com/STMicroelectronics/stm32-memory-loaders/tree/c5e1ecba29d9a93cec5fbb76ff4bae8e46bea042),
  commit `c5e1ecba29d9a93cec5fbb76ff4bae8e46bea042`: H747I-DISCO
  `MT25TL01G` loader `Dev_Inf.h`, `Dev_Inf.c` and `Loader_Src.c` establish
  metadata layout and callback conventions. Native/linker checks enforce the
  200-byte metadata; `StorageInfo` is retained in `.Dev_Info`, with `Device_Info`
  as an alias. No ST implementation is copied.
- Official installed CubeProgrammer **2.24.0** SPI example
  `bin/ExternalLoader/M25P64_STM3210E-EVAL.stldr`, SHA-256
  `330444f0914f771397daf2f5a7aa1237a871cbe782a0bbefdeb6d1001a86249d`:
  DWARF identifies `int Read(uint32_t Address, uint32_t Size, uint8_t *buffer)`
  at `Sources/Loader_Files/Loader_Src.c:37`. Disassembly passes those arguments
  to SPI command `03`, decrements Size per byte stored, and returns 1 on success.
  This confirms the existing Rust Read signature and byte units.

**Tool allocation evidence is specific to the observed Cube run, not an API
contract.** The guarded candidate completed Init with the required JEDEC/status
checks. A subsequent 256-byte Read supplied output `0x24000E80` and MSP
`0x24000E50` with the first load at `0x24000004`, length `0xA50`; the former fixed
buffer arena rejected it. Read now requires output at least `__loader_code_end +
0x400`, a nonempty range ending at or below `0x24070000`, and sampled in-callback
MSP aligned to eight bytes, at least `__loader_code_end + 0x100` and at most
`output - 32`. Checked arithmetic rejects overflow. The linker derives
`__loader_code_end` from the first loaded segment, including a file-backed tail,
before `.Dev_Info`; the observed tool does not load that separate metadata segment.
A later CubeProgrammer 2.24 run with loaded end `0x24000B90` supplied output
`0x24000FC0`, entry MSP `0x24000F8C` and in-callback MSP `0x24000F54`, failing
only eight-byte alignment. Measured entry MSP is loaded end plus `0x3FC`.
The ELF-loaded tail aligns to eight bytes then appends a zero word, with a linker
assertion that loaded end is four modulo eight. This preserves the runtime
alignment check and aligns entry MSP for that measured placement, not a universal
tool allocation contract. The padded build subsequently passed board reads.
Read diagnostics retain address, length, output and sampled MSP. Allocation must
be rechecked for each build/tool; neither the observed spacing nor compiled stack
review is a formal stack bound. There is no startup,
heap or data/BSS initialization.

The hardware boundary was reviewed against `firmware/m7/installer/loader.rs`.
Init/Read first require privileged M7 thread/MSP before masking interrupts locally;
the caller's exact entry PRIMASK is restored on every return path. Before GPIO
access, the unchanged gate requires PRIMASK=1 under that scoped mask,
M4 never released (BOOT_C2=0 and current BCM4=0), HSI ready/DIV1 and selected,
canonical D1 dividers, caches/MPU disabled and QUADSPI clock gated. Caller must
establish a reviewed reset/halt procedure, valid stack, and exclusion of other
bus masters/watchdogs; checks alone do not establish these conditions. No safe
board-invocation command is supplied.

GPIO mode 0 uses PD11 MOSI, PD12 MISO, PE2/PF6 IO2/IO3 high, PF10 CLK and PG6 CS.
The read-only path uses `9F` (exact JEDEC `1f8901`), `05` (reject WIP/WEL) and
bounded `03` reads; CS releases every 256 bytes. JEDEC is not full part/SFDP
qualification. Verify/CheckSum are omitted; tool fallback support is unqualified.
Read-only qualification completed two
independent full-chip reads in 256-KiB requests; their 16-MiB outputs matched
byte-for-byte (SHA-256 `8bc0b9af538b99dd3b40b2969d4646d0865a568261bc83b65aad646a1b537460`).
A single 16-MiB callback request was rejected by the bounded buffer policy.
Internal 2-MiB readback and 46 displayed option fields were unchanged, then a
system reset returned control to existing firmware. Logs, snapshots and backups
are under `target/external-loader-qualification/`. These local snapshots do not
replace durable backups outside the repository before programming. Init failure
coverage, complete programming/erase, power-failure and OTA qualification remain
outstanding. The loader cannot authenticate HEX or enforce image ordering.

The tooling-only `programming` feature does not change application features or
unsafe boundaries. Run the same loader checks above with `--features programming`
to test/build the opt-in candidate. Preserve each exact ELF separately: both modes
overwrite the same Cargo binary output. MassErase refuses in every mode.

Programming is scoped to NOR offsets `0x200000..0x203000`, `0x220000..0x221000`
and dashboard A `0xF00000..0x1000000`; the host must further restrict writes to
verified image sectors. Write accepts at most 4096 bytes, preflights one-to-zero
transitions, splits on 256-byte pages and verifies readback. SectorErase accepts
one aligned 4-KiB sector, with the last argument either its base (observed Cube
2.24 convention) or its inclusive last byte. Multisector requests refuse.

Command/status masks follow Renesas AT25SF128A/AT25QF128A datasheet
DS-AT25SF/QF128A-168 Rev Q (2025-08-26), using only `06/04` WREN/WRDI, `02` page
program, `20` sector erase and `05/35/15` status. No status, OTP/security, chip-erase
or option-byte writes exist. DWT must advance before WREN; each busy wait has a
64-million-cycle deadline at gated 64-MHz HSI plus a 4096-poll limit. Timeout can
leave NOR busy or earlier pages written; do not blindly retry or resume firmware.

Hardware qualification programmed a 513-byte page-crossing pattern in the allocated
journal sector at `0x90200000`; independent full-sector readback matched exactly.
Cube's erase call used identical start/end sector bases and was initially refused
by the earlier envelope policy. A later ST-LINK run with the corrected policy
completed sector erase/program and independent exact 4096-byte readback. A final
erase restored the sector and independent readback verified every byte as `FF`.
Complete programming remains unqualified: fresh full-chip backup acquisition
exceeded its configured timeout, after which CubeProgrammer reported
`DEV_USB_COMM_ERR`. **No OTA bootstrap was installed.** The target may remain
halted in its RAM loader until reset; restore probe connectivity before proceeding.
Logs are under `target/wifi-hardware-validation/`. Earlier verified backup copies
remain at `../giga-usb-backups/ota-bootstrap-2026-11-26/`; incomplete fresh reads
do not replace them or establish preservation of the complete current array.

### Historical Node installer evidence (not the HEX path)

The removed RC3 installer had its own bounded RAM-loader protocol; that source
is not a supplied compatible external loader for programming HEX. The following
results are historical and establish no current bootstrap guarantees.

Historical installer validation passed: 208 web unit tests, 59 Chromium fixtures, 7 standalone
loader native tests and 165 application native tests. Separate per-core release
Clippy/builds passed with and without logging. A local logging-disabled package
passed the signing, payload comparison, installer build and verify-only flow.
GitHub Actions itself was not executed for these uncommitted workflow changes.

Historical board installer evidence is under `target/installer-validation/`:
attempt 5 completed exact staged-header recovery; attempt 6 completed the normal
97-sector replacement, header commit, M4/M7 readback and system reset. Outside-range
bytes and option settings were preserved. These used ephemeral **test-only** keys
and current `defmt` development images, not a production signature or RC3. The test
private key is not needed by users. Initial help-format, ELF-layout, clock-flag and
short-input failures are retained as superseded evidence, not successful results.
CDC protocol 10 and composite enumeration passed; proxy input remained disabled.
HTTP/browser, active HID/release behavior and failure-halt persistence remain
separate checks, not established by an installer exit code.

### GitHub CI and signed releases

`.github/workflows/ci.yml` runs on pull requests and merge queues, without
signing secrets. It checks the complete dashboard (including Chromium fixtures),
Rust formatting, native libraries on Linux, and separate per-core release Clippy
and builds with and without `defmt`. In the default-branch ruleset, require the
**Validate** check and pull requests before merging. Workflow files alone do not
enable repository rulesets. These checks are software evidence, not board tests.

`.github/workflows/release.yml` runs on GitHub Release `created`, checks out
that release's tag, and builds matching logging-disabled images and dashboard.
Release builds explicitly use `--no-default-features`, omit `defmt`, and reject
ELFs containing a `.defmt` section or `_SEGGER_RTT` symbol. CI still checks both
logging modes. Distribution verification must precede installing the extracted
ELFs and external assets; never flash the signed container. Routine installation
must not change option bytes, RDP, protection settings, OTP or security areas.
The matching `## [<tag>]` entry in root `CHANGELOG.md` supplies the release notes;
maintain an `Unreleased` section and add each tagged entry before releasing.
Missing or empty entries fail the workflow. It packages both ELFs, the gzip UI,
external QSPI container/metadata and bootstrap/OTA artifacts,
provisioning guidance, USB registry notices,
changelog, checksums and build identity, then signs and
verifies the archive with `imgtool` 2.5.0. `softprops/action-gh-release@v3` uploads
only release assets, without replacing existing assets; no Actions artifacts are
uploaded. Actions use major-version references. Tags are not semver-validated:
asset names include a filename-safe tag (non-ASCII/non-alphanumeric characters
other than `.`, `_` and `-` become `-`), while signed `BUILD.txt` retains the exact
tag and commit. The non-bootable imgtool container uses version `0.0.0`; it is
not an application version or anti-rollback counter.

GitHub does not trigger `created` workflows for draft releases. Create a release
directly rather than saving a draft first; use `published` instead if draft-to-
published transitions must be covered. This post-creation asset upload is not
compatible with immutable releases: those require a draft-first upload workflow
before publication.

The workflow uses repository secrets, without a GitHub environment. Protect
release-tag creation/update/deletion and the default branch with repository rulesets
where the GitHub plan supports them. A release trigger alone does not prove the
commit passed PR checks: release reviewed commits and restrict who can modify
workflows or create releases. For approval gates, explicitly add a protected
GitHub environment to the workflow; repository secrets alone do not enforce them.
Add these repository secrets:

- Secret **FIRMWARE_SIGNING_KEY**: the complete, unencrypted Ed25519 private PEM.
- Secret **FIRMWARE_SIGNING_PUBLIC_KEY**: its public PEM, maintained independently
  so verification fails if the secret is replaced with a mismatched key.

Generate the production key offline on a trusted machine, never in CI or inside
the repository, and keep a secure backup. For example, with `imgtool` installed:

```sh
python3 -m venv signing-tools
signing-tools/bin/pip install imgtool==2.5.0
umask 077
signing-tools/bin/imgtool keygen --type ed25519 --key signing-private.pem
signing-tools/bin/imgtool getpub --key signing-private.pem --encoding pem --output signing-public.pem
```

In GitHub Settings → Secrets and variables → Actions → Repository secrets, add
each complete PEM file under the secret names above. Alternatively, from that trusted
machine with GitHub CLI authenticated:

```sh
gh secret set FIRMWARE_SIGNING_KEY --repo anapeksha/giga-usb < signing-private.pem
gh secret set FIRMWARE_SIGNING_PUBLIC_KEY --repo anapeksha/giga-usb < signing-public.pem
```

Both PEMs are stored in Secrets; only the public PEM is intentionally included
in release assets. Never upload the private PEM as a release asset or issue.
Publish the public-key fingerprint through an independently trusted channel;
trusting a public key downloaded alongside an untrusted release is insufficient.
The workflow removes its temporary private-key file on exit. Do not enable shell
tracing for signing steps or expose signing secrets to PR jobs.

**This is distribution signing, not secure boot.** The board has no MCUboot
verifier, and its vector tables must stay at the existing flash bases. Arduino
CLI signing assumes an Arduino build/upload flow that this Rust project does not
use. Instead, `giga-usb-<tag>.signed.bin` is an explicitly non-bootable MCUboot-format
container around `giga-usb-<tag>.tar.gz`, with a 512-byte header. Its 64-MiB container
limit is not a flash slot or permission to flash it. Never flash the container:
verify it, compare its signed payload with the archive, then extract the original
ELFs and follow the M4-then-M7 SWD procedure. With an independently trusted public
key and all release assets in the current directory (replace `v1.0.0` with the
filename-safe tag from the downloaded asset):

```sh
asset=giga-usb-v1.0.0
imgtool verify --key trusted-signing-public.pem "$asset.signed.bin"
# Compare the archive to the exact payload covered by the verified signature.
dd if="$asset.signed.bin" bs=1 skip=512 count="$(wc -c < "$asset.tar.gz")" | cmp - "$asset.tar.gz"
mkdir firmware-release
tar -xzf "$asset.tar.gz" -C firmware-release
(cd firmware-release && sha256sum -c SHA256SUMS)
```

Stop if any verification fails. Checksums alone are not authentication. The
current boot chain does not reject unsigned or modified firmware programmed over
SWD; adding enforced secure boot would require a separate boot/memory-layout
project. Decode release RTT using the exact corresponding ELF.

## Boot, memory and flashing

**OTA branch:** the approved bootloader owns `0x08000000..0x08020000`, and M7's
application is relocated to `0x08020000..0x08100000` (896 KiB). Legacy RC3
instructions and historical measurements below do not provision this layout.
Use the Intel HEX bootstrap requirements above, not partial application ELF downloads.
M7 private AXI SRAM remains `0x24000000`, 512 KiB.
- M4 flash: `0x08100000`, 1 MiB, ending at `0x08200000`; private SRAM1:
  `0x30000000`, 128 KiB. M7's M4 boot validation uses this application range.
- Wi-Fi credentials use a proposed external `0x240000..0x242000` reservation,
  outside OTA scratch, STATE, signed metadata and dashboard slots. Verify fresh
  backups and allocation before deployment; erased bytes alone are not consent.
  Internal flash/RAM layouts are unchanged. Credentials are plaintext; logical
  Forget does not securely erase old copies. Do not mass erase for cleanup.
- SRAM4 HAL metadata: `0x38000000`, 1 KiB.
- SRAM4 IPC: `0x38000400`, 1 KiB.
- Each core's `memory.x` defines shared NOLOAD sections directly. Do not add
  `shared.x` or insert shared sections after private BSS/uninitialized sections.
- Preserve linker assertions keeping runtime RAM boundaries private.
- BCM7=1, BCM4=0, boot bases M7=`0x08000000`, M4=`0x08100000`, SWAP_BANK=0.
  M7 initializes clocks, HAL metadata and IPC before releasing M4.
- Boot addresses reference vector tables, not entry functions. Use system resets,
  not core-only resets, after flashing. Match both firmware versions and schemas.
- M7 currently runs at 400 MHz; AHB/M4 at 200 MHz. Data cache is disabled;
  shared SRAM is non-cacheable. HSEM alone would not provide cache coherency.
- Flash M4 then M7, verify, and perform a full reset. Updating M7 overwrites the
  Arduino bootloader. Do not mass erase or change option bytes casually.
- Use the stock STM32H747XI probe-rs target. If attachment fails while M4 remains
  held, recover with CubeProgrammer connect-under-reset, not custom chip YAML.
- Only one debugger can own ST-LINK. Identify and release the existing session
  before flashing; do not kill unrelated processes.

## USB correctness and tracing

The current host is timer-polled, non-DMA, one root device and one active channel.
Enumeration selects the first configuration. Supported transfers include
control reads/no-data requests, up to four HID
interfaces and experimental read-only BOT/SCSI storage. Descriptor storage is
bounded to 1024 bytes. HID supports boot keyboard/mouse and a bounded non-boot
subset with report IDs and relative axes: 64 fields total per layout across at
most eight reports, not arbitrary HID interpretation.
Storage supports LUN 0, 512-byte sectors, FAT32 MBR/superfloppy, root 8.3 aliases,
at most 32 entries and files up to 64 KiB. Root scanning is capped at 32 sectors,
chain traversal at 128 distinct clusters. No writes or formatting. Historical
receiver evidence is recorded below; non-boot semantic input and real storage
remain NOT RUN. Historical evidence does not validate current images.
Hubs, general composite/class support, arbitrary HID/absolute-axis layouts,
writable storage, subdirectory traversal, LFN decoding, other filesystems,
multi-LUN, CDC-host and isochronous transfers remain future work.

- Start controls USB-A power; leave VBUS off until explicitly requested.
- Never connect the USB-A host port to another computer.
- Keep control SETUP/data/status sequencing and data toggles explicit.
- Drain RX status before treating completion as terminal. XFRC with pending RX
  is not a transaction error just because CHHLTD is also set.
- Configure directly attached low-speed channels using the root-port rules, not
  low-speed-behind-hub rules. Preserve W1C handling in HPRT and channel status.
- Every hardware wait must have a deadline and yield to other executor tasks.
- Trace successful packets with exact bytes and PID; do not invent captures or
  flood bounded queues with every NAK retry. Report drops instead of blocking USB.
- Diagnose blank topology from real enumeration events/errors before changing
  descriptor rendering. A connected browser does not prove USB enumeration.
- Add tests for parsers, malformed descriptors, packet lengths and channel outcomes.
- Preserve partial topology and stage/session/transfer diagnostics after failure;
  clear stale context on a new session. Trace filtering must not alter host work.
- Validate storage with known small and already fragmented files and checksums,
  using read-only workflows. Never destructively format a user's disk or modify
  it to manufacture fragmentation; unavailable specimens remain NOT RUN.

## Active boot-HID proxy

This is an active bridge, not passive capture. USB-C always exposes CDC plus
separate generic boot keyboard/mouse interfaces; diagnostics-only mode submits
no HID interrupt reports. Do not impersonate the attached peripheral's identity.
M7 owns physical USB-A polling, boot protocol selection and keyboard LED class
SET_REPORT transfers. M4 validates exact boot packets and owns USB-C endpoint
submission/retirement. Shared holds contracts only; neither core accesses the
other's controller. No new Cargo feature selects proxy behavior.

Protocol 10 appends proxy commands/events. Enable is externally tagged JSON:
`{"command":{"proxy_enable":{"generation":42}}}` with the generation captured
from the latest proxy status when the user explicitly requests enable; 42 is an
example, not a default. Disable is `{"command":"proxy_disable"}`. Legacy string
Enable is rejected. Generation checks at CDC admission, dequeue, transport retry
and M7 execution prevent stale buffered commands from authorizing a new session.
They are concurrency guards, not authentication; the open AP remains trusted-only.
HTTP 202 remains acceptance, never a forwarding/release confirmation.

Proxy input uses dedicated bounded ordered queues with one retained transport
frame, independent of UI capture/serial/browser queues. Reports are acknowledged
after USB-C endpoint retirement, not FIFO submission. Never retry relative mouse
motion after uncertain completion. Host heartbeats are independent of changing
reports so a legitimately held key is not released just because polling NAKs.
Stop, Reset USB, detach, session changes, disable and output-link changes invalidate
input and require fresh neutralization/authorization. Key/button release status
(`pending`, `released`, `failed`) is separate from the enabled latch; do not hide
an unconfirmed release behind a disabled indicator.

Support is one boot keyboard and one boot mouse, including distinct interfaces
of a directly attached receiver. Duplicate same-kind boot interfaces are ambiguous;
auxiliary non-boot interfaces are ignored, not forwarded. Keyboard reports are
exactly eight bytes, six non-modifier usages 0x04..0x65 plus modifiers; rollover,
duplicate/error usages and malformed reports fail closed. Mouse reports are exactly
three bytes, three buttons and signed X/Y -127..127; no wheel/report IDs. PC
Num/Caps/Scroll LED changes go through M4 -> M7; only M7 sends physical SET_REPORT
with explicit SETUP, DATA1 OUT and DATA1 IN status sequencing and deadlines.

USB-C endpoint retirement uses safe typed PAC checks. A single M4 lifecycle owner
polls device/HID/CDC futures; application code never issues global FIFO flushes.
On uncertain output it drops those futures, soft-disconnects, deactivates the
non-control endpoints and never reuses that device instance. USB-C HID and CDC
remain unavailable until physical board reset/power cycle; Reset USB only resets
the USB-A host. IPC/HTTP continue. This conservative terminal latch avoids the
locked driver's stale OUT/control software-state recovery hazard without a vendor
patch or unsafe application code. Normal diagnostics reconnects do not themselves
start HID output. No claim of guaranteed release to an unresponsive PC is valid.

Software validation: 165 native tests, 208 web unit tests and 59 Chromium fixture
tests passed; separate per-core release Clippy/builds passed with and without
logging. Final largest identified frames are M7 18,304 bytes and M4 5,296 bytes;
compiled inspection is not a formal interrupt/indirect-call stack bound. Evidence
is under `target/boot-hid-proxy-generation/`. Hardware forwarding checks remain
NOT RUN: keyboard/mouse transitions and releases, LED output, NAK-idle held keys,
USB-C reset/suspend/disconnect, bounded queue stalls, terminal disconnect,
CDC coexistence under input and sustained USB/AP traffic. Use non-sensitive input
on a separate test computer and retain sanitized evidence. Development `defmt`
images and matching assets were subsequently flashed and
verified, including through the single installer; CDC reported proxy disabled and
macOS enumerated CDC/boot-keyboard/boot-mouse interfaces. This does not validate
actual forwarding or release behavior. Deploy both cores and the protocol-10 UI
together.

## Local OTA architecture

This experimental branch uses the generic `embassy-boot 0.7` engine with an
H747-specific RAM-resident flash/boot boundary. The linked STM32 adapter 0.6 uses
HAL 0.4; adapter 0.8 matches our HAL 0.6, but its normal blocking flash path does
not replace this project's bounded same-bank implementation. Keep the single
four-member workspace (including the standalone external loader) and the
applications' unsafe-code forbids.

- Internal: bootloader `0x08000000..0x08020000`; combined ACTIVE
  `0x08020000..0x08200000` is fifteen 128-KiB pages, with M4 still at `0x08100000`.
  The bootloader runs operational code, constants and fault vectors from private
  RAM during internal writes, holds M4, powers USB-A off, and uses bounded waits.
- External: DFU/scratch `0..0x200000`; STATE reservation `0x200000..0x220000`;
  metadata slots `0x220000` and `0x230000`; dashboards `0xF00000` and `0xE00000`
  (1 MiB each). These are allocation proposals requiring independently verified fresh backups
  and erased-range checks before provisioning. Do not treat an allocation marker alone
  as permission to erase unknown contents.
- Embassy STATE is a logical 64-byte NOR device over two 4-KiB sectors. The safe
  `ota_state` adapter appends 128-byte CRC records with commit last and reclaims
  only the inactive bank. Direct raw NOR state failed a torn-confirmation-erase
  model; the journal is required, not optional. Factory seed ABI is `GIGAST01`,
  first record CRC `0x5453a227`, remaining physical bytes erased. Runtime never
  formats an unknown journal. Allocation consent is separately recorded at
  `0x202000` using `GIGAAL01` plus layout and CRC.
- OTA v1 is a 256-byte `GIGAOTA1` manifest, exactly `0x1E0000` padded ACTIVE bytes,
  then the padded dashboard container. Signature is Ed25519 over
  `SHA256(domain || manifest[0..192])`, where domain is ASCII
  `GigaUSB OTA manifest v1` followed by one NUL byte. Signed fields bind
  layout, protocol, image/dashboard hashes, core vectors and a 1–48-character
  build ID. Node and Rust offsets must remain byte-for-byte compatible.
- Signed metadata is selected by the complete ACTIVE hash, never recency. The
  expected dashboard is selected by its signed hash in either slot. Old metadata
  and assets survive a trial so rollback restores a coherent M7/M4/UI set.
  Identical ACTIVE candidates are rejected; a dashboard-only release must change
  the compiled build ID. OTA never updates the bootloader itself.
- `GIGAUSB_OTA_PUBLIC_KEY_HEX` optionally overrides the default pinned RC3 public
  key at compile time; `GIGAUSB_OTA_BUILD_ID` supplies the signed running ID.
  Both are validated by `build.rs`; no private key is compiled. Cargo supplies
  `OUT_DIR` for generated `ota_build.rs`, included at compile time by both bootloader
  and application. These are build-time inputs, not production runtime environment
  variables; the firmware does not read an OS environment. Local preparation
  creates a clearly labelled test-only key and distinct A/B build IDs. Such
  artifacts are not production releases, and sets with different keys cannot mix.
- The bootloader starts IWDG and resumes swaps/rollback before entering an
  authenticated application. M7 confirms only after matching signed build/assets,
  compatible M4 Hello, fresh nonce Pong, a usable network (station link plus DHCP
  lease, or setup AP plus DHCP server), and three HTTP-worker starts, with host/proxy
  stopped. Authentication, station attempts, fallback and confirmation share one
  absolute startup deadline; confirmation reserves time and retains ownership of
  issued NOR operations through late/uncertain completion. These are service-initialization checks, not
  successful HTTP delivery or browser health. A browser/peripheral is not needed.
- Long staging/verification feeds IWDG only for a previously confirmed healthy
  image with fresh M4 health and bounded progress. Initial authentication never
  feeds; the 20-second application startup budget versus worst-case LSI timing
  still requires physical qualification. No formal timing/stack claim is made.
- Runtime NOR operations are exclusively owned by an independent OTA task. HTTP
  cancellation cannot drop an active erase/program. Commands Start/Reset/proxy
  Enable are blocked during maintenance. Previously authorized input must have a
  confirmed release before staging; disable alone is insufficient.
- HTTP uses `/api/update/status` (GET) and authorize/begin/chunk/commit/cancel
  (POST). Mutations require Origin matching `http://<current-board-IPv4>` (no
  arbitrary Host-header reflection), binary Content-Type and
  `X-GigaUSB-Update: 1`; after authorization they require the current token, and
  chunks require absolute offsets starting at 256. Requests are bounded to 4096
  bytes, manifests to 256. HTTP 202 is queue admission, not durable progress.
- Origin/intent headers reject browser CSRF; tokens guard stale requests. They
  are not authentication against an AP client. The open AP remains trusted-only.
  Signatures authenticate content, not upload-client identity. No anti-rollback
  version counter, key rotation or irreversible security setting is introduced.
- The UI polls status only during explicit status/upload/install actions. It never
  automatically retries POSTs. Lost commit responses are reconciled read-only;
  transport failures do not prove rollback. Success requires the exact candidate
  build ID and `confirmed: true`. Explicit cancellation accepts token clearing
  only with the firmware's complete cancelled state; it does not undo staging.

Initial SWD bootstrap uses the Intel HEX mapping and limitations above, not the
removed Node installer. HEX is neither an authenticated distribution container
nor an OTA upload. Its allocation record does not authorize erasure or prove
that unrepresented ranges are erased. First provisioning is not power-fail-safe.

Local artifacts are built by `node web/src/ota/local.ts --output ABSOLUTE_NEW_TARGET_DIRECTORY
[--defmt]`. This does not access the board. Retain the exact A/B pair, public key,
ELFs and checksums; keep its private test key local and never publish it.
Development bootstrap provisioning and initial application confirmation have now
been observed as recorded below. Watchdog timing bounds, candidate trial
confirmation, upload delivery, repeated power cuts, physical rollback, and
concurrent USB/AP behavior remain hardware NOT RUN. Retain SWD recovery and do
not describe these images as a validated release.

### OTA bootstrap hardware evidence — 2026-12-07

Two fresh full external backups matched and were retained with the internal
backup outside the repository at `../giga-usb-backups/ota-completion-2026-12-06/`.
The qualified scoped loader provisioned 101 external sectors with independent
readback, dashboard header last. Full external comparison preserved all bytes
outside those sectors. M4, M7 and bootloader were programmed in that order;
complete internal readback matched. No mass erase or option/security writes
were issued. A fresh comparison of the 41 displayed option fields from RDP
through nWRP15 matched; the earlier count of 46 included non-option fields.

Startup initially panicked on CYW43 `bsscfg:sup_wpa` status -7. The local AP
sequence now matches upstream #7705: disable the supplicant while down, before
disabling APSTA. An independently reproduced oversized receive-frame bounds
panic is also guarded, but was not the observed startup cause. Native vendor
regressions pass in default and `log` modes.

The corrected `defmt` bootstrap uses the original local test trust anchor and
build ID `bootstrap-test-a`. Matching signed metadata and M7 were independently
read back; M4, bootloader, dashboard and journal were preserved. USB-C reported
setup AP `192.168.4.1`, no network error, zero USB errors and host/proxy disabled
with increasing uptime beyond 45 seconds. Independent journal readback contains
four CRC-valid committed records ending in generation 3, logical BOOT magic
`D0` and an erased remainder: initial application confirmation completed.
This is not candidate trial, upload or rollback evidence.

Exact corrected bootstrap ELFs, HEX, metadata/readbacks, CDC output and journal
validation are under `target/ota-completion-ap-fix/`; initial provisioning evidence
is under `target/ota-completion-hardware/`. The matching corrected upload is
`target/ota-completion-ap-fix/giga-usb-candidate-test-b.ota.bin`, with retained
`candidate-m7.elf`; do not use the older candidate under
`target/ota-completion-test-set/`. Both use the same local test-only key, never a
production key. Dashboard upload is blocked from this Mac by lack of AP routing;
a bounded HTTP status request timed out. Use a separate AP client and require
`candidate-test-b` with `confirmed: true` before claiming OTA success.

Software checks passed: 222 application native tests, 225 web unit tests,
73 Chromium fixtures, formatting/lint/types/build, and separate per-core release
Clippy in both logging modes. Six vendor library tests pass in each default/log
mode; full vendor doctests fail on pre-existing README shell/log examples parsed
as Rust. Browser fixtures are not hardware HTTP evidence.

### Local OTA test procedure

The first installation requires the full Intel HEX bootstrap and a separately
qualified loader/procedure; RC3 is not OTA-capable. Generate a paired test set:

```sh
node web/src/ota/local.ts --output /absolute/path/to/giga-usb/target/local-ota-ready --defmt
```

The output directory must be new. Each run creates a different test-only trust
anchor; never mix artifacts or publish the private key. After verified provisioning:

1. Connect a separate client to `GigaUSB`, open the dashboard and expand
   **Firmware update**. Check status: `bootstrap-test-a` must be confirmed.
2. Select `giga-usb-candidate-test-b.ota.bin` and start the upload. USB-A and proxy
   forwarding stop during staging. Wait for verification, then choose
   **Install and restart**.
3. Rejoin the AP if necessary. Success requires **`candidate-test-b` and confirmed**,
   not just HTTP acceptance or the appearance of the dashboard.

## IPC and contracts

Shared owns all commands/events. IPC uses bounded, serialized messages and
explicit backpressure; never expose references into shared queue storage.
Increment the protocol version when changing enum ordering or the wire schema,
update TypeScript guards/tests, and flash both images with the matching UI.

M4 forwards UI records in retried ordered chunks; publish only complete records.
Keep IPC frames within 288 bytes and UI records within their assembly limit.
Host-capture drops, M4 queue drops and browser history loss are different metrics;
do not overwrite or repeatedly sum unrelated counters.

Each core has one dedicated IPC task that exclusively owns its endpoint. Private
`embassy-sync` channels queue work independently of USB register polling and
serial writes; an in-flight frame is retained unchanged until the transport
accepts it. `Full` retries are not drops. The cross-core transport remains the
BSP's atomic SPSC queues in SRAM4. Shared `ipc_delivery` helpers use
`NoopRawMutex` only within one cooperative executor: never put these channels in
shared SRAM, access them from another core, or use them in interrupt handlers.

M7 executes HTTP host commands locally, without relaying them through M4. Its
host service handles at most four commands/messages per turn and alternates local
HTTP and incoming CDC work when both are queued, preserving FIFO within each
source. Ordering across independent sources is not transactional. HTTP Status
emits fresh host status and coalesces a separate M4 snapshot request; M4 handles
that request without echoing Status back. CDC Status snapshots on M4 and forwards
once to M7 for fresh host status. Snapshot requests and captures alternate on
outbound IPC when both are queued, preventing snapshot traffic from starving USB
records. Registers and USB scheduling remain exclusively owned by the host task.

IPC transport failures are generic platform diagnostics, not USB transaction
errors: do not increment USB error counters or invent channel snapshots. M7's
IPC task publishes cumulative transport failures at most once per second. Browser
notices surface those errors separately from USB counts and USB trace history.

M7 retains 64 capture frames plus one in flight, and four incoming messages plus
one held under backpressure. M4 independently retains 64 network and 64 serial
records, four commands, a 1024-byte JSON record and one in-flight IPC chunk.
M7 delivery state is bounded to 20 KiB and M4's UI bus to 24 KiB. At packet-safe
boundaries, M7 may yield up to 2 ms for backlog draining, without extending the
transfer deadline; command service continues. Never wait for queue capacity while
an active USB packet needs RX servicing. M4 polls the cross-core slot at bounded
25 µs intervals rather than imposing a 1 ms delay per frame; these are polling
intervals, not execution-time guarantees.

Sustained consumer stalls can still exhaust bounded queues. Preserve semantic
records by evicting the oldest queued raw record where possible, and count actual
loss when a record is abandoned. Keep serial and network losses separate; an
absent or slow serial client must not hold up HTTP. Native queue tests model
backpressure but do not establish hardware throughput or lossless capture.

M4 tracks each in-progress network record until its final chunk is accepted.
Abandoning a loss notification restores its original count, not one; an ordinary
abandoned record counts once. Serial serialization/write failures use the serial
counter only. DTR changes deliberately dispose of old serial-session queued
history; reconnect snapshots target serial only and must not trigger network
snapshot bursts.

## Wi-Fi and HTTP

Networking is station-first when valid credentials are present. Without saved
credentials, or after a bounded failed join/DHCP attempt followed by confirmed
cleanup, start the open `GigaUSB` setup AP at `192.168.4.1` with leasehund DHCP.
Internet reachability is not required. Uncertain cleanup or AP startup is a
radio fault, never falsely reported as a ready fallback. After station loss,
invalidate health, allow a short recovery grace, make one bounded reconnect
attempt, then fall back without deleting saved credentials.

M7 exclusively owns radio control, mode-aware link-state/wakeups, DHCP client/AP
server and all configuration. M4 remains a diagnostic transport. Use one network
stack; changing mode or IPv4 invalidates existing HTTP/SSE connections. The three
HTTP workers remain independent of a missing USB-C serial client. The eight
socket slots include the station DHCP client or AP DHCP server, not both as a
permanent dual-interface design.

### Wi-Fi configuration and persistence

- The collapsed dashboard Wi-Fi panel sends requests only on explicit actions.
  Check status, Save and connect, and two-step Forget are not automatic retries.
  Changing networks can lose the response; reconcile read-only after reconnecting.
  HTTP 202 means admission, not successful association, DHCP or persistence.
- `GET /api/wifi/status` returns mode, current SSID/IP, last-known saved flag,
  busy/operation counter, message and storage readiness; never a password.
- `POST /api/wifi/connect` accepts JSON `{ssid,password}` (at most 512 bytes).
  SSID is 1–32 UTF-8 bytes; do not trim. Password is empty for an open network,
  otherwise 8–63 ASCII bytes. Unknown fields and trailing non-whitespace refuse.
- `POST /api/wifi/forget` has an empty body. Both mutations require
  `Content-Type: application/json`, `X-GigaUSB-Wifi: 1` and an Origin matching
  the currently assigned board IPv4. Requests have five-second body deadlines.
  These browser-intent checks do not authenticate a network client.
- Join and obtain a DHCP lease before requesting persistence. Failed candidate
  connections leave previously saved credentials unchanged. Apply/Forget are
  serialized and rejected during OTA maintenance/authorization; OTA admission
  likewise rejects in-progress Wi-Fi work. Expire only unused OTA authorization,
  never queued Begin or active staging.
- `wifi_credentials.rs` uses two 4-KiB banks with a 128-byte `GIGAWF01` record,
  generation, CRC and commit last. The existing independent OTA actor is the sole
  NOR writer for credentials too; HTTP cancellation cannot drop flash work.
  Startup reads happen before that actor starts. Skip writes for identical data.
- Unknown occupied or torn banks are never auto-erased. Retain decodable records for offline diagnosis, but suppress automatic credential
  adoption when either bank is occupied and invalid. Fall back to setup/recovery
  without erasing either bank; this prevents resurrecting an older network after
  a corrupted newer Forget record. Further persistence requires offline recovery.
  Post-mutation readback failure is uncertain, not proof the old record survives;
  latch storage unavailable and require reset/recovery. Forget writes a tombstone,
  not secure erasure. No private credential data belongs in status, logs, exports,
  browser persistent storage or TanStack caches.
- Credentials are unencrypted in NOR and traverse unencrypted HTTP. Use trusted
  clients/networks. Station mode exposes the unauthenticated dashboard to reachable
  LAN clients; do not claim client isolation, encryption or production security.
- Vendor CYW43 explicitly clears station supplicant/MFP/WPA state before AP startup
  and sets open/WPA2 BSS authentication. Its raw IOCTL/SDPCM payload logging is
  redacted to avoid credential disclosure with `defmt` or `log`; see existing
  `vendor/cyw43/PATCH.md`. Physical mode switching remains unqualified.

No USB-C Wi-Fi mutation command or new IPC schema is introduced. USB-C Status can
report the assigned network IP; use it or the router's lease list to locate the
station dashboard. The setup AP is not a captive portal. Do not change the
development Mac's Wi-Fi; hardware testing requires a separate AP/router client.

Wi-Fi software checks passed: 221 native application tests, 219 web unit tests,
73 Chromium fixtures, and separate per-core release Clippy/builds in both logging
modes. Five vendor mock tests passed in default and `log` modes. Host `defmt`
vendor tests cannot link without a native `_defmt_*` backend; the actual Thumb
`defmt` firmware builds passed. Final identified frames are M7 18,312 bytes,
M4 5,296 bytes and bootloader 4,640 bytes, not formal stack bounds. Both M7 modes
retain over 140 KiB flash headroom; audit ELFs/evidence are under
`target/wifi-review/`. Saved-network cold boot, wrong/unavailable network and DHCP
fallback, link-loss recovery, credential writes/power cuts, watchdog timing and
concurrent USB/network behavior remain hardware NOT RUN. No new images were
flashed or production keys used for the software checks. A subsequent hardware
attempt qualified scoped journal-sector erase/program/readback and restored that
sector to FF. Fresh full-chip backup then exceeded its timeout and the probe
reported `DEV_USB_COMM_ERR`; no OTA bootstrap was installed. Evidence is under
`target/wifi-hardware-validation/`. Restore probe connectivity and complete fresh
backups before any bootstrap writes.

HTTP commands are queued: 202 is acceptance, not completion. Events use bounded,
cursor-based SSE rather than periodic browser requests. All browser requests need
deadlines, including stream reads, and cancellation must work while connecting.
Initial status failure must not prevent the event stream. Do not use
secure-context-only APIs for the HTTP UI.

## Web implementation

Application code and tests belong in `web/src` as TypeScript/TSX. Use SolidJS,
source-copied solid-ui components, Vite 8, Tailwind v4 via its Vite plugin, ESLint
and Prettier. TypeScript 7 is stable but currently outside typescript-eslint's
supported peer range (`>=4.8.4 <6.1.0`); retain TypeScript 5.9 until the lint
integration supports upgrading. Do not force incompatible peers or use a preview
compiler for release checks. No separate PostCSS pipeline or root JavaScript application modules.
The dashboard uses Solid 2.0.5, `@solidjs/web` and the official
`@solidjs/vite-plugin` 3.0.1, with TanStack Query 6.0.0-rc.6 and UI SDK
`@ui-sdk/{core,solid}` 0.1.0-beta.24. Keep these migration-sensitive versions
pinned and install without peer overrides. Solid UI requires Tailwind 4.3 or
newer; keep its Vite plugin on the matching version.

Follow https://www.solid-ui.com/docs/installation/ and its Solid 2 migration
guide. `web/components.json` records the nova preset and component aliases;
Vite resolves `~/*` from `tsconfig.json` through `resolve.tsconfigPaths`.
`web/src/styles.css` imports Tailwind and generated `solid-ui.css`, which owns
theme mappings and shared animations. Put product color overrides in
`styles.css` as complete CSS colors, not legacy HSL channel values. Keep `.dark`
on `<html>`. Geist is bundled offline and its OFL notice is included in the UI.

From `web/`, use `npx solidui-cli@1.0.0 add COMPONENT --yes` to add components.
Initialization is `npx solidui-cli@1.0.0 init --yes --css src/styles.css --alias '~'`;
do not force reinitialization over custom styles. Replacing components with
`--overwrite` requires reviewing and retaining application customizations such
as loading indicators, disabled-but-focusable tooltips and table scrolling.
Components use UI SDK's `render`, `onValueChange` and `onCheckedChange` APIs,
not the previous Kobalte `as` and collection callbacks. Keep small local layout
components where the migration guide permits them; do not reinstall Kobalte.
The published Solid Table/Virtual adapters still depend on removed Solid 1 APIs;
small local adapters in `web/src/lib/{table,virtualizer}.ts` use their pinned,
framework-independent cores. Preserve dynamic measurement, anchoring, cleanup
and controlled column state when replacing these adapters.
Wi-Fi and firmware-update accordions belong below the USB trace, not above the
primary host controls. Expanding settings must not initiate network requests.
Keep a consistent dark theme, accessible focus states and clear error messages.
Use Vitest for unit tests and Playwright for end-to-end tests under `web/src/e2e`.
Browser tests serve the built gzip bundle on loopback with intercepted API
fixtures; they are not board tests. Run `npm run check:all` for formatting, lint,
types, unit tests, a build and browser tests. `npm run test:e2e` builds before
running browsers independently. Install the matching Playwright Chromium when
setting up a test machine. Keep browser traces/reports out of version control.

Prefer concise user-facing labels. Do not expose implementation jargon such as
“same-origin HTTP” or protocol version labels in the normal dashboard. Keep
technical details in expandable trace records and documentation. Use real data,
never placeholders presented as captures. Render device-controlled text safely.

### Dashboard development

SolidJS/TypeScript, Tailwind v4 and source-copied [solid-ui](https://www.solid-ui.com/docs)
components live under `web/src/`. From `web/`:

```sh
npm ci
npm run dev
```

Open the URL printed by Vite. `/api` proxies to `http://192.168.4.1`; the dev
server does not simulate a board.

| Command | Purpose |
| --- | --- |
| `npm run check` | Formatting, lint, types, unit tests and production build |
| `npm run check:all` | All checks, including Chromium browser tests |
| `npm run build` / `npm run preview` | Build / preview production assets |
| `npm test` / `npm run test:e2e` | Unit tests / build and browser tests |
| `npm run typecheck` | TypeScript checks |
| `npm run lint` / `npm run lint:fix` | ESLint checks / fixes |
| `npm run format:check` / `npm run format` | Prettier checks / formatting |

Install the matching browser after `npm ci` and Playwright updates:

```sh
npx playwright install chromium
npm run check:all
```

On Linux use `npx playwright install --with-deps chromium`. Tests in `web/src/e2e/`
serve the real gzip bundle on loopback with intercepted API fixtures and axe
accessibility checks. They do not validate hardware or change Wi-Fi. Failure
traces remain in ignored `web/test-results/`; `npm run check` needs no browser.

### Offline USB registry snapshot

`web/src/lib/usb.ids` contains the complete pinned 2026.06.26 snapshot (3,427
vendors, 20,537 products), SHA-256
`f5a48b0cc8dae1607c2f0bae6b8dc13f2ecef69dbeaeaf34b4be8e280d34dba4`.
[USB-IDS-LICENSE.txt](USB-IDS-LICENSE.txt) contains provenance and BSD-3-Clause
terms and is included in the dashboard and release archive. No runtime Internet
registry access is used. Preserve the original bytes (including malformed UTF-8),
scoped lookups and notices; update provenance, hash, counts and tests together.

## Working style and validation

Use straightforward code, imports at the top, small understandable functions and
existing patterns. No speculative frameworks, redundant helpers, Python scripts,
extra editor tasks or comments that restate the code. Preserve user changes.
Implement only features that advance the USB host/diagnostic goal.

Use atomic, unscoped Conventional Commit subjects: `feat: ...`, `fix: ...`,
`chore: ...`, `test: ...`, `docs: ...` or `refactor: ...`. Do not use parenthesized
scopes such as `feat(ai): ...` or `fix(usb): ...`. Each commit should contain one
cohesive change and its directly related tests or documentation; leave unrelated
user edits out of it.

Do not change the development Mac's Wi-Fi connection: it disconnects the agent.
Use a separate client for AP/browser validation. Local browser fixtures can test
UI behavior but are not hardware tests. Keep temporary test outputs under target
or system temporary storage; do not add scripts just for one-off investigations.

State validation precisely: formatting, compilation, unit tests, flash verification,
HTTP transfer, browser rendering and actual USB enumeration are separate checks.
Never claim that everything works perfectly from compilation alone. Report the
remaining evidence needed and known limits honestly.

## Additional platform constraints

The USB-A internal PHY is full-speed, not a 480 Mb/s link. The RGB LED is
active-low: PI12 red, PJ13 green, PE3 blue. Keep SDMMC DMA buffers in M7 AXI SRAM.
M4 adopts initialized clock metadata rather than reconfiguring shared clocks;
single-core critical sections are not inter-core locks. There is no heap or
stack-overflow protection. The host engine and storage parsers belong to M7;
descriptor/HID processing belongs to M4, not shared.

HID output is limited to six non-modifier keys and signed 8-bit mouse values.
Keyboard values are HID usage codes, not translated characters.
Trace payloads are at most 64 bytes. Storage filesystem work has a 30-second
budget checked between complete BOT commands. LFN entries are skipped;
subdirectories can be listed but not opened. FAT16, exFAT and GPT are unsupported.

Logging is disabled by default. With `defmt`, decode RTT with the exact flashed
ELF. RTT is nonblocking; `panic-halt` does not emit a panic report.

## RGB status LED


| Indication | Meaning |
| --- | --- |
| Slow white pulse | Starting network services while the USB host is stopped |
| Blue double pulse | Setup AP or station network available, USB host stopped |
| Short yellow pulse | Host enabled, waiting for a USB device |
| Fast yellow blink | USB attachment/enumeration |
| Steady green | USB ready |
| Brief cyan flash | A USB packet completed successfully while ready |
| Red triple pulse | USB fault or AP/network error |

Priority is fault, enumeration, USB activity, USB ready/waiting, then AP startup
or AP available with the host stopped. The running AP must not hide USB states:
ready returns to steady green after each 80 ms cyan activity indication; waiting
uses a 150 ms yellow pulse every second. Enumeration blinks yellow every 200 ms.
With the host stopped, AP/station availability uses two 100 ms blue pulses in a
two-second cycle; startup uses a 500 ms white pulse in that cycle. Faults use three
100 ms red pulses in a two-second cycle. There are no separate credential-write
patterns. Network availability is not a browser-connection or HTTP-success signal.
Patterns are on/off RGB combinations, not PWM fades. The LED is informational;
use dashboard/USB-C diagnostics for the exact state and failure reason.

## Hardware setup and debugging


Use an external ST-LINK, J-Link or equivalent. The GIGA has no onboard ST-LINK;
the SPI/ICSP header is not an SWD connector. Consult the board pinout for orientation.

| Probe | GIGA signal |
| --- | --- |
| SWDIO | PA13 |
| SWCLK | PA14 |
| GND | GND |
| VTref | Board 3.3 V reference |
| NRST | RESET / MCU NRST |

Use 3.3 V logic, not 5 V. Power the board normally; VTref is a sense connection.
Connect NRST for recovery and leave BOOT0 low for normal flash boot.

Inspect and save option bytes before making necessary changes. ELF programming
does not configure them:

| Option | Required value |
| --- | --- |
| `BCM7` | `1` |
| `BCM4` | `0`; M7 releases M4 after initialization |
| M7 ADD0 | `0x08000000` vector base; encoded field `0x0800` |
| M4 ADD0 | `0x08100000` vector base; encoded field `0x0810` |
| `SWAP_BANK` | `0` |

Encoded boot fields contain address bits `[31:16]`; tools may instead ask for the
full byte address. Keep ADD1/system-ROM options unchanged, readout protection at
level 0 and relevant sectors unprotected. Do not change unrelated/security options.
Apply/reload required changes and power-cycle. Incorrect options can block boot/debug.
M4 is not a standalone image: it requires M7 initialization.

### Flash, log and debug

**OTA branch:** partial application downloads, including `cargo run`, invalidate
signed ACTIVE metadata. Follow the HEX bootstrap requirements for initial migration and
`.ota.bin` uploads thereafter. The legacy commands below are retained for RC3
and earlier images only. Attach RTT to the exact retained ELF without programming;
do not use a flashing command merely to collect logs.

**M7 overwrites the Arduino bootloader.** Arduino USB uploading and double-reset
recovery require restoring that bootloader over SWD.

Release any debugger holding the probe. With both images built, flash **M4 then
M7**, verify and perform a full reset. CubeProgrammer requires an `.elf` extension:

```sh
cp target/thumbv7em-none-eabihf/release/m4 target/thumbv7em-none-eabihf/release/m4.elf
cp target/thumbv7em-none-eabihf/release/m7 target/thumbv7em-none-eabihf/release/m7.elf
STM32_Programmer_CLI -c port=SWD mode=UR reset=HWrst -w target/thumbv7em-none-eabihf/release/m4.elf -v
STM32_Programmer_CLI -c port=SWD mode=UR reset=HWrst -w target/thumbv7em-none-eabihf/release/m7.elf -v -rst
```

ELF addresses determine placement. Use sector-scoped flashing; do not mass erase
or supply a raw-binary address. For J-Link, select H747 dual-core support, not H743.

For ordinary probe-rs updates:

```sh
probe-rs download --chip STM32H747XI --speed 1000 target/thumbv7em-none-eabihf/release/m4
probe-rs download --chip STM32H747XI --speed 1000 target/thumbv7em-none-eabihf/release/m7
probe-rs reset --chip STM32H747XI
```

The stock dual-core target can time out if M4 remains held because M7 is missing
or faulting. Recover with CubeProgrammer connect-under-reset and matching images,
not a custom chip YAML. Never run two probe owners at once.

With matching M4 already flashed, display M7 RTT logs using:

```sh
cargo run -p m7 --release --features defmt
```

**This `cargo run` workflow flashes/reboots M7 and interrupts the live connection.**
Prefer USB-C serial status when diagnosing the running board.

`Embed.toml` selects the chip and SWD at 8 MHz; reduce speed for unreliable wiring.
The default profile runs after reset. The `debug` profile halts and opens GDB at
`127.0.0.1:1337`; continue execution to run the application.

### Editor debugging

Zed uses its managed rust-analyzer, formatting on save and package-specific Clippy
and build-script commands. To check M4, change `--package m7` to `--package m4` in
both `.zed/settings.json` overrides, then restart the managed language server.
The latest reported diagnostics refresh showed zero Rust errors. The exact Cargo
JSON macro-artifact path and loading of the dynamic library providing
`main_cortex_m`/`task` were verified. These checks do not establish complete HAL
semantic analysis: Cargo workspace metadata still merges incompatible core HAL
features. Separate package CLI checks remain authoritative. If diagnostics are
stale, restart Zed's managed language server; do not install another rust-analyzer,
hide diagnostics or split the workspace.

Run **Debug: start cargo-embed server (M7)**, then **M7: attach to cargo-embed
server**. CodeLLDB attaches to the same GDB endpoint; cargo-embed is not a DAP
server. Disconnect CodeLLDB before stopping the server. The debug-attachment
workflow remains hardware-unvalidated.

## Network diagnostics and API

M7 runs picoserve with three bounded HTTP workers on port 80, eight network socket
slots, and admission for at most two SSE streams. This leaves one HTTP worker for
commands and ordinary requests; excess stream requests receive 503. Each worker
owns an 8-KiB page buffer pair plus bounded TCP/HTTP buffers. M4's USB-C CDC link
is independent; a missing serial client must not stop HTTP.
The open `GigaUSB` AP is `192.168.4.1/24`; leasehund assigns
`192.168.4.100`–`192.168.4.131` with one-hour leases. It is neither an Internet
router nor a captive portal. Open `http://192.168.4.1/` from a separate client.
Do not change the development Mac’s Wi-Fi.

Prefer USB-C status to inspect the running board without rebooting: open
**GigaUSB Diagnostics** at **115200 baud**, then send
`{"command":"status"}` followed by a newline. Collect actual status and errors;
a DHCP lease alone does not prove HTTP transfer or browser rendering works.

### SDIO bounds-panic backport

With explicit user approval, `vendor/cyw43` backports the upstream CMD53
length correction to registry version 0.7.0. Both read and write partitioning
use the actual slice length, not the padded `Aligned` allocation size.
The root Cargo patch applies to both the application and `giga-r1`.
See `vendor/cyw43/PATCH.md` for provenance and regression tests.
Upstream already fixed this in Embassy commit
`a52524892bb7dd6128952a38c046dadcb952c7e3`; current handling lives in `sdio`.
Additional regression coverage was submitted in
https://github.com/embassy-rs/sdio/pull/35 (base branch `master`).
Remove the local patch when a compatible fixed dependency release is adopted.
Both patched images were subsequently flashed and verified. USB-C status reported
AP mode at `192.168.4.1` without a network error. This is startup evidence only:
HTTP transfer, browser rendering and sustained AP traffic remain NOT RUN.
A later USB endpoint `0x82` controller fault was observed; a short Start/Stop
retry enumerated the receiver without a new error, but the original fault remains
unresolved. Evidence is under `target/red-led-diagnostics.jsonl` and
`target/usb-red-led-retry.jsonl`.

Images built from `3a1aa13`, including the solid-ui USB-only dashboard and the
halt-deadline state recheck, were subsequently flashed M4 then M7, verified and
system-reset. USB-C status reported AP mode at `192.168.4.1`, no network error,
zero USB errors and the host stopped. Evidence is in
`target/latest-flash-status.jsonl`. This startup check does not validate USB
activity, on-board HTTP transfer/browser rendering or resolve the earlier fault.

Images built from `26d776b`, including the virtualized trace, bounded event
batches, device identification and scrollable details, were flashed M4 then M7,
verified and system-reset. Frontend checks passed with 35 unit tests and 31
Playwright tests; both logging-enabled release builds passed. USB-C startup
status reported AP mode at `192.168.4.1`, no network error, zero USB errors and
the host stopped. Evidence is in `target/virtualized-ui-flash-status.jsonl`.
This does not establish on-board browser rendering, USB activity or resolution
of the earlier controller fault.

The AP-only LED update in `89b462d` was flashed M4 then M7, verified and
system-reset. All 63 native Rust tests passed, including LED timing/priority and
AP readiness/error tests. M7 Clippy and separate per-core release builds passed
with and without logging. USB-C startup status reported AP mode at `192.168.4.1`,
no network error, zero USB errors and the host stopped. Evidence is in
`target/ap-led-flash-status.jsonl`. Physical observation of every LED pattern,
USB activity and on-board browser validation were not performed in this run.

### Red-LED disconnect cleanup investigation — 2026-11-21

USB-C status from the running image reported session 6 in error, host disabled
but still attached, 205 completed transfers, one USB error and zero capture drops.
AP status remained `192.168.4.1` with no network error. The saved endpoint `0x83`
diagnostic had `elapsed_us=10220`, HCINT `0`, HCCHAR `0x805C9840`, HCTSIZ
`0x00080040` and HPRT `0x00021008`. HPRT connection and enable bits were clear;
overcurrent was not asserted. Evidence: `target/red-blink-status.jsonl`.
A bounded non-resetting RTT attachment yielded no retained diagnostic output.

The driver could replace a disconnect with a controller error when cleanup
could not halt the channel. Halt classification now recognizes a disconnected
active channel before its timeout, and teardown powers off and invalidates
initialization so the next activation RCC-resets HS before channel reuse.
Idle channels need no extra halt; connected halt deadlines and overcurrent errors
are preserved. Five native regressions include the actual saved registers and
a latched disconnect during fast reconnect. All 57 M7 tests, Rust formatting,
M7 release Clippy and builds with/without logging passed. This patch has not
been flashed or hardware-tested. The initiating disconnect/link loss and any
separate connected-port halt fault remain unproven; do not call them resolved.

### SSE software validation — 2026-11-21

The event/trace SSE implementation passed all 120 native tests (21 shared,
74 M7, 25 M4), frontend formatting/lint/types, 68 web unit tests and 52 Chromium
browser tests against the real gzip bundle and a loopback streaming fixture.
Separate release Clippy and builds passed for each core with and without `defmt`.
Coverage includes independent subscribers, admission/drop cleanup, cursor wrap,
server filtering, cancelled reads/backoff, stalled connections, reboot-style
continuity resets and a reset frame lost before acknowledgment.

The logging-enabled ELF load ranges remain within their current flash banks;
M7 ends at `0x080E33F0` and M4 at `0x0811AEF4`. M7 static RAM ends at
`0x24072C90`, leaving about 53 KiB below the initial stack pointer. This is a
layout check, not proof against stack overflow. No heap or memory boundary changed.
The SSE images have not been flashed. On-board stream delivery, sustained USB/AP
traffic, slow-client recovery and concurrent-client responsiveness remain NOT RUN.
These checks do not resolve the initiating USB disconnect investigated above.

### Offline registry provisioning — 2026-11-22

With explicit one-time authorization to discard existing data, internal main
flash was erased and matching logging-enabled release images flashed M4 then M7,
verified and system-reset. External JEDEC `1f8901` commands were validated against
Renesas AT25SF128A/AT25QF128A datasheet Rev Q. A bounded RAM-only GPIO loader erased
the entire 16-MiB main array, verified every byte as `0xFF`, then programmed the
393,216-byte dashboard container at `0xF00000`, header last. A second full-array
comparison verified the exact image and `0xFF` everywhere else; host-side checks
validated all 4,096 sector CRCs in both passes. No security/OTP or option bytes
were changed. Internal readbacks before/after the final external operation match.

Container SHA-256 is
`1d9ae0a92e1ee51d8c2813d4783bef531fe34aefabbcd3c08385850e9c60ce7c`.
Exact flashed ELFs and evidence are under `target/qspi-readonly/`; its
`PROVISIONING-RESULT.md` records final results and superseded failed attempts.
Startup retained the expected validated asset header. USB-C reported AP
`192.168.4.1` without network error. Before the final external erase, the same
images/assets enumerated receiver `046d:c548`, configured address 1 and completed
41 transfers with zero USB errors and zero host-capture drops. After the final
reset the host was left stopped/disabled/detached with zero counters.

Software validation passed: 123 native Rust tests, 73 web unit tests, 55 Chromium
fixture tests, formatting/lint/types, separate per-core release Clippy and builds
with and without logging. On-board HTTP length/gzip/ETag/304, browser rendering,
slow/concurrent clients, missing/corrupt assets and sustained USB/AP coexistence
remain NOT RUN; a separate AP client is required. Do not treat successful startup
or local browser fixtures as those results. This does not resolve the historical
initiating USB disconnect or establish broad device compatibility.

### HTTP stack correction — 2026-11-22

After a dashboard failure report, live captures found both cores running, CDC
responding and CFSR/HFSR clear, not a panic halt. The exact flashed M7 ELF did
contain a 68,744-byte HTTP request-poll frame against only 54,156 bytes between
static RAM and the initial stack pointer. This proves a stack-corruption defect,
not that it caused the reported incident. Evidence is in `target/dashboard-hang/`.

HTTP now uses one picoserve dispatch service, borrowed worker buffers and in-place
SSE page construction. Three workers, two SSE admissions and eight sockets remain.
Both release variants' largest identified frame is 18,304 bytes; the identified
foreground SSE/page call chain totals 39,928 bytes. Logging-enabled static RAM now
ends at `0x2403B534`, leaving 281,292 bytes to the initial SP without linker changes.
This is not a formal worst-case bound for interrupts and indirect calls. Preserve
compiled-stack review when changing nested HTTP futures; static task allocation
and Clippy alone do not establish stack safety.

All 125 native tests, formatting, M7 release Clippy and builds with/without logging
passed. Matching logging images were flashed M4 then M7, verified and system-reset,
without external erases or option changes. Asset validation and CDC AP startup
passed, sampled CFSR/HFSR stayed clear; host was left stopped. Exact new ELFs and
logs are in `target/dashboard-hang/FIXED-FLASH-RESULT.md`. The development Mac's
unchanged route cannot reach the AP, so corrected on-board HTTP/browser behavior
still needs confirmation from a separate client. Do not call the reported failure
resolved from startup evidence alone.

### Routes

| Route | Request | Response |
| --- | --- | --- |
| `GET /` | Optional `If-None-Match` | QSPI-backed HTML, gzip, no-cache, ETag/304; 503 if assets invalid/missing |
| `POST /api/command` | `{command}` | 202 queued, 503 queue full |
| `GET /api/events` | Resume tokens, independent event/trace cursors and optional trace filters | SSE: `reset`, `events`, optional `trace`; comment heartbeats |
| `GET /api/trace?after=0` | Cursor and optional trace filters | `{records:[{sequence,record}], cursor, dropped}` |

JSON and SSE responses are uncompressed. SSE uses `Content-Type: text/event-stream`
and picoserve's `Cache-Control: no-cache`; finite trace responses use `no-store`.
Malformed/oversized request JSON is rejected; clients must not depend on
picoserve’s diagnostic error-body text.

`/api/events` uses picoserve's built-in SSE transport. Query fields are `after`,
`trace_after` (wrapping `u32`, default zero), `trace` (default false), optional
`client`, `attempt`, `resume` (at most 32 bytes each), and the trace filters below.
Unknown or invalid fields return 400. `events` frames carry the existing
`{records,cursor,dropped}` envelope; `trace` frames carry the sequence-bearing
trace envelope. Both contain at most three records and 4096 JSON bytes. The initial
events page is sent even if empty. Trace is opt-in and never narrows canonical
events. The JSON `/api/trace` route remains available for finite requests.

Each browser manual connection creates a 32-hex client token; every fetch creates
a fresh 32-hex attempt. The browser echoes `resume` only after processing a
`reset` frame containing `{"resume":"<attempt>"}`. M7 remembers two client/proof
pairs in private RAM, independently of active subscriber ownership. A matching
acknowledged proof resumes both supplied cursors. A missing/forgotten client or
mismatched proof forces a reset and zero cursors. Lost reset frames must force
another reset, never silently accept old cursors. A reboot or inactive-token
eviction therefore clears stale browser state without requiring persistent
firmware storage. These identifiers are not authentication. Clients omitting
attempt/proof start fresh and receive `{"resume":null}`.

Every subscriber has an independent, coalesced Embassy channel notification.
Complete-record publication and assembly-loss changes wake all active subscribers;
producers never await a browser. Dropping the stream releases its admission slot.
M7 services both cursors fairly for at most eight turns per batch, then yields;
when caught up it waits for notification or a two-second comment heartbeat.
Each complete SSE frame/heartbeat has a five-second write deadline. Slow readers
can lose bounded history; stream delivery is not lossless capture.

`/api/trace` is an additive HTTP route; IPC/UI records and protocol version are
unchanged. It scans at most the retained 64 board records and returns at most
three USB matches in a 4096-byte response. Optional parameters are exact
`endpoint` address (`u8`), `direction=in|out`, `kind=control|interrupt|bulk`,
`errors=true|false`, and `q` (at most 96 decoded UTF-8 bytes, trimmed,
ASCII-case-insensitive). Invalid parameters return 400. Search includes record
summaries, typed diagnostic fields, SETUP request names and hex bytes. An empty
SETUP on an idle/non-control diagnostic is not decoded as a request.

Server filtering preserves immediately adjacent compatible context/payload pairs,
including across page boundaries. Each match carries its original wrapping `u32`
sequence; exclusions advance the cursor without counting as loss or inventing
new adjacency. Generic errors without endpoint/kind metadata cannot satisfy those
scoped filters. Filtered-query `dropped` is a separate latest loss snapshot of
unavailable board records, not necessarily matching USB records; never combine it
with host or canonical event-stream counters.

Commands use serde's externally tagged representation:

```json
{"command":"start"}
{"command":"stop"}
{"command":"reset"}
{"command":"status"}
{"command":"storage_list"}
{"command":{"storage_read":{"file":0,"offset":128}}}
```

**202 is queue acceptance, not completion.** HTTP commands go directly to the
M7 host's local bounded queue; CDC commands travel M4 → M7. Execution produces
asynchronous events. `status` requests fresh M7 host status and a separate retained
M4 processor snapshot. There is no M4 round trip for HTTP Start/Stop/Reset or
storage execution. Start powers USB-A; browser Disconnect does not stop it.
Invalid command names are rejected during deserialization.

Storage uses an index from the most recent listing, not a path. Read responses
contain up to 128 bytes and identify index, offset, size and EOF. Downloads must
validate these before continuing. Listings are shared between clients, not
transactionally isolated. No writes are supported. Unsupported media, excessive
files/size and invalid offsets return storage-error events, not file data.

### Event delivery and loss

Each record is `{timestamp_ms, event}`; `event.type` identifies the UI record.
`UiEvent::Host` contains an externally tagged `UsbEvent`. Exact fields live in
`firmware/shared/src/usb/types.rs`; browser guards live in `web/src/lib/protocol.ts`.

- IPC frames are at most 288 bytes. M4 serializes each UI record into ordered,
  retried chunks; M7 publishes only complete records up to 1024 bytes.
- M7 retains 64 records. Each SSE page contains at most three; the server drains
  available pages fairly, then waits for publication rather than polling.
- Cursors wrap as `u32`. A future cursor restarts at retained history. Automatic
  reconnects retain acknowledged cursors; manual Connect starts at zero. Delivery
  is non-destructive and a continuity reset clears both cursor spaces.
- `dropped` combines records missed since the supplied cursor with cumulative
  assembly overflow. It is a **latest loss snapshot**, not a delta or globally
  cumulative total; do not sum repeated values.
- Host-capture drops, M4 queue drops and browser history eviction are separate.
  Under pressure, semantic records take priority over raw transfer/context
  records. Loss is counted; bounded queues do not promise lossless capture.

Snapshots retain topology, lifecycle, latest errors/diagnostics and storage
capability. File listings and file-data replies are live-only, preventing stale
chunks from satisfying a new read. Relist after reconnecting.

Transfer context precedes its raw packet; association requires adjacent compatible
records. PID is STM32 DPID encoding: `0=DATA0`, `2=DATA1`, `3=SETUP`. Diagnostics
retain pre-cleanup registers and include elapsed time/retries. Transfer ID zero
with empty SETUP denotes controller/idle context, not a real EP0 request.
These records omit handshakes, CRCs and wire timing.

All browser requests need deadlines covering body reads and external cancellation.
Initial status failure must not prevent event streaming; non-idempotent commands
must not be automatically retried. Trace filtering must not change USB scheduling.

## Browser state and trace behavior


`src/main.tsx` provides the QueryClient. TanStack retries and window-focus
refetching are disabled; only the idempotent SSE transport reconnects itself.

One long-lived event query owns a fetch-based SSE stream, not an EventSource or
an infinite-query page cache. TanStack's query AbortSignal is forwarded through
linked controllers to fetch, body reads and retry waits; a separate session
controller also cancels commands and downloads. Requests have eight-second header
and per-read idle deadlines, not an eight-second total stream lifetime. The parser
bounds each frame to 8192 encoded bytes, supports fragmented UTF-8/CRLF, and
validates records before delivering them or committing cursors. Transient failures
and EOF reconnect with 250-ms exponential backoff capped at five seconds; malformed
frames/pages or incompatible protocol fail explicitly. Reconnect resumes only
processed event/trace cursors and an acknowledged reset proof. A valid events page,
not just response headers, establishes Connected. Initial status failure does not
block the stream. Cancellation aborts reads, pending connections and backoff;
obsolete session/filter callbacks cannot mutate state. Queries and mutations use
`networkMode: 'always'` so browser Internet hints do not pause the local AP.

Dashboard data regions use Solid 2 `Loading` with a finite, manual-session readiness
promise, resolved after the first validated canonical events page (including an
empty page), or settled on cancellation/fatal disconnect. Do not read the
never-ending SSE query's `data` to drive loading: it would never resolve.
Loading boundaries reset on manual-session changes, not transient reconnects.
Query admission, continuity guards and connection/error controls use `latest`
reads where pending data must not delay cancellation or transport progress.
Host status, counters, topology/HID, diagnostic/storage and trace regions have
loading fallbacks. Connection/cancel controls, command controls and error notices
stay outside these boundaries. A loaded session retains its display during
transient reconnects; obsolete sessions cannot settle a newer readiness resource.

Storage listeners run immediately on validated canonical records. Actual stream
interruptions, continuity resets or increased canonical loss cancel downloads;
deliberate filter restarts preserve the canonical cursor/listeners. A reset clears
stale device/trace/loss state while preserving pause and filter choices. Histories
stay bounded outside the query cache. No browser event/trace polling timer remains.

Commands are mutations: HTTP **202 means queued, not executed**. Completion must
be observed in events. Queue-full/rejected commands report an error and are never
automatically retried. Contracts and queue limits are specified above; use the protocol version in shared.

### Trace and device state

- USB trace history retains the latest **500 validated USB records**: transfers,
  transfer contexts, diagnostics and typed host errors. Network, status, lifecycle
  and semantic updates still update dashboard state but do not enter trace history
  or exports. Browser-local arrival sequence preserves original context/payload
  adjacency across omitted updates. Display is newest-first; JSON exports are
  oldest-first. Exports can contain sensitive input.
- The USB trace follows solid-ui's data-table pattern using
  TanStack Table core through the local Solid 2 adapter over the normal table components. Enable only relevant
  column visibility controls: Time, Endpoint and Transfer may be hidden; Details
  remains required. Keep server-side filtering and chronological order; do not
  add client sorting/filtering, pagination or selection without a concrete need.
  Other descriptor/storage tables use the ordinary table components.
- Trace rows use TanStack Virtual core through the local Solid 2 adapter with dynamic height measurement and
  stable sequence/transfer keys. Preserve the visible record offset when streaming
  prepends new records; fall back to a retained neighbor if that record is evicted.
  Expansion state is bounded by retained history. Split large transfer groups
  into bounded render rows without changing context association or exports.
- Device details are height-bounded and keyboard-scrollable. Device identification
  is an offline VID/PID/class inference or reported storage inquiry text, not
  authenticated make/model detection. Label guesses and retain raw descriptors.
- **Pause display** stops rendering, not reads or capture. **Clear trace** clears
  browser history only. Disconnect leaves history exportable; reconnect starts a
  fresh session and replays available board history.
- Endpoints belong to an interface/alternate setting. Partial topology remains
  inspectable after failure; a new device session clears stale state.
- Filters and search run on M7, not by matching browser history. One SSE stream
  multiplexes unfiltered `events` for state/storage/full exports and optional
  server-selected `trace` frames with an independent cursor. Filter changes
  debounce for 200 ms, reset only filtered history/cursor, and replace the stream
  while preserving canonical progress and the reset proof. Filtered history is
  bounded to 500 records; server batches use the same eight-turn fairness budget.
  Searches cover retained board history, not older browser-only records. Filters
  are disabled while paused or disconnected.
- Endpoint filters match the full decimal address exactly (`0` differs from
  `128`); IN is device-to-host, OUT is host-to-device. Control, interrupt and bulk
  filter the transfer kind when context provides it; missing context is not
  guessed. Only originally adjacent compatible context/payload records associate,
  including wrapping server sequence IDs, then group by session/transfer ID.
- SETUP decoding covers standard and HID/MSC requests. Expanded records show raw
  bytes, PID, timing/retries and failure snapshots. These are completed host-side
  transfers, not passive wire capture, handshakes, CRCs or bus timing.
- Host capture drops, M4 processing drops and the latest transport-loss snapshot
  are separate metrics. Transport loss is not repeatedly summed. Increased loss
  requests a bounded/rate-limited status refresh; it does not recover lost trace.

### Read-only storage

The storage card appears after a real capability event. List the FAT32 root,
then download a regular file up to **64 KiB**. Larger files are rejected by firmware,
not silently truncated. Only 8.3 aliases, up to 32 entries and no recursion/writes
are supported; see USB correctness and tracing above for remaining bounds.

One download runs at a time. Each request asks for at most 128 bytes, matched by
file index, offset and total size. The listener is installed before submission
because data may arrive before the HTTP acceptance response. Both acceptance and
valid data are required. Chunks have a ten-second response deadline; disconnect,
USB session changes, Stop or errors fail the operation. Concurrent clients share
one listing/index space; do not relist while another client downloads.

## Recorded validation evidence

These are historical results from 2026-11-20, not validation of later edits.
Compilation, flash verification, HTTP transfer, browser rendering and USB operation
are separate checks. These records include removed station/persistence features
and the former flash reservation; they are historical evidence, not active policy.

### Full flash erase and frontend test migration — 2026-11-20

- **PASS, erase:** explicitly requested full internal-flash erase completed through
  CubeProgrammer. Read back `0x08000000..0x08200000`; all 2 MiB were `0xFF`.
  The Arduino bootloader, applications and old credentials in main flash are gone.
  No firmware was reflashed afterward; no option-byte changes were requested.
- **PASS, software:** 25 Vitest unit tests and seven Playwright Chromium tests,
  including axe accessibility checks, against the built gzip dashboard with local
  API fixtures. Formatting, ESLint, TypeScript and production build passed.
- **CONFIRMED defect:** the frozen board's saved stack resolved to the cyw43
  CMD53 read bounds check. `size_of_val` includes `Aligned` padding, so block
  partitioning can exceed the underlying slice length. The earlier committed and
  current lockfiles both use registry cyw43 0.7.0 with the same checksum. Earlier
  HTTP success does not establish that all packet-length cases were safe.
- **NOT FIXED:** AP-only mode removes provisioning but does not remove this SDIO
  defect. No vendored dependency or registry edits remain. An upstream-compatible
  fix and real AP/HTTP revalidation are still required.

### Ownership and accessibility refactor — 2026-11-20

- **PASS, software:** 69 native tests (20 shared, 33 M7, 16 M4), 35 frontend
  tests, formatting, lint/type checks, separate release Clippy with/without
  logging, and both release builds. Neither ELF overlaps credential flash.
- **PASS, flash:** matching refactored images programmed, verified and reset.
- **PASS, limited hardware:** the receiver enumerated four interfaces/endpoints,
  configured address 1, and produced a boot-keyboard report: 41 completed packets,
  zero USB errors. Raw trace/context loss: 29 records. Stop returned disabled /
  detached without an erroneous cancellation diagnostic. Evidence is in
  `target/usb-refactor-validation.jsonl`. No lossless capture claim.
- **PASS, local accessibility audit:** axe-core 4.14.0 found no violations in
  tested empty, form-error, populated trace/storage and malformed-response states.
  Keyboard focus and accessible button names were checked in isolated Chrome.
  Some scrolled trace contrast checks were inconclusive and need manual review;
  this is not full WCAG certification or hardware-browser validation.
- **NOT RUN:** broader device compatibility, real storage integrity, current-image
  Wi-Fi handoff/persistence, and visual verification of every RGB pattern.

Earlier sections below retain their original counts and module layout. They do
not validate subsequent edits.

### Persistence integration — 2026-11-20

- **PASS, software:** 67 shared Rust tests, 30 frontend tests, formatting, ESLint,
  TypeScript, separate release Clippy with/without logging, and release builds.
  Simulated flash tests cover torn writes/erases, page rollover and subsequent
  recovery/saves; they are not hardware power-loss or ECC evidence.
- **PASS, layout:** inspected both ELF load ranges; none intersects
  `0x081C0000..0x08200000`. M4 application flash ends at `0x081C0000` (768 KiB).
- **PASS, flash/startup:** both matching images programmed and verified without
  mass erase. After reset, USB-C diagnostics reported setup mode at
  `192.168.4.1`, runtime MAC `DC:FE:23:68:94:E1`. This differs from the
  configured NVRAM fallback in that historical build.
- **NOT RUN:** successful real credential write, saved-network boot without AP,
  wrong/unavailable-network fallback, unchanged-write suppression on hardware,
  update preservation of an existing record, and concurrent USB/network continuity
  during bank-2 writes/erase. These require a separate provisioning client and
  known test router; the development Mac's Wi-Fi was not changed.

### Recorded v8 results — 2026-11-20

- **PASS, software:** 57 Rust tests, 28 frontend tests, Rust/Prettier formatting,
  ESLint, TypeScript, per-core release Clippy with and without logging, and both
  release builds with logging.
- **PASS, flash:** both matching v8 images programmed, verified and system-reset.
- **PASS, limited hardware:** repeated the receiver enumeration through USB-C:
  four interfaces, four associated endpoints, five complete report-descriptor
  chunks, configuration at address 1, boot-keyboard decoding and 41 packets.
  USB errors: 0. Lost raw trace/context records: 20; no lossless claim.
- **PASS, stopped state:** Stop followed by Status reported `enabled:false`,
  `attached:false`. No electrical VBUS measurement.
- Evidence: `target/usb-v8-validation.jsonl`. v8 browser rendering, actual failed
  transfers, real storage, non-boot semantic input and network handoff/recovery
  scenarios remain NOT RUN. Historical v7 browser fixtures below are not v8
  browser evidence.

### Recorded v7 results — 2026-11-20

- **PASS, software:** frontend formatting/lint/type checking, 28 frontend tests,
  Rust formatting, per-core release Clippy, 57 shared Rust tests, and both release
  builds. Release checks with logging disabled also passed during integration.
- **PASS, flash:** matching protocol-v7 M4 and M7 images programmed and verified
  with CubeProgrammer, followed by a full system reset.
- **PASS, limited hardware:** USB-C commands exercised the real four-interface
  Logitech receiver `046D:C548`. It enumerated full-speed, configured address 1 /
  configuration 1, published all four interface/endpoint associations, complete
  54-byte and 429-byte `0x22` report descriptors for interfaces 2/3, and an eight-byte
  boot-keyboard report. Final status: 41 completed packets, zero USB errors.
- **LIMIT observed:** the enumeration burst lost 22 expendable raw trace/context
  records. Semantic records survived priority queueing. This is not lossless
  capture. Evidence from this local run is under `target/usb-v7-validation.jsonl`.
- **PASS, stopped state:** a subsequent status query reported `enabled:false`,
  `attached:false`; USB-A was left stopped after testing. No electrical VBUS
  measurement was made.
- **PASS, local browser fixture only (v7):** the actual gzip bundle rendered dark in
  isolated Chrome; queries, interface grouping, decoded trace filters, partial
  topology after failure, and a 301-byte download assembled as 128/128/45 bytes
  worked. This is not on-board HTTP or real-media validation.
- **NOT RUN:** real keystroke/mouse transitions, directly attached low-speed
  mouse, non-boot semantic input, physical disconnect/recovery and STALL
  injection, real mass-storage/checksum tests, and current-image Wi-Fi handoff,
  DHCP failure, link-loss recovery and multiple-client scenarios.

## Hardware regression procedures — NOT RUN

Record commit, protocol, bundle/image identifiers, board/power/probe, peripheral
VID/PID/model/speed, client/browser, steps, expected and observed results,
elapsed time and sanitized evidence. Mark each check PASS/FAIL/NOT RUN and keep
host, M4 and browser loss counters separate. Never retain sensitive input. Historical partial checks do not complete these procedures.

Before flashing, run the build checks above and logging-disabled release builds
for each core separately. Inspect both ELF load ranges and linker maps against
the current memory layout. Retain verification output and use the flashing
procedure above.

### Safe hardware setup


- Use a separate phone/laptop for AP and browser tests. **Do not change the
  development Mac's Wi-Fi.** Never connect USB-A to another computer.
- Respect board/peripheral power limits; use non-sensitive test keystrokes.
- Boot without Start: expect USB-A VBUS off. Record observation/measurement.
- Save real event exports and diagnostics, not fixture data presented as captures.

### Real-device matrix — each row NOT RUN

| Device | Exercise | Expected evidence |
| --- | --- | --- |
| Full-speed keyboard | Start, press/release keys and modifiers | Speed, descriptors, address/configuration, correct transitions without stuck keys |
| Direct low-speed mouse | Move both directions, click, wheel if supported | Low-speed enumeration, signed relative axes/buttons, no hub-specific configuration |
| Composite keyboard/mouse receiver | Exercise each supported interface and report ID | Up to four HID interfaces polled; independent input state and correct report routing |
| Unsupported device/layout | Attach a hub, unsupported class or out-of-subset HID | Explicit unsupported/error evidence; no invented input or controller hang; partial topology retained |
| FAT32 flash drive | List root and read known files | BOT capacity, FAT32 mount, bounded listing, exact bytes/length/checksum; see below |

Limits to test, not broad compatibility promises: one directly attached low/full-
speed root device, one active host channel, configuration/report descriptors up
to 1024 bytes. HID supports boot keyboard/mouse and a bounded non-boot keyboard/
mouse subset with report IDs and relative axes: at most four HID interfaces,
64 fields total per parsed layout across at most eight reports. Arbitrary HID,
absolute axes, general composites and hubs are not supported.

### Lifecycle, traces and diagnostics — NOT RUN

1. Start with no device; attach, exercise input, unplug during activity, reattach.
   Repeat Stop/Start and Reset while active and idle. Expected: bounded recovery,
   correct lifecycle/session state, no stale input or storage selection, VBUS off
   after Stop, and a fresh enumeration after restart/reset.
2. Disconnect/reconnect only the browser. Expected: board operation continues;
   cursor polling resumes with explicit bounded-history loss where applicable.
3. Exercise each available trace filter with known control, interrupt and bulk
   activity; clear filters and export. Expected: matching visible records, no
   fabricated packets, and no change to USB scheduling from display filtering.
   Verify session/transfer/endpoint correlation, stage, elapsed time and retries;
   successful packet bytes/PID must agree with the transfer, at most 64 bytes per
   record. NAK retries must not flood queues. This is not handshake/CRC/timing capture.
4. For a real unsupported/failing enumeration, save the last successful descriptor
   and diagnostic: error, SETUP bytes, session/transfer ID, endpoint, Setup/Data/
   Status stage, `elapsed_us`, `retries` and controller snapshots. Expected: partial topology remains
   inspectable after failure rather than disappearing; a new session clears stale
   context. Do not induce electrical faults to manufacture a failure.
5. Poll slowly and use multiple clients under input/storage traffic. Expected:
   responsive commands, bounded queues and distinct loss metrics; 202 indicates
   acceptance only. Retain completion/error records to establish execution.

### Read-only storage — NOT RUN

Use an existing, backed-up, non-sensitive FAT32 test drive and ordinary test data.
**Never format a user's disk or modify it to force fragmentation.** No automated
installed scripts are required. Choose a known small file and an already
fragmented file (record independently verified cluster layout if available).
If no fragmented specimen exists, leave that case NOT RUN.

Supported: BOT/SCSI LUN 0, 512-byte sectors, MBR FAT32 or FAT32 superfloppy,
root 8.3 aliases, at most 32 entries, files at most 64 KiB. LFN entries are skipped;
subdirectories can be listed but not opened. Root scan is capped at 32 sectors,
chains at 128 distinct clusters; filesystem work has a 30-second budget checked
between complete BOT commands. No writes, formatting, exFAT, FAT16, GPT,
subdirectory traversal or multi-LUN support is promised.

1. Before attachment, record names, byte lengths and SHA-256 of known files using
   ordinary read-only host tools (for example `shasum -a 256 /path/to/SMALL.TXT`).
   Keep the manifest outside the test drive; avoid host tools that write metadata.
2. Start, retain capacity/mount events, request root listing, then read the small
   and fragmented files. Reassemble returned data in offset order, retain exact
   bytes outside the drive, compare lengths and SHA-256 with the manifest.
   Expected: byte-for-byte agreement, explicit completion, no missing/duplicate
   chunks silently accepted. Test empty and 64-KiB files if already available.
3. With existing suitable media/data, request a directory, file above 64 KiB,
   invalid selection/offset, and unsupported volume. Expected: explicit bounded
   errors, no hang or falsely successful partial file. Boundary cases without
   suitable safe media remain NOT RUN; malformed-media fixtures are host tests.
4. Unplug or Stop during a read, then reconnect and list again. Expected: bounded
   cancellation/error and fresh selection; no stale file chunks treated as new.
5. Inspect SCSI command evidence: only inquiry, readiness, request-sense, capacity
   and READ(10), plus BOT recovery as needed; no WRITE/FORMAT commands. Recheck
   original file checksums after testing with a read-only host workflow. Unchanged
   files alone do not prove no writes; retain command evidence too.

### AP/HTTP with a separate client — NOT RUN

Use a separate phone/laptop; do not change the development Mac’s Wi-Fi.
The open AP and unauthenticated HTTP expose board control and trace data.

- Cold boot: confirm `GigaUSB`, a DHCP lease and access to `192.168.4.1`.
- Verify `/` is HTML with `Content-Encoding: gzip`; JSON is uncompressed.
  Record HTTP transfer and browser rendering separately.
- Confirm event polling starts after initial status failure, requests have
  deadlines, and connecting can be cancelled.
- With two clients, check independent cursors, bounded loss reporting and
  responsive commands; do not assume client isolation.

Current-image AP/HTTP hardware validation, broader HID interoperability and
real-media storage integrity remain NOT RUN. Historical fixtures and receiver
results do not validate the current images.
