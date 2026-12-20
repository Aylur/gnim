import GLib from "gi://GLib?version=2.0"

export type { Options } from "./dbus.js"

export {
    createInterfaceInfo,
    method,
    property,
    signal,
    type InterfaceMembers,
    type MethodDeclaration,
    type ReadOnlyPropertyDeclaration,
    type ReadWritePropertyDeclaration,
    type SignalDeclaration,
    type WriteOnlyPropertyDeclaration,
} from "./interface.js"

export {
    createProxyClass,
    proxy,
    type ProxyClass,
    type ProxyInstance,
    type ProxyProps,
} from "./proxy.js"

export {
    call,
    callSync,
    getProperty,
    getPropertySync,
    setProperty,
    setPropertySync,
    signalSubscribe,
    type CallOptions,
    type SignalSubscribeOptions,
} from "./proxy.js"

export {
    createServiceClass,
    exportObject,
    serve,
    type ServeProps,
    type ServiceClass,
    type ServiceEmitter,
    type ServiceImplementation,
    type ServiceInstance,
} from "./service.js"

export {
    createDBusInterface,
    type DBusInterface,
    type InferEmitter,
    type InferImplementation,
    type InferMembers,
} from "./dbus.js"

export const Variant = GLib.Variant
export type Variant<T extends string = any> = GLib.Variant<T>
