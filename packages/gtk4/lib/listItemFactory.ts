import GObject from "gi://GObject?version=2.0"
import Gtk from "gi://Gtk?version=4.0"
import {
    appendChild,
    createRoot,
    createState,
    getScope,
    newObject,
    removeChild,
    render,
    type Accessor,
    type Buildable,
    type GnimNode,
    type Scope,
} from "gnim"
import { register } from "gnim/gobject"

export type Item<T extends GObject.Object> = Gtk.ListItem<T>
export type Factory<T extends GObject.Object> = (item: Accessor<Item<T> | null>) => GnimNode

@register({ GTypeName: "GnimListItemFactoryChild" })
class ListItemFactoryChild<T extends GObject.Object> extends GObject.Object implements Buildable {
    setValue!: (value: Item<T> | null) => void
    teardown!: () => void
    listItem: Item<T>

    constructor(listItem: Item<T>, scope: Scope, factory: Factory<T>) {
        super()
        this.listItem = listItem

        createRoot((teardown) => {
            const [value, setValue] = createState<Item<T> | null>(null)
            this.setValue = setValue
            this.teardown = teardown
            render(null, () => factory(value), this)
        }, scope)
    }

    [appendChild](child: GObject.Object) {
        if (child instanceof Gtk.Widget) {
            this.listItem.child = child
            return true
        }
        return false
    }

    [removeChild](child: GObject.Object) {
        if (this.listItem.child === child) {
            this.listItem.child = null
            return true
        }
        return this.listItem.child === null
    }
}

export function createListItemFactory<T extends GObject.Object>(
    fn: Factory<T>,
): Gtk.ListItemFactory {
    const scope = getScope()
    const itemMap = new Map<Item<T>, ListItemFactoryChild<T>>()

    return newObject(Gtk.SignalListItemFactory<Item<T>>, {
        onSetup(_, item) {
            itemMap.set(item, new ListItemFactoryChild(item, scope, fn))
        },
        onTeardown(_, item) {
            itemMap.get(item)?.teardown()
            itemMap.delete(item)
        },
        onBind(_, item) {
            itemMap.get(item)?.setValue(item)
        },
        onUnbind(_, item) {
            itemMap.get(item)?.setValue(null)
        },
    })
}
