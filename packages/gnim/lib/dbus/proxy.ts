import Gio from "gi://Gio?version=2.0"
import GLib from "gi://GLib?version=2.0"
import GObject from "gi://GObject?version=2.0"
import { pspecFromGType } from "../gobject/gtype.js"
import { createGTypeName, isError, kebabcase, pascalcase } from "../util.js"
import type { Options } from "./dbus.js"
import {
    inferGType,
    type DBusGObject,
    type InterfaceDeclaration,
    type InterfaceInfo,
    type Methods,
    type ReadableProperties,
    type ReadOnlyProperties,
    type Signals,
    type WritableProperties,
} from "./interface.js"

export const createProxyName = (s: string) => pascalcase(s.replaceAll(".", "_")) + "Proxy"

type AsyncFn<T> = T extends (...args: infer A) => infer R ? (...args: A) => Promise<R> : never

type ProxyMethods<T extends InterfaceDeclaration> = {
    [K in keyof Methods<T>]: AsyncFn<Methods<T>[K]>
}

export type ProxyInstance<T extends InterfaceDeclaration> = DBusGObject<T> &
    ReadOnlyProperties<T> &
    WritableProperties<T> &
    ProxyMethods<T> & {
        init(cancellable?: Gio.Cancellable | null): boolean
        initAsync(ioPriority?: number, cancellable?: Gio.Cancellable | null): Promise<boolean>
    }

export interface ProxyProps extends Omit<Options, "cancellable"> {
    /**
     * @default Gio.DBusProxyFlags.NONE
     */
    flags?: Gio.DBusProxyFlags
    /**
     * Timeout of method calls in milliseconds.
     * @default 10_000
     */
    timeout?: number
}

export interface ProxyClass<T extends InterfaceDeclaration> {
    readonly $gtype: GObject.GType<ProxyInstance<T>>
    readonly $declarations: T
    readonly info: InterfaceInfo<T>

    new (props?: ProxyProps): ProxyInstance<T>
}

export function createProxyClass<T extends InterfaceDeclaration>(
    info: InterfaceInfo<T>,
    gtypeName?: string,
): ProxyClass<T>

export function createProxyClass(info: Gio.DBusInterfaceInfo, gtypeName?: string): any {
    return class DBusProxy extends GObject.Object {
        static readonly info = info as InterfaceInfo<any>

        static {
            Object.defineProperty(this, "name", { value: info.name })

            const { READABLE, WRITABLE } = Gio.DBusPropertyInfoFlags

            const props = info.properties.map((prop) => {
                const gtype = inferGType(prop.signature)
                const name = kebabcase(prop.name)

                const descriptor: PropertyDescriptor = {
                    configurable: true,
                    get: function get(this: DBusProxy) {
                        if ((prop.flags & READABLE) !== READABLE) {
                            throw Error(`property "${prop.name}" is not readable`)
                        }
                        return this.#getCachedProperty(prop.name)
                    },
                    set: function set(this: DBusProxy, v: unknown) {
                        if ((prop.flags & WRITABLE) !== WRITABLE) {
                            throw Error(`property "${prop.name}" is not writable`)
                        }
                        this.#setProperty(prop.name, v).catch((error) =>
                            logError(isError(error) ? error : Error(String(error))),
                        )
                    },
                }

                Object.defineProperty(this.prototype, prop.name, descriptor)
                Object.defineProperty(this.prototype, name, descriptor)

                return [name, pspecFromGType(gtype, name, prop.flags)] as const
            })

            const signals = info.signals.map(({ args, name }) => {
                const param_types = args.map((arg) => inferGType(arg.signature))
                return [kebabcase(name), { param_types }] as const
            })

            for (const { name } of info.methods) {
                Object.defineProperty(this.prototype, name, {
                    configurable: true,
                    value: function invokeMethod(this: DBusProxy, ...args: unknown[]) {
                        return this.#invokeMethod(name, args)
                    },
                })
            }

            GObject.registerClass(
                {
                    Properties: Object.fromEntries(props),
                    Signals: Object.fromEntries(signals),
                    GTypeName:
                        gtypeName ?? createGTypeName(createProxyName(info.name), import.meta.url),
                },
                this,
            )
        }

        constructor(props?: ProxyProps) {
            super()

            this.#proxy = new Gio.DBusProxy({
                gInterfaceName: info.name,
                gInterfaceInfo: info,
                gConnection: props?.bus ?? Gio.DBus.session,
                gName: props?.name ?? info.name,
                gObjectPath: props?.objectPath ?? "/" + info.name.split(".").join("/"),
                gFlags: props?.flags ?? Gio.DBusProxyFlags.NONE,
                gDefaultTimeout: props?.timeout ?? 10_000,
            })

            this.#proxy.connect("g-properties-changed", this.#handlePropertiesChanged.bind(this))
            this.#proxy.connect("g-signal", this.#handleSignal.bind(this))
        }

        init(cancellable: Gio.Cancellable | null = null) {
            return this.#proxy.init(cancellable)
        }

        initAsync(
            ioPriority = GLib.PRIORITY_DEFAULT,
            cancellable: Gio.Cancellable | null = null,
        ): Promise<boolean> {
            return new Promise((resolve, reject) => {
                this.#proxy.init_async(ioPriority, cancellable, (_, res) => {
                    try {
                        resolve(this.#proxy.init_finish(res))
                    } catch (err) {
                        reject(err)
                    }
                })
            })
        }

        #proxy: Gio.DBusProxy

        #propertyCache = new Map<string, unknown>()

        #getCachedProperty(name: string): unknown {
            if (!this.#proxy.gInterfaceInfo?.lookup_property(name)) {
                throw Error(`cannot get unknown property "${name}"`)
            }

            if (this.#propertyCache.has(name)) {
                return this.#propertyCache.get(name)
            }

            const value = this.#proxy.get_cached_property(name)

            if (value) {
                const result = value.deepUnpack()
                this.#propertyCache.set(name, result)
                return result
            }

            console.debug(`property "${name}" is not in cache, fetching with a blocking call`)

            const property: GLib.Variant<"(v)"> = this.#proxy.call_sync(
                "org.freedesktop.DBus.Properties.Get",
                new GLib.Variant("(ss)", [this.#proxy.gInterfaceName, name]),
                Gio.DBusCallFlags.NONE,
                -1,
                null,
            )

            const [variant] = property.deepUnpack()
            const result = variant.deepUnpack()
            this.#propertyCache.set(name, result)

            return result
        }

        #handlePropertiesChanged(
            _self: Gio.DBusProxy,
            changed: GLib.Variant<"a{sv}">,
            invalidated: string[],
        ) {
            const names = new Set([...Object.keys(changed.deepUnpack()), ...invalidated])

            for (const name of names) {
                if (this.#proxy.gInterfaceInfo?.lookup_property(name)) {
                    this.#propertyCache.delete(name)
                    this.notify(kebabcase(name))
                }
            }
        }

        #handleSignal(
            _self: Gio.DBusProxy,
            _sender: string | null,
            signal: string,
            parameters: GLib.Variant,
        ) {
            if (this.#proxy.gInterfaceInfo?.lookup_signal(signal)) {
                const params = parameters.deepUnpack() as Iterable<unknown>
                GObject.signal_emit_by_name(this, kebabcase(signal), ...params)
            }
        }

        #invokeMethod(methodName: string, args: unknown[]): Promise<unknown> {
            const method = this.#proxy.gInterfaceInfo?.lookup_method(methodName)
            if (!method) throw Error(`cannot invoke unknown method "${methodName}"`)

            const signature = `(${method.in_args.map((a) => a.signature).join("")})`

            return new Promise((resolve, reject) => {
                this.#proxy.call(
                    methodName,
                    new GLib.Variant(signature, args),
                    Gio.DBusCallFlags.NONE,
                    -1,
                    null,
                    (_, res) => {
                        try {
                            resolve(this.#proxy.call_finish(res).deepUnpack())
                        } catch (error) {
                            reject(error)
                        }
                    },
                )
            })
        }

        #setProperty(name: string, value: unknown): Promise<GLib.Variant<"()">> {
            const prop = this.#proxy.gInterfaceInfo?.lookup_property(name)
            if (!prop) throw Error(`cannot set unknown property ${name}`)

            const { READABLE } = Gio.DBusPropertyInfoFlags
            const readable = (prop.flags & READABLE) === READABLE

            const rollbackVariant = readable ? this.#proxy.get_cached_property(name) : null
            const rollbackValue = readable ? this.#getCachedProperty(name) : undefined
            const variant = new GLib.Variant(prop.signature, value)

            if (readable) {
                this.#propertyCache.set(name, value)
                this.#proxy.set_cached_property(name, variant)
            }

            return new Promise((resolve, reject) => {
                this.#proxy.call(
                    "org.freedesktop.DBus.Properties.Set",
                    new GLib.Variant("(ssv)", [this.#proxy.gInterfaceName, name, variant]),
                    Gio.DBusCallFlags.NONE,
                    -1,
                    null,
                    (_, res) => {
                        try {
                            resolve(this.#proxy.call_finish(res))
                        } catch (e) {
                            if (readable) {
                                this.#proxy.set_cached_property(name, rollbackVariant)
                                this.#propertyCache.set(name, rollbackValue)
                            }
                            reject(e)
                        }
                    },
                )
            })
        }
    }
}

/**
 * Asynchronously instantitates `proxyClass`.
 */
export async function proxy<T extends InterfaceDeclaration>(
    proxyClass: ProxyClass<T>,
    props?: ProxyProps,
): Promise<ProxyInstance<T>> {
    const proxy = new proxyClass(props)
    await proxy.initAsync()
    return proxy
}

export interface CallOptions extends Options {
    /**
     * @default Gio.DBusCallFlags.NONE
     */
    flags?: Gio.DBusCallFlags
    /**
     * Timeout of the call in milliseconds, `-1` for the default timeout.
     * @default -1
     */
    timeout?: number
}

/**
 * Invokes `methodName` on a remote object.
 * @see {@link Gio.DBusConnection.prototype.call}
 */
export async function call<T extends InterfaceDeclaration, M extends keyof Methods<T>>(
    interfaceInfo: InterfaceInfo<T>,
    methodName: M,
    parameters: Parameters<Methods<T>[M]>,
    options?: CallOptions,
): Promise<ReturnType<Methods<T>[M]>> {
    return new Promise((resolve, reject) => {
        const name = methodName as string
        const method = interfaceInfo?.lookup_method(name)
        if (!method) throw Error(`cannot invoke unknown method "${name}"`)
        const signature = `(${method.in_args.map((a) => a.signature).join("")})`
        const replySignature = `(${method.out_args.map((a) => a.signature).join("")})`
        const connection = options?.bus ?? Gio.DBus.session

        connection.call(
            options?.name ?? interfaceInfo.name,
            options?.objectPath ?? "/" + interfaceInfo.name.split(".").join("/"),
            interfaceInfo.name,
            methodName as string,
            new GLib.Variant(signature, parameters),
            new GLib.VariantType(replySignature),
            options?.flags ?? Gio.DBusCallFlags.NONE,
            options?.timeout ?? -1,
            options?.cancellable ?? null,
            (_, res) => {
                try {
                    resolve(connection.call_finish(res).deepUnpack() as ReturnType<Methods<T>[M]>)
                } catch (error) {
                    reject(error)
                }
            },
        )
    })
}

/**
 * Invokes `methodName` on a remote object.
 * @see {@link Gio.DBusConnection.prototype.call_sync}
 */
export function callSync<T extends InterfaceDeclaration, M extends keyof Methods<T>>(
    interfaceInfo: InterfaceInfo<T>,
    methodName: M,
    parameters: Parameters<Methods<T>[M]>,
    options?: CallOptions,
): ReturnType<Methods<T>[M]> {
    const name = methodName as string
    const method = interfaceInfo?.lookup_method(name)
    if (!method) throw Error(`cannot invoke unknown method "${name}"`)
    const signature = `(${method.in_args.map((a) => a.signature).join("")})`
    const replySignature = `(${method.out_args.map((a) => a.signature).join("")})`
    const connection = options?.bus ?? Gio.DBus.session

    const result = connection.call_sync(
        options?.name ?? interfaceInfo.name,
        options?.objectPath ?? "/" + interfaceInfo.name.split(".").join("/"),
        interfaceInfo.name,
        methodName as string,
        new GLib.Variant(signature, parameters),
        new GLib.VariantType(replySignature),
        options?.flags ?? Gio.DBusCallFlags.NONE,
        options?.timeout ?? -1,
        options?.cancellable ?? null,
    )

    return result.deepUnpack() as ReturnType<Methods<T>[M]>
}

/**
 * Fetches the value of `propertyName` from a remote object.
 */
export async function getProperty<
    T extends InterfaceDeclaration,
    P extends keyof ReadableProperties<T>,
>(
    interfaceInfo: InterfaceInfo<T>,
    propertyName: P,
    options?: CallOptions,
): Promise<ReadableProperties<T>[P]> {
    const name = propertyName as string
    const prop = interfaceInfo.lookup_property(name)
    if (!prop) throw Error(`cannot get unknown property "${name}"`)

    const { READABLE } = Gio.DBusPropertyInfoFlags
    if ((prop.flags & READABLE) !== READABLE) {
        throw Error(`property "${name}" is not readable`)
    }

    return new Promise((resolve, reject) => {
        const connection = options?.bus ?? Gio.DBus.session
        connection.call(
            options?.name ?? interfaceInfo.name,
            options?.objectPath ?? "/" + interfaceInfo.name.split(".").join("/"),
            "org.freedesktop.DBus.Properties",
            "Get",
            new GLib.Variant("(ss)", [interfaceInfo.name, name]),
            new GLib.VariantType("(v)"),
            options?.flags ?? Gio.DBusCallFlags.NONE,
            options?.timeout ?? -1,
            options?.cancellable ?? null,
            (_, res) => {
                try {
                    const [value] = connection.call_finish(res).deepUnpack() as [GLib.Variant<"v">]
                    resolve(value.deepUnpack() as ReadableProperties<T>[P])
                } catch (error) {
                    reject(error)
                }
            },
        )
    })
}

/**
 * Synchronous version of {@link getProperty}.
 */
export function getPropertySync<
    T extends InterfaceDeclaration,
    P extends keyof ReadableProperties<T>,
>(
    interfaceInfo: InterfaceInfo<T>,
    propertyName: P,
    options?: CallOptions,
): ReadableProperties<T>[P] {
    const name = propertyName as string
    const prop = interfaceInfo.lookup_property(name)
    if (!prop) throw Error(`cannot get unknown property "${name}"`)

    const { READABLE } = Gio.DBusPropertyInfoFlags
    if ((prop.flags & READABLE) !== READABLE) {
        throw Error(`property "${name}" is not readable`)
    }

    const connection = options?.bus ?? Gio.DBus.session
    const result: GLib.Variant<"(v)"> = connection.call_sync(
        options?.name ?? interfaceInfo.name,
        options?.objectPath ?? "/" + interfaceInfo.name.split(".").join("/"),
        "org.freedesktop.DBus.Properties",
        "Get",
        new GLib.Variant("(ss)", [interfaceInfo.name, name]),
        new GLib.VariantType("(v)"),
        options?.flags ?? Gio.DBusCallFlags.NONE,
        options?.timeout ?? -1,
        options?.cancellable ?? null,
    )

    const [value] = result.deepUnpack()
    return value.deepUnpack() as ReadableProperties<T>[P]
}

/**
 * Sets the value of `propertyName` on a remote object.
 */
export async function setProperty<
    T extends InterfaceDeclaration,
    P extends keyof WritableProperties<T>,
>(
    interfaceInfo: InterfaceInfo<T>,
    propertyName: P,
    value: WritableProperties<T>[P],
    options?: CallOptions,
): Promise<void> {
    const name = propertyName as string
    const prop = interfaceInfo.lookup_property(name)
    if (!prop) throw Error(`cannot set unknown property "${name}"`)

    const { WRITABLE } = Gio.DBusPropertyInfoFlags
    if ((prop.flags & WRITABLE) !== WRITABLE) {
        throw Error(`property "${name}" is not writable`)
    }

    const connection = options?.bus ?? Gio.DBus.session
    const variant = new GLib.Variant(prop.signature, value)

    return new Promise((resolve, reject) => {
        connection.call(
            options?.name ?? interfaceInfo.name,
            options?.objectPath ?? "/" + interfaceInfo.name.split(".").join("/"),
            "org.freedesktop.DBus.Properties",
            "Set",
            new GLib.Variant("(ssv)", [interfaceInfo.name, name, variant]),
            null,
            options?.flags ?? Gio.DBusCallFlags.NONE,
            options?.timeout ?? -1,
            options?.cancellable ?? null,
            (_, res) => {
                try {
                    connection.call_finish(res)
                    resolve()
                } catch (error) {
                    reject(error)
                }
            },
        )
    })
}

/**
 * Synchronous version of {@link setProperty}.
 */
export function setPropertySync<
    T extends InterfaceDeclaration,
    P extends keyof WritableProperties<T>,
>(
    interfaceInfo: InterfaceInfo<T>,
    propertyName: P,
    value: WritableProperties<T>[P],
    options?: CallOptions,
): void {
    const name = propertyName as string
    const prop = interfaceInfo.lookup_property(name)
    if (!prop) throw Error(`cannot set unknown property "${name}"`)

    const { WRITABLE } = Gio.DBusPropertyInfoFlags
    if ((prop.flags & WRITABLE) !== WRITABLE) {
        throw Error(`property "${name}" is not writable`)
    }

    const connection = options?.bus ?? Gio.DBus.session
    const variant = new GLib.Variant(prop.signature, value)

    connection.call_sync(
        options?.name ?? interfaceInfo.name,
        options?.objectPath ?? "/" + interfaceInfo.name.split(".").join("/"),
        "org.freedesktop.DBus.Properties",
        "Set",
        new GLib.Variant("(ssv)", [interfaceInfo.name, name, variant]),
        null,
        options?.flags ?? Gio.DBusCallFlags.NONE,
        options?.timeout ?? -1,
        options?.cancellable ?? null,
    )
}

export interface SignalSubscribeOptions extends Options {
    /**
     * Only match signals whose first argument is this string.
     */
    arg0?: string
    /**
     * @default Gio.DBusSignalFlags.NONE
     */
    flags?: Gio.DBusSignalFlags
}

/**
 * Subscribes to `signalName` of a remote object.
 * The subscription ends when the returned function is called or `cancellable` is cancelled.
 */
export function signalSubscribe<T extends InterfaceDeclaration, S extends keyof Signals<T>>(
    interfaceInfo: InterfaceInfo<T>,
    signalName: S,
    callback: (...parameters: Parameters<Signals<T>[S]>) => void,
    options?: SignalSubscribeOptions,
): () => void {
    const name = signalName as string
    if (!interfaceInfo.lookup_signal(name))
        throw Error(`cannot subscribe to unknown signal "${name}"`)

    options?.cancellable?.set_error_if_cancelled()

    const connection = options?.bus ?? Gio.DBus.session

    const id = connection.signal_subscribe(
        options?.name ?? interfaceInfo.name,
        interfaceInfo.name,
        name,
        options?.objectPath ?? "/" + interfaceInfo.name.split(".").join("/"),
        options?.arg0 ?? null,
        options?.flags ?? Gio.DBusSignalFlags.NONE,
        (_connection, _sender, _path, _iface, _signal, parameters) => {
            callback(...(parameters.deepUnpack() as Parameters<Signals<T>[S]>))
        },
    )

    let subscribed = true

    function unsubscribe() {
        if (subscribed) {
            subscribed = false
            connection.signal_unsubscribe(id)
        }
    }

    const cancelId = options?.cancellable?.connect(unsubscribe)

    return function disconnect() {
        if (cancelId) options!.cancellable!.disconnect(cancelId)
        unsubscribe()
    }
}
