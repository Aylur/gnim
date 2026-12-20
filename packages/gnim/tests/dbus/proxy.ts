import { afterAll, describe, expect, it, run } from "@gnim-js/assert"
import Gio from "gi://Gio?version=2.0"
import GLib from "gi://GLib?version=2.0"
import GObject from "gi://GObject?version=2.0"
import { bind } from "../../lib/jsx/store.js"
import {
    call,
    callSync,
    getProperty,
    getPropertySync,
    setProperty,
    setPropertySync,
    signalSubscribe,
} from "../../lib/dbus/index.js"
import {
    ComExampleInterface,
    expectPropertiesChanged,
    expectRemoteSignal,
    expectSignal,
    EXPORTED_PATH,
    INITIAL,
    onPropertiesChanged,
    sleep,
    UPDATED,
    waitForServiceToAppear,
} from "./interface.js"

await waitForServiceToAppear()
const proxy = await ComExampleInterface.proxy()

const iface = ComExampleInterface.Proxy.info
const options = { objectPath: EXPORTED_PATH }

describe("property access flags", () => {
    it("reading a write-only property throws", () => {
        expect(() => void proxy.WriteOnlyProperty).toThrow()
    })

    it("writing a read-only property throws", () => {
        // @ts-expect-error read-only property
        expect(() => void (proxy.ReadOnlyProperty = 0)).toThrow()
    })

    it("getProperty of a write-only property rejects", async () => {
        // @ts-expect-error write-only property
        await expect(getProperty(iface, "WriteOnlyProperty", options)).rejects.toThrow()
        // @ts-expect-error write-only property
        expect(() => getPropertySync(iface, "WriteOnlyProperty", options)).toThrow()
    })

    it("setProperty of a read-only property rejects", async () => {
        // @ts-expect-error read-only property
        await expect(setProperty(iface, "ReadOnlyProperty", 0, options)).rejects.toThrow()
        // @ts-expect-error read-only property
        expect(() => setPropertySync(iface, "ReadOnlyProperty", 0, options)).toThrow()
    })
})

describe("methods", () => {
    it("methods with no out args resolve []", async () => {
        expect(await proxy.NoArgsNoReturn()).toEqual([])
        expect(await proxy.AsyncNoReturn()).toEqual([])
    })

    it("methods return their out tuple", async () => {
        expect(await proxy.Echo("hello")).toEqual(["hello"])
        expect(await proxy.AsyncEcho("hello")).toEqual(["hello"])
    })

    it("container in args", async () => {
        expect(await proxy.Concat(["a", "b", "c"], "-")).toEqual(["a-b-c"])
    })

    it("call with no out args resolves []", async () => {
        expect(await call(iface, "NoArgsNoReturn", [], options)).toEqual([])
        expect(await call(iface, "AsyncNoReturn", [], options)).toEqual([])
        expect(callSync(iface, "NoArgsNoReturn", [], options)).toEqual([])
    })

    it("call returns the out tuple", async () => {
        expect(await call(iface, "Echo", ["hello"], options)).toEqual(["hello"])
        expect(await call(iface, "AsyncEcho", ["hello"], options)).toEqual(["hello"])
        expect(callSync(iface, "Echo", ["hello"], options)).toEqual(["hello"])
    })

    it("call with container in args", async () => {
        expect(await call(iface, "Concat", [["a", "b", "c"], "-"], options)).toEqual(["a-b-c"])
        expect(callSync(iface, "Concat", [["a", "b", "c"], "-"], options)).toEqual(["a-b-c"])
    })

    it("call of an unknown method rejects", async () => {
        // @ts-expect-error unknown method
        await expect(call(iface, "Unknown", [], options)).rejects.toThrow()
    })

    it("call with a cancelled cancellable rejects with a GLib.Error", async () => {
        const cancellable = new Gio.Cancellable()
        cancellable.cancel()
        await expect(call(iface, "Echo", ["hello"], { ...options, cancellable })).rejects.toThrow(
            GLib.Error,
        )
    })
})

describe("method errors", () => {
    it("throwing sync implementation rejects with a GLib.Error", async () => {
        await expect(proxy.SyncFail()).rejects.toThrow(GLib.Error)
    })

    it("rejecting async implementation rejects with a GLib.Error", async () => {
        await expect(proxy.AsyncFail()).rejects.toThrow(GLib.Error)
    })

    it("custom dbus error rejects with a GLib.Error", async () => {
        await expect(proxy.CustomFail()).rejects.toThrow(GLib.Error)
    })

    it("call rejects with a GLib.Error", async () => {
        await expect(call(iface, "SyncFail", [], options)).rejects.toThrow(GLib.Error)
        await expect(call(iface, "AsyncFail", [], options)).rejects.toThrow(GLib.Error)
        await expect(call(iface, "CustomFail", [], options)).rejects.toThrow(GLib.Error)
        expect(() => callSync(iface, "SyncFail", [], options)).toThrow(GLib.Error)
    })
})

describe("signals", () => {
    it("are emitted as gobject signals", async () => {
        const noArgSignal = expectSignal(proxy, "no-arg-signal")
        const stringSignal = expectSignal(proxy, "string-signal")
        const multiArgSignal = expectSignal(proxy, "multi-arg-signal")
        await proxy.EmitSignals(UPDATED.SignalString, UPDATED.SignalCount)
        expect(await noArgSignal).toEqual([])
        expect(await stringSignal).toEqual([UPDATED.SignalString])
        expect(await multiArgSignal).toEqual([UPDATED.SignalString, UPDATED.SignalCount])
    })

    it("signalSubscribe passes the signal arguments", async () => {
        const noArgSignal = expectRemoteSignal("NoArgSignal")
        const stringSignal = expectRemoteSignal("StringSignal")
        const multiArgSignal = expectRemoteSignal("MultiArgSignal")
        await call(iface, "EmitSignals", [UPDATED.SignalString, UPDATED.SignalCount], options)
        expect(await noArgSignal).toEqual([])
        expect(await stringSignal).toEqual([UPDATED.SignalString])
        expect(await multiArgSignal).toEqual([UPDATED.SignalString, UPDATED.SignalCount])
    })

    it("signalSubscribe stops calling back after disconnecting", async () => {
        const received: unknown[] = []
        const disconnect = signalSubscribe(
            iface,
            "StringSignal",
            (msg) => received.push(msg),
            options,
        )
        disconnect()

        // signals are delivered in order, so this one arriving means StringSignal did too
        const barrier = expectRemoteSignal("MultiArgSignal")
        await call(iface, "EmitSignals", [UPDATED.SignalString, UPDATED.SignalCount], options)
        await barrier

        expect(received).toEqual([])
    })

    it("signalSubscribe stops calling back after the cancellable is cancelled", async () => {
        const received: unknown[] = []
        const cancellable = new Gio.Cancellable()
        signalSubscribe(iface, "StringSignal", (msg) => received.push(msg), {
            ...options,
            cancellable,
        })
        cancellable.cancel()

        // signals are delivered in order, so this one arriving means StringSignal did too
        const barrier = expectRemoteSignal("MultiArgSignal")
        await call(iface, "EmitSignals", [UPDATED.SignalString, UPDATED.SignalCount], options)
        await barrier

        expect(received).toEqual([])
    })

    it("signalSubscribe throws when the cancellable is already cancelled", () => {
        const cancellable = new Gio.Cancellable()
        cancellable.cancel()
        expect(() =>
            signalSubscribe(iface, "StringSignal", () => {}, { ...options, cancellable }),
        ).toThrow(GLib.Error)
    })
})

describe("auto-emitting data property", () => {
    it("set is applied locally and round trips", async () => {
        const autoNotify = expectSignal(proxy, "notify::property-auto")
        proxy.PropertyAuto = UPDATED.PropertyAuto
        expect(proxy.PropertyAuto).toBe(UPDATED.PropertyAuto)

        const [pspec] = await autoNotify
        expect((pspec as GObject.ParamSpec).name).toBe("property-auto")
        expect(proxy.PropertyAuto).toBe(UPDATED.PropertyAuto)
    })

    it("setting the same value does not emit PropertiesChanged", async () => {
        let notifies = 0
        const id = proxy.connect("notify::property-auto", () => notifies++)
        proxy.PropertyAuto = UPDATED.PropertyAuto
        await proxy.Echo("barrier") // round trip so the service processed the Set call
        await sleep(200)
        proxy.disconnect(id)
        expect(notifies).toBe(0)
    })

    it("server-initiated changes are propagated", async () => {
        const pokeNotify = expectSignal(proxy, "notify::property-auto")
        await proxy.Poke(UPDATED.Poked)
        await pokeNotify
        expect(proxy.PropertyAuto).toBe(UPDATED.Poked)
    })

    it("setProperty sets the remote value", async () => {
        const changed = expectPropertiesChanged()
        await setProperty(iface, "PropertyAuto", UPDATED.PropertyAuto, options)
        expect(await changed).toEqual({ PropertyAuto: UPDATED.PropertyAuto })
        expect(await getProperty(iface, "PropertyAuto", options)).toBe(UPDATED.PropertyAuto)
    })

    it("setProperty with the same value does not emit PropertiesChanged", async () => {
        let emits = 0
        const disconnect = onPropertiesChanged(() => emits++)
        await setProperty(iface, "PropertyAuto", UPDATED.PropertyAuto, options)
        await sleep(200)
        disconnect()
        expect(emits).toBe(0)
    })

    it("getProperty returns server-initiated changes", async () => {
        const changed = expectPropertiesChanged()
        await call(iface, "Poke", [UPDATED.Poked], options)
        expect(await changed).toEqual({ PropertyAuto: UPDATED.Poked })
        expect(await getProperty(iface, "PropertyAuto", options)).toBe(UPDATED.Poked)
    })
})

describe("getter/setter property", () => {
    it("round trips", async () => {
        const notify = expectSignal(proxy, "notify::property")
        proxy.Property = UPDATED.Property
        await notify
        expect(proxy.Property).toBe(UPDATED.Property)
    })

    it("setProperty round trips", async () => {
        const changed = expectPropertiesChanged()
        await setProperty(iface, "Property", UPDATED.Property, options)
        expect(await changed).toEqual({ Property: UPDATED.Property })
        expect(await getProperty(iface, "Property", options)).toBe(UPDATED.Property)
    })
})

describe("read-only property", () => {
    it("server-side updates through the emitter are propagated", async () => {
        const bound = bind(proxy, "read-only-property")
        expect(bound()).toBe(INITIAL.ReadOnlyProperty)

        const notify = expectSignal(proxy, "notify::read-only-property")
        await proxy.SetReadOnly(UPDATED.ReadOnlyProperty)
        await notify
        expect(proxy.ReadOnlyProperty).toBe(UPDATED.ReadOnlyProperty)
        expect(bound()).toBe(UPDATED.ReadOnlyProperty)
    })

    it("getProperty returns server-side updates through the emitter", async () => {
        expect(await getProperty(iface, "ReadOnlyProperty", options)).toBe(INITIAL.ReadOnlyProperty)
        expect(getPropertySync(iface, "ReadOnlyProperty", options)).toBe(INITIAL.ReadOnlyProperty)

        const changed = expectPropertiesChanged()
        await call(iface, "SetReadOnly", [UPDATED.ReadOnlyProperty], options)
        expect(await changed).toEqual({ ReadOnlyProperty: UPDATED.ReadOnlyProperty })
        expect(await getProperty(iface, "ReadOnlyProperty", options)).toBe(UPDATED.ReadOnlyProperty)
    })
})

describe("write-only property", () => {
    it("the value reaches the service", async () => {
        proxy.WriteOnlyProperty = UPDATED.WriteOnlyProperty
        expect(await proxy.GetWriteOnly()).toEqual([UPDATED.WriteOnlyProperty])
    })

    it("setProperty value reaches the service", async () => {
        await setProperty(iface, "WriteOnlyProperty", UPDATED.WriteOnlyProperty, options)
        expect(await call(iface, "GetWriteOnly", [], options)).toEqual([UPDATED.WriteOnlyProperty])
    })
})

describe("container properties", () => {
    it("string arrays round trip", async () => {
        const notify = expectSignal(proxy, "notify::array-prop")
        proxy.ArrayProp = UPDATED.ArrayProp
        await notify
        expect(proxy.ArrayProp).toEqual(UPDATED.ArrayProp)
    })

    it("dicts round trip", async () => {
        const notify = expectSignal(proxy, "notify::dict-prop")
        proxy.DictProp = UPDATED.DictProp
        await notify
        expect(proxy.DictProp).toEqual(UPDATED.DictProp)
    })

    it("setProperty with string arrays round trips", async () => {
        await setProperty(iface, "ArrayProp", UPDATED.ArrayProp, options)
        expect(await getProperty(iface, "ArrayProp", options)).toEqual(UPDATED.ArrayProp)
    })

    it("setPropertySync with dicts round trips", () => {
        setPropertySync(iface, "DictProp", UPDATED.DictProp, options)
        expect(getPropertySync(iface, "DictProp", options)).toEqual(UPDATED.DictProp)
    })
})

afterAll(() => proxy.Quit())
await run()
