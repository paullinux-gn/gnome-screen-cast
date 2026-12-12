/* SPDX-License-Identifier: GPL-3.0-or-later */
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import NM from 'gi://NM';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as QuickSettings from 'resource:///org/gnome/shell/ui/quickSettings.js';
import {getMixerControl} from 'resource:///org/gnome/shell/ui/status/volume.js';

const ICON = 'video-display-symbolic';
const SCAN_DURATION = 30;

const CastIndicator = GObject.registerClass(
class CastIndicator extends QuickSettings.SystemIndicator {
    constructor() {
        super();

        this._lifetime = new Gio.Cancellable();
        this._mixer = getMixerControl();
        this._mixer.connectObject('stream-added', () => this._routeAudio(), this);

        this._icon = this._addIndicator();
        this._icon.icon_name = ICON;
        this._icon.hide();

        this._toggle = new QuickSettings.QuickMenuToggle({
            title: 'Screen Cast',
            iconName: ICON,
            toggleMode: false,
        });
        this.quickSettingsItems.push(this._toggle);
        this._toggle.menu.setHeader(ICON, 'Screen Cast');
        this._displays = new PopupMenu.PopupMenuSection();
        this._toggle.menu.addMenuItem(this._displays);
        this._toggle.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._scanAction = this._toggle.menu.addAction('Search for displays', () => this._scan());
        this._stopAction = this._toggle.menu.addAction('Stop casting', () => this._stop());
        this._toggle.connect('clicked', () => this._toggle.menu.open());
        this._toggle.menu.connect('open-state-changed', (_menu, open) => {
            if (open && !this._process)
                this._scan();
        });

        this._setStatus('Loading…');
        NM.Client.new_async(this._lifetime, (_source, result) => {
            if (this._lifetime.is_cancelled())
                return;
            try {
                this._network = NM.Client.new_finish(result);
                this._network.connectObject(
                    'device-added', () => this._watchDevices(),
                    'device-removed', () => this._watchDevices(), this);
                this._watchDevices();
                this._setStatus('');
                if (this._toggle.menu.isOpen)
                    this._scan();
            } catch (error) {
                this._setStatus('NetworkManager unavailable');
                console.error(error);
            }
        });
    }

    _watchDevices() {
        for (const device of this._devices ?? [])
            device.disconnectObject(this);
        this._devices = this._network.get_devices().filter(device => device instanceof NM.DeviceWifiP2P);
        for (const device of this._devices) {
            device.connectObject(
                'peer-added', () => this._render(),
                'peer-removed', () => this._render(), this);
        }
        this._render();
    }

    _setStatus(status) {
        this._status = status;
        this._toggle.subtitle = status;
        this._render();
    }

    _render() {
        this._displays.removeAll();
        this._stopAction.visible = !!this._process;
        this._scanAction.visible = !this._process;
        this._scanAction.setSensitive(!!this._devices?.length && !this._scanTimer);
        if (this._process) {
            this._displays.addMenuItem(new PopupMenu.PopupMenuItem(this._displayName, {reactive: false}));
            return;
        }

        const seen = new Set();
        for (const device of this._devices ?? []) {
            for (const peer of device.get_peers()) {
                const address = peer.get_hw_address();
                if (seen.has(address) || !peer.get_wfd_ies()?.get_size())
                    continue;
                seen.add(address);
                this._displays.addAction(this._peerName(peer), () => this._start(device, peer));
            }
        }
        if (!seen.size) {
            const message = this._status || (this._devices?.length
                ? 'No Miracast displays found'
                : 'Wi-Fi Direct unavailable');
            this._displays.addMenuItem(new PopupMenu.PopupMenuItem(message, {reactive: false}));
        }
    }

    _peerName(peer) {
        return peer.get_name()?.replace(/^\[TV\]\s*/, '') || 'Wireless display';
    }

    _scan() {
        if (!this._devices?.length || this._scanTimer || this._process)
            return;

        this._scanTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, SCAN_DURATION, () => {
            this._scanTimer = 0;
            this._setStatus('');
            return GLib.SOURCE_REMOVE;
        });
        this._setStatus('Searching…');

        for (const device of this._devices) {
            device.start_find(null, this._lifetime, (source, result) => {
                try {
                    source.start_find_finish(result);
                } catch (error) {
                    if (!this._lifetime.is_cancelled())
                        console.debug(`Screen Cast discovery: ${error.message}`);
                }
            });
        }
    }

    _start(device, peer) {
        if (this._process)
            return;

        const backend = GLib.build_filenamev([GLib.get_user_data_dir(), 'screen-cast', 'stream']);
        const devicePath = encodeURIComponent(NM.Object.prototype.get_path.call(device));
        const peerPath = encodeURIComponent(peer.get_path());
        const uri = `gnome-network-displays://sink?protocol=3&device=${devicePath}&peer=${peerPath}`;
        const launcher = new Gio.SubprocessLauncher({
            flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_MERGE,
        });
        launcher.setenv('SCREEN_CAST_SHELL', '1', true);
        let process;
        try {
            process = launcher.spawnv([backend, uri]);
        } catch (error) {
            this._setStatus('Casting service unavailable');
            Main.notify('Screen Cast', 'The casting service could not be started.');
            console.error(error);
            return;
        } finally {
            launcher.close();
        }

        if (this._scanTimer) {
            GLib.source_remove(this._scanTimer);
            this._scanTimer = 0;
        }
        this._process = process;
        this._displayName = this._peerName(peer);
        this._previousAudio = this._mixer.get_default_sink();
        this._wasStreaming = false;
        this._stopping = false;
        this._setStatus('Choose what to share');
        Main.panel.closeQuickSettings();

        const output = new Gio.DataInputStream({base_stream: process.get_stdout_pipe()});
        this._readOutput(output, process);
        process.wait_async(null, (source, result) => {
            source.wait_finish(result);
            if (this._lifetime.is_cancelled())
                return;

            this._restoreAudio();
            this._process = null;
            this._icon.hide();
            this._toggle.checked = false;
            const failed = !this._stopping && !this._wasStreaming;
            this._setStatus(failed ? 'Connection ended' : '');
            if (failed)
                Main.notify('Screen Cast', `Could not start casting to ${this._displayName}.`);
        });
    }

    _readOutput(output, process) {
        output.read_line_async(GLib.PRIORITY_DEFAULT, this._lifetime, (source, result) => {
            try {
                const [line] = source.read_line_finish_utf8(result);
                if (line === null || this._process !== process || this._lifetime.is_cancelled())
                    return;

                if (line.startsWith('SCREEN_CAST_AUDIO ')) {
                    this._audioName = line.slice('SCREEN_CAST_AUDIO '.length);
                    this._routeAudio();
                } else if (line === 'SCREEN_CAST_STATE ND_SINK_STATE_STREAMING') {
                    this._wasStreaming = true;
                    this._icon.show();
                    this._toggle.checked = true;
                    this._setStatus('Casting');
                } else if (line.startsWith('SCREEN_CAST_STATE ND_SINK_STATE_WAIT_')) {
                    this._setStatus('Connecting…');
                } else if (/warning|critical|failed/i.test(line)) {
                    console.warn(`Screen Cast: ${line}`);
                }

                this._readOutput(output, process);
            } catch (error) {
                if (!this._lifetime.is_cancelled())
                    console.error(error);
            }
        });
    }

    _routeAudio() {
        if (!this._audioName)
            return;
        const sink = this._mixer.get_sinks().find(stream => stream.get_name() === this._audioName);
        if (sink && !this._routedAudio) {
            this._routedAudio = true;
            this._mixer.set_default_sink(sink);
        }
    }

    _restoreAudio() {
        if (this._previousAudio && this._mixer.get_default_sink()?.get_name() === this._audioName) {
            const previous = this._mixer.get_sinks().find(
                stream => stream.get_name() === this._previousAudio.get_name());
            if (previous)
                this._mixer.set_default_sink(previous);
        }
        this._previousAudio = null;
        this._audioName = null;
        this._routedAudio = false;
    }

    _stop() {
        if (!this._process || this._stopping)
            return;
        this._stopping = true;
        this._setStatus('Stopping…');
        this._process.send_signal(15);
    }

    destroy() {
        this._lifetime.cancel();
        if (this._scanTimer)
            GLib.source_remove(this._scanTimer);
        this._process?.send_signal(15);
        this._restoreAudio();
        for (const device of this._devices ?? [])
            device.disconnectObject(this);
        this._network?.disconnectObject(this);
        this._mixer.disconnectObject(this);
        this._toggle.destroy();
        super.destroy();
    }
});

export default class ScreenCastExtension extends Extension {
    enable() {
        this._indicator = new CastIndicator();
        Main.panel.statusArea.quickSettings.addExternalIndicator(this._indicator);
    }

    disable() {
        this._indicator?.destroy();
        this._indicator = null;
    }
}
