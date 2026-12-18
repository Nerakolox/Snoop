import QtQuick
import org.kde.kwin 3.0 as KWinComponents

Item {
    id: root

    readonly property string destination: "org.feedra.Snoop.Focus"
    property bool checking: false
    property bool pending: false

    function validId(value) {
        if (typeof value !== "string" || value.length > 255)
            return ""
        const appId = value.replace(/\.desktop$/i, "")
        return /^[A-Za-z0-9_][A-Za-z0-9_-]*(\.[A-Za-z0-9_][A-Za-z0-9_-]*)*$/.test(appId) ? appId : ""
    }

    function activeAppId() {
        const window = KWinComponents.Workspace.activeWindow
        if (!window || window.deleted || window.minimized || window.specialWindow
                || !(window.normalWindow || window.dialog))
            return ""
        const appId = validId(window.desktopFileName) || validId(window.resourceClass)
        return /(^|\.)kscreenlocker(_greet)?$/i.test(appId) ? "" : appId
    }

    function send(appId) {
        if (!updateCall.service)
            return
        const name = appId.slice(appId.lastIndexOf(".") + 1)
        updateCall.arguments = [appId, name.charAt(0).toUpperCase() + name.slice(1)]
        updateCall.call()
    }

    function refresh() {
        if (checking) {
            pending = true
            return
        }
        checking = true
        if (updateCall.service)
            lookup.call()
        else
            availability.call()
    }

    function complete(unlocked) {
        checking = false
        if (pending) {
            pending = false
            refresh()
            return
        }
        send(unlocked ? activeAppId() : "")
    }

    KWinComponents.DBusCall {
        id: availability
        service: "org.freedesktop.DBus"
        path: "/org/freedesktop/DBus"
        dbusInterface: "org.freedesktop.DBus"
        method: "NameHasOwner"
        arguments: [root.destination]
        onFinished: function(reply) {
            if (reply[0] === true)
                lookup.call()
            else
                root.complete(false)
        }
        onFailed: root.complete(false)
    }

    KWinComponents.DBusCall {
        id: lookup
        service: availability.service
        path: availability.path
        dbusInterface: availability.dbusInterface
        method: "GetNameOwner"
        arguments: [root.destination]
        onFinished: function(reply) {
            const owner = reply[0]
            updateCall.service = typeof owner === "string" && owner.startsWith(":") ? owner : ""
            if (updateCall.service)
                screenLock.call()
            else
                root.complete(false)
        }
        onFailed: {
            updateCall.service = ""
            root.complete(false)
        }
    }

    KWinComponents.DBusCall {
        id: screenLock
        service: "org.freedesktop.ScreenSaver"
        path: "/ScreenSaver"
        dbusInterface: "org.freedesktop.ScreenSaver"
        method: "GetActive"
        onFinished: function(reply) { root.complete(reply.length === 1 && reply[0] === false) }
        onFailed: root.complete(false)
    }

    KWinComponents.DBusCall {
        id: updateCall
        path: "/org/feedra/Snoop/Focus"
        dbusInterface: root.destination
        method: "Update"
    }

    Connections {
        target: KWinComponents.Workspace
        function onWindowActivated() {
            if (updateCall.service || root.checking)
                root.refresh()
        }
    }

    Timer {
        interval: 2000
        repeat: true
        running: true
        onTriggered: root.refresh()
    }

    Component.onCompleted: refresh()
    Component.onDestruction: send("")
}
