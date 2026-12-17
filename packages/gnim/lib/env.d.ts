interface ImportMeta {
    GNIM_DISABLE_GLOBAL_OVERRIDES?: boolean
}

declare module "gi://GLib" {
    import GLib from "gi://GLib?version=2.0"
    export default GLib
}

declare module "gi://Gio" {
    import Gio from "gi://Gio?version=2.0"
    export default Gio
}

declare module "gi://GObject" {
    import GObject from "gi://GObject?version=2.0"
    export default GObject
}
