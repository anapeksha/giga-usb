# GigaUSB

**A USB workbench for the Arduino GIGA R1 WiFi.**

Plug in a peripheral. Open the dashboard. Explore its descriptors, HID input and
completed USB transfers—without an Internet connection.

## What you can do

- **Inspect devices** — explore interfaces and endpoints, with a built-in offline
  USB ID database for likely manufacturer and product identification.
- **Follow transfers** — search and filter live host-side traces, expand details
  and export records for analysis.
- **Read files** — browse a FAT32 drive’s root and download files, read-only.
- **Bridge input** — explicitly forward supported boot-keyboard and mouse input
  to a computer over USB-C. Forwarding is off by default.
- **Stay local** — use the dashboard on your Wi-Fi network or the board’s setup
  access point, with USB-C serial diagnostics alongside it.

## Use it

With compatible firmware and dashboard assets installed:

1. Power the GIGA and join **GigaUSB** from a separate phone or laptop.
2. Open **[192.168.4.1](http://192.168.4.1/)** and select **Connect**.
3. Plug a supported peripheral into **USB-A**, then select **Start**.
4. Explore the dashboard. Select **Stop** to turn off USB-A power.

In **Wi-Fi**, save a network for future boots. GigaUSB tries it first and falls
back to its setup AP if connection fails; find its station IP through USB-C status
or your router. Wi-Fi handoff and persistence remain hardware-unqualified.

Disconnecting the dashboard does not stop the host. **Never connect the USB-A
host port to another computer.** The open Wi-Fi network and HTTP interface are
for trusted environments, including access from your LAN. Saved Wi-Fi credentials
are not encrypted; traces and exports can contain sensitive input.

## Know the limits

GigaUSB is an **active USB host, not a passive sniffer**. It observes its own
transactions—not traffic between two external devices, handshakes, CRCs or wire timing.

Support is experimental: one directly attached low/full-speed device, bounded
HID layouts, and read-only FAT32 root access with 8.3 filenames and files up to
**64 KiB**. Hubs, general USB-class support and subfolder browsing are not supported.
Hardware validation remains partial.

**OTA is experimental and not yet hardware-qualified.** First-time installation
requires SWD, and the complete HEX programming path is still under qualification.
See the [engineering guide](AGENTS.md) before building, installing or updating.

---

[Changelog](CHANGELOG.md) · [Engineering & development](AGENTS.md) ·
[USB database notices](USB-IDS-LICENSE.txt)
