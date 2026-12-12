# GNOME Screen Cast

GNOME Screen Cast adds a **Screen Cast** tile to GNOME Shell Quick Settings. Select a Miracast TV, then choose a screen or window in GNOME's sharing dialog. The extension selects the cast audio output and provides a **Stop casting** action.

The project has two parts. The Shell extension discovers Wi-Fi Direct displays via NetworkManager and controls a headless streaming helper. The helper uses the GNOME Network Displays Miracast engine and runs independently of the GNOME Network Displays desktop app or Flatpak.

## Requirements

- GNOME Shell 51, NetworkManager with Wi-Fi Direct support, a screen-sharing portal, and PipeWire with PulseAudio compatibility.
- The [upstream build dependencies](README.upstream.md#build), plus the GStreamer runtime plugins for PipeWire, H.264, and AAC. Development and testing used CachyOS.
- A Miracast receiver. Casting was confirmed with a Samsung Q60 Series (49″).

## Build and install

Run these commands from the repository root:

```bash
meson setup build -Dbuild_app=false -Dfirewalld_zone=false
meson compile -C build gnome-network-displays-stream
install -Dm755 build/src/gnome-network-displays-stream \
  "${XDG_DATA_HOME:-$HOME/.local/share}/screen-cast/stream"
gnome-extensions pack --out-dir=build extension
gnome-extensions install build/screen-cast@paullinux-gn.github.com.shell-extension.zip
```

Sign out and back in so GNOME Shell discovers the extension. Enable **Screen Cast** in Extensions, then open it in the top-right system menu.

On systems with a firewall that drops incoming traffic, the Wi-Fi Direct interface needs inbound DHCP (UDP 67 from UDP 68) and Miracast control traffic (TCP 7236). Scope rules to the Wi-Fi Direct interface. The interface and subnet depend on your network configuration.

## Upstream

The streaming engine is based on [GNOME Network Displays](https://gitlab.gnome.org/GNOME/gnome-network-displays). Upstream history and licensing are included. See [COPYING](COPYING) and the [upstream README](README.upstream.md). The Shell extension is licensed under GPL-3.0-or-later.
