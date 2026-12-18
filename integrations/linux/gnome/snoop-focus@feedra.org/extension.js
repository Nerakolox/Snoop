import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const SERVICE = 'org.feedra.Snoop.Focus';
const OBJECT_PATH = '/org/feedra/Snoop/Focus';
const EMPTY = ['', ''];
const DESKTOP_ID = /^([A-Za-z0-9_][A-Za-z0-9_.-]{0,254})\.desktop$/;
const APP_NAME = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._+()'’-]{0,254}$/u;

function focusedApp() {
    try {
        const {sessionMode, screenShield} = Main;
        if (sessionMode.isLocked !== false || sessionMode.isGreeter ||
            screenShield?.locked !== false || screenShield.active !== false)
            return EMPTY;

        const window = global.display.focus_window;
        if (!window)
            return EMPTY;

        const app = Shell.WindowTracker.get_default().get_window_app(window);
        const info = app?.get_app_info();
        const appId = info?.get_id()?.match(DESKTOP_ID)?.[1];
        if (!appId || appId === 'unknown.bundle.id' || appId.endsWith('.desktop'))
            return EMPTY;

        const name = info.get_locale_string('Name');
        if (!name || !APP_NAME.test(name) || / -\S/.test(name) ||
            new TextEncoder().encode(name).length > 255)
            return EMPTY;

        return [appId, name];
    } catch {
        return EMPTY;
    }
}

function sendUpdate(connection, focus) {
    connection.call(SERVICE, OBJECT_PATH, SERVICE, 'Update',
        new GLib.Variant('(ss)', focus), GLib.VariantType.new('()'),
        Gio.DBusCallFlags.NO_AUTO_START, 1000, null, (source, result) => {
            try {
                source.call_finish(result);
            } catch {
                return;
            }
        });
}

export default class SnoopFocusExtension extends Extension {
    enable() {
        if (GLib.getenv('XDG_SESSION_TYPE') !== 'wayland')
            return;

        const watchId = Gio.bus_watch_name(Gio.BusType.SESSION, SERVICE,
            Gio.BusNameWatcherFlags.NONE,
            connection => {
                if (this._watchId === watchId)
                    this._startReporting(connection);
            }, () => {
                if (this._watchId === watchId)
                    this._stopReporting();
            });
        this._watchId = watchId;
    }

    _startReporting(connection) {
        this._connection = connection;
        const update = () => sendUpdate(connection, focusedApp());
        this._focusId = global.display.connect('notify::focus-window', update);
        this._sessionId = Main.sessionMode.connect('updated', update);
        this._lockId = Main.screenShield?.connect('locked-changed', update);
        this._activeId = Main.screenShield?.connect('active-changed', update);
        this._heartbeatId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 2, () => {
            update();
            return GLib.SOURCE_CONTINUE;
        });
        update();
    }

    _stopReporting() {
        if (!this._connection)
            return;

        GLib.Source.remove(this._heartbeatId);
        global.display.disconnect(this._focusId);
        Main.sessionMode.disconnect(this._sessionId);
        Main.screenShield?.disconnect(this._lockId);
        Main.screenShield?.disconnect(this._activeId);
        this._connection = null;
    }

    disable() {
        if (!this._watchId)
            return;

        Gio.bus_unwatch_name(this._watchId);
        this._watchId = null;
        const connection = this._connection;
        this._stopReporting();
        if (connection)
            sendUpdate(connection, EMPTY);
    }
}
