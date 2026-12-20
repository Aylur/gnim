# DBus

Utilities for declaring DBus interfaces and using them as services or client
proxies in a fully typed manner.

Read more about using DBus in GJS on
[gjs.guide](https://gjs.guide/guides/gio/dbus.html).

::: details What is DBus

DBus is a message bus for interprocess communication: processes connect to a
shared bus, usually the session bus, or the system bus for system-wide services,
and exchange messages.

On connection, each process is assigned a unique name such as `:1.42`. Since
unique names are unpredictable, a process can additionally request a well-known
name such as `com.example.MyApplication`, which is what makes IPC practical:
clients address the service by its well-known name without having to know which
process currently provides it. A `Gio.Application` instance automatically owns
its application ID as a well-known name on the session bus.

Under a name, a process exports objects identified by object paths such as
`/com/example/MyApplication/window1`, and each object can export multiple
interfaces that they implement. Addressing a remote property, method or signal
therefore takes the triple of name, object path and interface name.

:::

## Example usage

```ts
import { createDBusInterface, property, method, signal } from "gnim/dbus"

const MyInterface = createDBusInterface("example.gnim.MyInterface", {
  MyProperty: property("s"),
  MyMethod: method(["s"], ["s"]),
  MySignal: signal("s"),
})
```

Use it as a service:

```ts
const service = await MyInterface.serve({
  name: "example.gnim.MyInterface",
  objectPath: "/example/gnim/MyInterface",
  implementation: (emitter) => ({
    MyProperty: "initial value",
    MyMethod(str): [string] {
      emitter.MySignal(str)
      return [str]
    },
  }),
})

service.connect("my-signal", (_, str) => {
  console.log(`MySignal emitted with argument: "${str}"`)
})

service.connect("notify::my-property", () => {
  console.log(`MyProperty set to ${service.MyProperty}`)
})
```

Use it as a proxy:

```ts
const proxy = await MyInterface.proxy({
  name: "example.gnim.MyInterface",
  objectPath: "/example/gnim/MyInterface",
})

proxy.connect("my-signal", (_, str: string) => {
  console.log(`MySignal emitted with argument: "${str}"`)
})

proxy.connect("notify::my-property", () => {
  console.log(`MyProperty set to ${proxy.MyProperty}`)
})

proxy.MyProperty = "new value"

const [value] = await proxy.MyMethod("hello")
console.log(value) // "hello"
```

Both services and proxies are `GObject.Object` instances: DBus signals are also
GObject signals and DBus properties are also GObject properties, using
kebab-cased names.

> [!TIP]
>
> They are also fully annotated for
> [TypeScript](/reference/typescript#type-annotations) and can be used with Gnim
> primitives.
>
> ```ts
> connectSignal(service, "my-signal", (str) => {
>   console.log(`MySignal emitted with argument: "${str}"`)
> })
>
> const myProperty = bind(service, "my-property")
>
> effect(() => {
>   console.log(`value of MyProperty: ${myProperty()}`)
> })
> ```

## `createInterfaceInfo`

Declares a DBus interface. The result is a
[`Gio.DBusInterfaceInfo`](https://docs.gtk.org/gio/struct.DBusInterfaceInfo.html)
which also carries the types of the declaration, from which services, proxies
and the rest of the functions infer their types.

```ts
function createInterfaceInfo<T>(
  name: string,
  interfaceDeclaration: T,
): InterfaceInfo<T>
```

DBus uses [GVariant type strings](/article/gvariant) to declare the types of
properties, method shapes and signal arguments.

### `property`

Declares a DBus property.

```ts
function property(type: string, access?: "r" | "w" | "rw"): PropertyDeclaration
```

Properties are read-write by default. Pass `"r"` to declare a read-only or `"w"`
to declare a write-only property, which is reflected in the types of the service
implementation and the proxy.

### `method`

Declares a DBus method.

```ts
type Arg = string | { name: string; type: string }

function method(...inArgs: Arg[]): MethodDeclaration
function method(inArgs: Arg[], outArgs: Arg[]): MethodDeclaration
```

Return values are declared as a list of out arguments, which implementations
return and callers receive as a tuple.

> [!NOTE]
>
> Optionally, you can declare the name of the arguments for DBus inspection by
> passing a `{ name: string, type: string }` object instead of just the type
> string.
>
> ```ts
> method([{ name: "str", type: "s" }], ["s"])
> ```

### `signal`

Declares a DBus signal.

```ts
type Arg = string | { name: string; type: string }

function signal(...args: Arg[]): SignalDeclaration
```

Unlike GObject signals, DBus signals do not have return types.

## Services

### `createServiceClass`

Creates a `GObject.Object` subclass that registers the properties and signals of
the interface.

```ts
function createServiceClass<T>(
  info: InterfaceInfo<T>,
  gtypeName?: string, // default: derived from the interface name
): ServiceClass<T>
```

Instantiate it with an implementation and export it on a connection.

```ts
const myInterface = createInterfaceInfo(NAME, {/* declarations */})

const MyService = createServiceClass(myInterface)

const service = new MyService((emitter) => ({
  // implementation
}))

service.export(Gio.DBus.session, "/example/gnim/MyInterface")
```

> [!NOTE]
>
> To own a name other than the application ID of the main `Gio.Application`
> instance, you can use [`serve`](#serve) or
> [`Gio.bus_own_name`](https://docs.gtk.org/gio/func.bus_own_name.html).

### `serve`

Instantiates `serviceClass` with the given implementation and attempts to own
`name` and export it at `objectPath` on `busType`. It rejects if the name is
owned by another process.

```ts
function serve<T extends InterfaceDeclaration>(
  serviceClass: ServiceClass<T>,
  props: {
    busType?: Gio.BusType // default: Gio.BusType.SESSION
    name?: string // default: the interface name
    objectPath?: string // default: the interface name as a path
    flags?: Gio.BusNameOwnerFlags // default: Gio.BusNameOwnerFlags.NONE
    cancellable?: Gio.Cancellable // unexports the service
    implementation: (emitter: ServiceEmitter<T>) => ServiceImplementation<T>
  },
): Promise<ServiceInstance<T>>
```

### Implementing properties

Read-write properties can be implemented either as plain data properties or as
getter/setter pairs. Changes to data properties are detected automatically,
while getters/setters have to notify through `emitter`. Read-only properties are
implemented with a getter and write-only properties with a setter.

```ts
const service = new MyService((emitter) => ({
  // data property: assignments automatically emit
  // PropertiesChanged and notify:: when the value changes
  MyProperty: "initial value",

  // getter/setter property: has to emit manually
  get MyOtherProperty() {
    return internalValue
  },
  set MyOtherProperty(value: string) {
    internalValue = value
    emitter.MyOtherProperty()
    emitter.ReadOnlyProperty()
  },

  get ReadOnlyProperty() {
    return this.MyOtherProperty + "ReadOnly"
  },

  set WriteOnlyProperty(value: number) {
    writeOnlyValue = value
  },
}))
```

### Implementing methods

Methods take their in arguments as parameters and return their out arguments as
a tuple, either synchronously or as a `Promise`. Methods with no out arguments
return nothing.

```ts
const service = new MyService((emitter) => ({
  MySyncMethod(str): [string] {
    return [str]
  },
  async MyAsyncMethod(str): Promise<[string]> {
    await somethingAsync()
    return [str]
  },
}))
```

Thrown errors are returned to the caller as DBus errors. Errors with a dotted
`name`, such as `com.example.Error.Failed`, are returned with that DBus error
name.

### Implementation classes

`ServiceImplementation` and `ServiceEmitter` are the implementation and emitter
types of a declared interface, which is useful for implementing services as
classes.

```ts
import type { InferEmitter, InferImplementation } from "gnim/dbus"

type MyImplementation = InferImplementation<typeof MyInterface>
type MyEmitter = InferEmitter<typeof MyInterface>

class Implementation implements MyImplementation {
  private emitter: MyEmitter

  constructor(emitter: MyEmitter) {
    this.emitter = emitter
  }

  MyProperty = "initial value"

  MyMethod(str: string): [string] {
    this.emitter.MySignal(str)
    return [str]
  }
}

const service = new MyService((emitter) => new Implementation(emitter))
```

### The service object

The class returned by `createServiceClass` is an instance of `GObject.Object`
exposing the interface.

- Its properties read and write through the implementation and enforce access
  flags. Assigning a data property automatically emits `PropertiesChanged` and
  `notify::`.
- Its methods invoke the implementation directly.
- DBus signals and property changes are also emitted as GObject signals, which
  can be connected to with their kebab-cased names, such as `my-signal` or
  `notify::my-property`.

```ts
class ServiceInstance extends GObject.Object {
  implementation: ServiceImplementation<T>
  export(connection: Gio.DBusConnection, objectPath?: string): boolean
  unexport(): void
}
```

### `exportObject`

Exports an implementation at `objectPath` on `bus` directly.

```ts
function exportObject<T>(
  interfaceInfo: InterfaceInfo<T>,
  implementation: (emitter: ServiceEmitter<T>) => ServiceImplementation<T>,
  options?: {
    bus?: Gio.DBusConnection // default: Gio.DBus.session
    name?: string // default: the interface name
    objectPath?: string // default: the interface name as a path
    cancellable?: Gio.Cancellable // unexports the object
  },
): () => void
```

The object can be unexported by calling the returned function or ba canceling
the `cancellable`.

```ts
const unexport = exportObject(MyInterface, (emitter) => ({
  MyProperty: "initial value",
  MyMethod(str): [string] {
    emitter.MySignal(str)
    return [str]
  },
}))
```

Since no GObject is created, property changes and signals are only emitted on
DBus. Unlike with [the service object](#the-service-object), assigning a data
property of the implementation directly does not emit `PropertiesChanged`, it
has to be notified through the `emitter`.

## Proxies

### `createProxyClass`

Creates a proxy class for `info`. Instances are `GObject.Object`s.

```ts
function createProxyClass<T>(
  info: InterfaceInfo<T>,
  gtypeName?: string, // default: derived from the interface name
): ProxyClass<T>
```

Instead of using [`proxy`](#proxy), the class can also be instantiated with the
`new` operator and initialized manually.

```ts
const myProxy = new MyProxy({
  name: "example.gnim.MyInterface",
  objectPath: "/example/gnim/MyInterface",
})

myProxy.init() // blocks IO
print(myProxy.MyProperty)

// non blocking
myProxy.initAsync().then(() => {
  print(myProxy.MyProperty)
})
```

### `proxy`

Instantiates `proxyClass` and asynchronously initializes it, which attempts to
proxy `name`'s object at `objectPath` on the `bus` connection.

```ts
function proxy<T>(
  proxyClass: ProxyClass<T>,
  props?: {
    bus?: Gio.DBusConnection // default: Gio.DBus.session
    name?: string // default: the interface name
    objectPath?: string // default: the interface name as a path
    flags?: Gio.DBusProxyFlags // default: Gio.DBusProxyFlags.NONE
    timeout?: number // default: 10_000
  },
): Promise<ProxyInstance<T>>
```

### The proxy object

- Property reads are served from a cache which is kept in sync through
  `PropertiesChanged` signals. If a value is missing from the cache, it is
  fetched with a blocking call.
- Property writes update the cache optimistically and set the remote property
  asynchronously. If the remote write fails, the cached value is rolled back.
- Methods are invoked asynchronously and resolve their out arguments as a tuple,
  or an empty tuple for methods without out arguments. They reject with a
  `GLib.Error` if the remote implementation throws.
- DBus signals and property changes are emitted as GObject signals, which can be
  connected to with their kebab-cased names, such as `my-signal` or
  `notify::my-property`.

### `call`

Invokes a method of a remote object without creating a proxy object.

```ts
function call<T, M extends keyof Methods<T>>(
  interfaceInfo: InterfaceInfo<T>,
  methodName: M,
  parameters: Parameters<Methods<T>[M]>,
  options?: CallOptions,
): Promise<ReturnType<Methods<T>[M]>>

function callSync<T, M extends keyof Methods<T>>(
  interfaceInfo: InterfaceInfo<T>,
  methodName: M,
  parameters: Parameters<Methods<T>[M]>,
  options?: CallOptions,
): ReturnType<Methods<T>[M]>

interface CallOptions {
  bus?: Gio.DBusConnection // default: Gio.DBus.session
  name?: string // default: the interface name
  objectPath?: string // default: the interface name as a path
  cancellable?: Gio.Cancellable
  flags?: Gio.DBusCallFlags // default: Gio.DBusCallFlags.NONE
  timeout?: number // default: -1
}
```

Example:

```ts
const [value] = await call(MyInterface, "MyMethod", ["hello"], {
  name: "example.gnim.MyInterface",
  objectPath: "/example/gnim/MyInterface",
})
```

### `getProperty`

Fetches the value of a property of a remote object without creating a proxy.

```ts
function getProperty<T, P extends keyof ReadableProperties<T>>(
  interfaceInfo: InterfaceInfo<T>,
  propertyName: P,
  options?: CallOptions,
): Promise<ReadableProperties<T>[P]>

function getPropertySync<T, P extends keyof ReadableProperties<T>>(
  interfaceInfo: InterfaceInfo<T>,
  propertyName: P,
  options?: CallOptions,
): ReadableProperties<T>[P]
```

```ts
const value = await getProperty(MyInterface, "MyProperty", {
  name: "example.gnim.MyInterface",
  objectPath: "/example/gnim/MyInterface",
})
```

### `setProperty`

Sets the value of a property of a remote object without creating a proxy.

```ts
function setProperty<T, P extends keyof WritableProperties<T>>(
  interfaceInfo: InterfaceInfo<T>,
  propertyName: P,
  value: WritableProperties<T>[P],
  options?: CallOptions,
): Promise<void>

function setPropertySync<T, P extends keyof WritableProperties<T>>(
  interfaceInfo: InterfaceInfo<T>,
  propertyName: P,
  value: WritableProperties<T>[P],
  options?: CallOptions,
): void
```

```ts
await setProperty(MyInterface, "MyProperty", "new value", {
  name: "example.gnim.MyInterface",
  objectPath: "/example/gnim/MyInterface",
})
```

### `signalSubscribe`

Subscribes to a signal of a remote object without creating a proxy.

```ts
function signalSubscribe<T, S extends keyof Signals<T>>(
  interfaceInfo: InterfaceInfo<T>,
  signalName: S,
  callback: (...args: Parameters<Signals<T>[S]>) => void,
  options?: {
    bus?: Gio.DBusConnection // default: Gio.DBus.session
    name?: string // default: the interface name
    objectPath?: string // default: the interface name as a path
    cancellable?: Gio.Cancellable
    arg0?: string // only match signals whose first argument is arg0
    flags?: Gio.DBusSignalFlags // default: Gio.DBusSignalFlags.NONE
  },
): () => void
```

It returns a function that ends the subscription, which also happens when
`cancellable` is cancelled.

```ts
const unsubscribe = signalSubscribe(
  MyInterface,
  "MySignal",
  (str) => {
    console.log(`MySignal emitted with argument: "${str}"`)
  },
  {
    name: "example.gnim.MyInterface",
    objectPath: "/example/gnim/MyInterface",
  },
)
```

## `createDBusInterface`

Declares a DBus interface and creates both its service and proxy class.

```ts
function createDBusInterface<T extends InterfaceDeclaration>(
  name: string,
  interfaceDeclaration: T,
): DBusInterface<T>

interface DBusInterface<T extends InterfaceDeclaration> {
  Proxy: ProxyClass<T>
  Service: ServiceClass<T>
  serve(props: ServeProps<T>): Promise<ServiceInstance<T>>
  proxy(props?: ProxyProps): Promise<ProxyInstance<T>>
}
```

It is a shorthand for [`createInterfaceInfo`](#createinterfaceinfo),
[`createServiceClass`](#createserviceclass) and `createProxyClass`, with
[`serve`](#serve) and [`proxy`](#proxy) bound to the created classes.
