import Gio from "gi://Gio?version=2.0"
import GLib from "gi://GLib?version=2.0"
import GObject from "gi://GObject?version=2.0"
import { pspecFromGType } from "../gobject/gtype.js"
import { createGTypeName, findDescriptor, isError, kebabcase, pascalcase } from "../util.js"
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
import type { Options } from "./dbus.js"

const { READABLE, WRITABLE } = Gio.DBusPropertyInfoFlags
export const createServiceName = (s: string) => pascalcase(s.replaceAll(".", "_")) + "Service"

type MaybePromise<T> = T | Promise<T>
type ServiceMethodReturn<Out> = MaybePromise<Out extends [] ? void | [] : Out>
type ServiceMethods<T extends InterfaceDeclaration> = {
    [K in keyof Methods<T>]: (
        ...args: Methods<T>[K]["in"]
    ) => ServiceMethodReturn<Methods<T>[K]["out"]>
}

export type ServiceImplementation<T extends InterfaceDeclaration> = ReadOnlyProperties<T> &
    WritableProperties<T> &
    ServiceMethods<T>

type PropertyNotifiers<T extends InterfaceDeclaration> = {
    [K in keyof ReadableProperties<T>]: () => void
}

type SignalEmitters<T extends InterfaceDeclaration> = {
    [K in keyof Signals<T>]: (...args: Signals<T>[K]) => void
}

export type ServiceEmitter<T extends InterfaceDeclaration> = PropertyNotifiers<T> &
    SignalEmitters<T>

export type ServiceImplementationFactory<
    T extends InterfaceDeclaration,
    S extends ServiceImplementation<T>,
> = (emitter: ServiceEmitter<T>) => S

export type ServiceInstance<
    T extends InterfaceDeclaration,
    S extends ServiceImplementation<T>,
> = DBusGObject<T> & {
    [K in keyof S as K extends keyof ServiceImplementation<T> ? K : never]: S[K]
} & {
    implementation: S
    export(connection: Gio.DBusConnection, objectPath?: string): boolean
    unexport(): void
}

export interface ServiceClass<T extends InterfaceDeclaration> {
    readonly $gtype: GObject.GType<ServiceInstance<T, ServiceImplementation<any>>>
    readonly $declarations: T
    readonly info: InterfaceInfo<T>

    new <S extends ServiceImplementation<T>>(
        impl: ServiceImplementationFactory<T, S>,
    ): ServiceInstance<T, NoInfer<S>>
}

type ServiceContext = {
    self?: GObject.Object | null
    implementation: Record<string, unknown>
    exportedObject: Gio.DBusExportedObject
}

function setProperty(ctx: ServiceContext, propertyName: string, value: unknown) {
    const { self, implementation, exportedObject } = ctx
    const prop = exportedObject.get_info().lookup_property(propertyName)
    if (!prop) {
        logError(Error(`cannot find property info "${propertyName}"`))
        return
    }

    if ((prop.flags & WRITABLE) !== WRITABLE) {
        logError(Error(`cannot set property "${propertyName}": not writable`))
        return
    }

    if ((prop.flags & READABLE) !== READABLE) {
        try {
            return (implementation[propertyName] = value)
        } catch (err) {
            logError(isError(err) ? err : Error(String(err)))
        }
    }

    const isDataProperty =
        typeof findDescriptor(implementation, propertyName)?.get === "undefined" &&
        typeof findDescriptor(implementation, propertyName) !== "undefined"

    if (isDataProperty) {
        if (implementation[propertyName] !== value) {
            implementation[propertyName] = value
            exportedObject.emit_property_changed(
                propertyName,
                new GLib.Variant(prop.signature, implementation[propertyName]),
            )
            self?.notify(kebabcase(prop.name))
        }
    } else {
        implementation[prop.name] = value
    }
}

function handlePropertyGet(ctx: ServiceContext, propertyName: string) {
    const prop = ctx.exportedObject.get_info().lookup_property(propertyName)
    if (!prop) {
        logError(Error(`cannot find property info "${propertyName}"`))
        return null
    }

    try {
        const value = ctx.implementation[prop.name]
        if (typeof value !== "undefined") {
            return new GLib.Variant(prop.signature, value)
        }
    } catch (err) {
        logError(isError(err) ? err : Error(String(err)))
    }
    return null
}

function handlePropertySet(ctx: ServiceContext, propertyName: string, value: GLib.Variant) {
    const prop = ctx.exportedObject.get_info().lookup_property(propertyName)
    if (!prop) {
        logError(Error(`cannot find property info "${propertyName}"`))
        return
    }

    if (prop.signature !== value.get_type_string()) {
        logError(
            Error(
                `cannot set property "${propertyName}": invalid variant ${value.get_type_string()}, expected ${prop.signature}`,
            ),
        )
        return
    }

    try {
        setProperty(ctx, propertyName, value.deepUnpack())
    } catch (err) {
        logError(isError(err) ? err : Error(String(err)))
    }
}

function returnError(error: unknown, invocation: Gio.DBusMethodInvocation) {
    if (error instanceof GLib.Error) {
        return invocation.return_gerror(error)
    }
    if (error instanceof Error) {
        return invocation.return_dbus_error(
            error.name.includes(".") ? error.name : `gjs.JSError.${error.name}`,
            error.message,
        )
    }
    invocation.return_dbus_error("gjs.DBusService.UnknownError", `${error}`)
}

function returnValue(
    ctx: ServiceContext,
    value: unknown,
    methodName: string,
    invocation: Gio.DBusMethodInvocation,
) {
    if (value === null || value === undefined) {
        return invocation.return_value(new GLib.Variant("()", []))
    }

    const args = ctx.exportedObject.get_info().lookup_method(methodName)?.out_args ?? []
    const signature = `(${args.map((arg) => arg.signature).join("")})`
    if (!Array.isArray(value)) throw Error("value has to be a tuple")
    invocation.return_value(new GLib.Variant(signature, value))
}

function callMethod(ctx: ServiceContext, methodName: string, ...args: unknown[]): unknown {
    const method = ctx.implementation[methodName]
    if (typeof method !== "function") {
        throw Error(`missing method implementation for "${methodName}"`)
    }

    return method.call(ctx.implementation, ...args)
}

async function handleMethodCall(
    ctx: ServiceContext,
    methodName: string,
    parameters: GLib.Variant,
    invocation: Gio.DBusMethodInvocation,
): Promise<void> {
    try {
        const args = parameters.deepUnpack() as Iterable<unknown>
        const value = await callMethod(ctx, methodName, ...args)
        returnValue(ctx, value, methodName, invocation)
    } catch (error) {
        returnError(error, invocation)
    }
}

function createService(
    self: GObject.Object | null,
    interfaceInfo: Gio.DBusInterfaceInfo,
    implementationFactory: ServiceImplementationFactory<
        InterfaceDeclaration,
        ServiceImplementation<InterfaceDeclaration>
    >,
): ServiceContext {
    const exportedObject = new Gio.DBusExportedObject({ gInterfaceInfo: interfaceInfo })

    const signalEmitters = interfaceInfo.signals.map((signal) => {
        const signalEmitter = (...args: unknown[]) => {
            const signature = `(${signal.args.map((arg) => arg.signature).join("")})`
            exportedObject.emit_signal(signal.name, new GLib.Variant(signature, args))
            if (self) GObject.signal_emit_by_name(self, kebabcase(signal.name), ...args)
        }
        return [signal.name, signalEmitter] as const
    })

    const propertyNotifiers = interfaceInfo.properties
        .filter((prop) => (prop.flags & READABLE) === READABLE)
        .map((prop) => [
            prop.name,
            function () {
                exportedObject.emit_property_changed(
                    prop.name,
                    new GLib.Variant(prop.signature, implementation[prop.name]),
                )
                if (self) self.notify(kebabcase(prop.name))
            },
        ])

    const implementation: Record<string, unknown> = implementationFactory(
        Object.fromEntries([...signalEmitters, ...propertyNotifiers]),
    )

    const serviceContext: ServiceContext = { self, exportedObject, implementation }

    exportedObject.connect("handle-property-get", (_, name) => {
        return handlePropertyGet(serviceContext, name)
    })
    exportedObject.connect("handle-property-set", (_, name, value) => {
        return handlePropertySet(serviceContext, name, value)
    })
    exportedObject.connect("handle-method-call", (_, name, arg1, arg2) => {
        if (arg1 instanceof GLib.Variant) {
            handleMethodCall(serviceContext, name, arg1, arg2 as Gio.DBusMethodInvocation)
        } else {
            handleMethodCall(serviceContext, name, arg2 as GLib.Variant, arg1)
        }
    })

    return serviceContext
}

/**
 * Create a GObject.Object subclass based on the given interface.
 */
export function createServiceClass<T extends InterfaceDeclaration>(
    info: InterfaceInfo<T>,
    gtypeName?: string,
): ServiceClass<T>

export function createServiceClass(info: Gio.DBusInterfaceInfo, gtypeName?: string): any {
    return class DBusService extends GObject.Object {
        static readonly info = info

        #service: ServiceContext

        get implementation() {
            return this.#service.implementation
        }

        static {
            Object.defineProperty(this, "name", { value: info.name })

            const props = info.properties.map((prop) => {
                const gtype = inferGType(prop.signature)
                const name = kebabcase(prop.name)

                const descriptor: PropertyDescriptor = {
                    configurable: true,
                    get: function get(this: DBusService) {
                        if ((prop.flags & READABLE) !== READABLE) {
                            throw Error(`property "${prop.name}" is not readable`)
                        }
                        return this.#service.implementation[prop.name]
                    },
                    set: function set(this: DBusService, value: unknown) {
                        if ((prop.flags & WRITABLE) !== WRITABLE) {
                            throw Error(`property "${prop.name}" is not writable`)
                        }
                        setProperty(this.#service, prop.name, value)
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
                    value(this: DBusService, ...args: unknown[]) {
                        return callMethod(this.#service, name, ...args)
                    },
                })
            }

            GObject.registerClass(
                {
                    Properties: Object.fromEntries(props),
                    Signals: Object.fromEntries(signals),
                    GTypeName:
                        gtypeName ?? createGTypeName(createServiceName(info.name), import.meta.url),
                },
                this,
            )
        }

        constructor(
            implementationFactory: ServiceImplementationFactory<
                InterfaceDeclaration,
                ServiceImplementation<InterfaceDeclaration>
            >,
        ) {
            super()
            this.#service = createService(this, info, implementationFactory)
        }

        export(
            connection: Gio.DBusConnection,
            objectPath: string = "/" + info.name.split(".").join("/"),
        ): boolean {
            return this.#service.exportedObject.export(connection, objectPath)
        }

        unexport() {
            return this.#service.exportedObject.unexport()
        }
    }
}

export interface ServeProps<
    T extends InterfaceDeclaration,
    S extends ServiceImplementation<T>,
> extends Omit<Options, "bus"> {
    /**
     * @default Gio.BusType.SESSION
     */
    busType?: Gio.BusType
    /**
     * @default Gio.BusNameOwnerFlags.NONE
     */
    flags?: Gio.BusNameOwnerFlags
    /**
     * Implementation instance provider.
     */
    implementation: ServiceImplementationFactory<T, S>
}

function isNameOwned(conn: Gio.DBusConnection, name: string): Promise<boolean> {
    return new Promise((resolve, reject) => {
        conn.call(
            "org.freedesktop.DBus",
            "/org/freedesktop/DBus",
            "org.freedesktop.DBus",
            "GetNameOwner",
            new GLib.Variant("(s)", [name]),
            new GLib.VariantType("(s)"),
            Gio.DBusCallFlags.NONE,
            -1,
            null,
            (_, result) => {
                try {
                    const [owner] = conn.call_finish(result).deepUnpack() as [string]
                    resolve(owner === conn.uniqueName)
                } catch (error) {
                    reject(error)
                }
            },
        )
    })
}

/**
 * Attempt to own a `name` on `busType` and export an instance of `serviceClass`.
 */
export async function serve<T extends InterfaceDeclaration, S extends ServiceImplementation<T>>(
    serviceClass: ServiceClass<T>,
    props: ServeProps<T, S>,
): Promise<ServiceInstance<NoInfer<T>, NoInfer<S>>> {
    const {
        implementation,
        cancellable,
        busType = Gio.BusType.SESSION,
        flags = Gio.BusNameOwnerFlags.NONE,
        name = serviceClass.info.name,
        objectPath = "/" + serviceClass.info.name.split(".").join("/"),
    } = props

    return new Promise((resolve, reject) => {
        cancellable?.set_error_if_cancelled()
        const service = new serviceClass(implementation)
        const unexport = service.unexport.bind(service)

        Object.defineProperty(service, "unexport", {
            value() {
                if (cancelId) cancellable!.disconnect(cancelId)
                unexport()
                Gio.bus_unown_name(busId)
            },
        })

        let exported = false
        let settled = false

        function resolveService() {
            if (settled) return
            settled = true
            try {
                cancellable?.set_error_if_cancelled()
                resolve(service as any)
            } catch (error) {
                reject(error)
            }
        }

        function rejectService(error: unknown) {
            if (settled) return
            settled = true
            if (cancelId) cancellable!.disconnect(cancelId)
            if (exported) unexport()
            Gio.bus_unown_name(busId)
            reject(error)
        }

        const busId = Gio.bus_own_name(
            busType,
            name,
            flags,
            (conn) => {
                try {
                    cancellable?.set_error_if_cancelled()
                    exported = service.export(conn, objectPath)
                } catch (error) {
                    rejectService(error)
                }
            },
            resolveService,
            (conn) => {
                if (settled) return

                if (!conn) {
                    return rejectService(Error("could not connect to the bus"))
                }

                isNameOwned(conn, name)
                    .then((owned) => {
                        if (owned) {
                            resolveService()
                        } else {
                            rejectService(Error(`name "${name}" is owned by another process`))
                        }
                    })
                    .catch(rejectService)
            },
        )

        const cancelId = cancellable?.connect(() => {
            unexport()
            Gio.bus_unown_name(busId)
            if (settled) return
            settled = true
            try {
                cancellable.set_error_if_cancelled()
            } catch (error) {
                reject(error)
            }
        })
    })
}

/** Keep exported objects alive in case the unregister function is discarded */
const exportedObjects = new Set<Gio.DBusExportedObject>()

/**
 * Exports an object implementing `interfaceInfo`.
 * @returns Unexport function.
 */
export function exportObject<T extends InterfaceDeclaration>(
    interfaceInfo: InterfaceInfo<T>,
    implementationFactory: (emitter: ServiceEmitter<T>) => ServiceImplementation<T>,
    options?: Options,
): () => void {
    options?.cancellable?.set_error_if_cancelled()

    const { exportedObject } = createService(null, interfaceInfo, implementationFactory)

    exportedObject.export(
        options?.bus ?? Gio.DBus.session,
        options?.objectPath ?? "/" + interfaceInfo.name.split(".").join("/"),
    )

    exportedObjects.add(exportedObject)

    function unexport() {
        if (exportedObjects.delete(exportedObject)) {
            exportedObject.unexport()
        }
    }

    const cancelId = options?.cancellable?.connect(unexport)

    return function unregister() {
        if (cancelId) options!.cancellable!.disconnect(cancelId)
        unexport()
    }
}
