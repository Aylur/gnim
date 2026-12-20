import type Gio from "gi://Gio?version=2.0"
import { createGTypeName } from "../util.js"
import {
    createInterfaceInfo,
    type InterfaceDeclaration,
    type InterfaceMembers,
} from "./interface.js"
import {
    createProxyClass,
    createProxyName,
    proxy,
    type ProxyClass,
    type ProxyInstance,
    type ProxyProps,
} from "./proxy.js"
import {
    createServiceClass,
    createServiceName,
    serve,
    type ServeProps,
    type ServiceClass,
    type ServiceEmitter,
    type ServiceImplementation,
    type ServiceInstance,
} from "./service.js"

export interface Options {
    /**
     * @default Gio.DBus.session
     */
    bus?: Gio.DBusConnection
    /**
     * Bus name to connect to.
     * @default the interface name
     */
    name?: string
    /**
     * Path of the object.
     * @default the interface name as a path
     */
    objectPath?: string
    /**
     * Cancels the operation, ends the subscription, unexports objects.
     */
    cancellable?: Gio.Cancellable | null
}

export interface DBusInterface<T extends InterfaceDeclaration> {
    /** Similarly to GObject annotations, this does not exist at runtime */
    readonly $declarations: T

    Proxy: ProxyClass<T>
    Service: ServiceClass<T>
    proxy(props?: ProxyProps): Promise<ProxyInstance<T>>
    serve<S extends ServiceImplementation<T>>(
        props: ServeProps<T, S>,
    ): Promise<ServiceInstance<NoInfer<T>, NoInfer<S>>>
}

export type InferEmitter<T> = T extends { $declarations: infer I }
    ? I extends InterfaceDeclaration
        ? ServiceEmitter<I>
        : never
    : never

export type InferImplementation<T> = T extends { $declarations: infer I }
    ? I extends InterfaceDeclaration
        ? ServiceImplementation<I>
        : never
    : never

export type InferMembers<T> = T extends { $declarations: infer I }
    ? I extends InterfaceDeclaration
        ? InterfaceMembers<I>
        : never
    : never

export function createDBusInterface<T extends InterfaceDeclaration>(
    name: string,
    interfaceDeclaration: T,
): DBusInterface<T> {
    const info = createInterfaceInfo(name, interfaceDeclaration)

    info.cache_build()

    const DBusProxy = createProxyClass(
        info,
        createGTypeName(createProxyName(info.name), import.meta.url),
    )

    const DBusService = createServiceClass(
        info,
        createGTypeName(createServiceName(info.name), import.meta.url),
    )

    return {
        Proxy: DBusProxy,
        Service: DBusService,
        proxy: (props) => proxy(DBusProxy, props),
        serve: (props) => serve(DBusService, props),
    } as DBusInterface<T>
}
