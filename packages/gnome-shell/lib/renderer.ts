import Clutter from "gi://Clutter"
import GObject from "gi://GObject"
import St from "gi://St"
import { BaseRenderer, MissingMethodError, type CC, type CCProps } from "gnim"

export class GnomeRenderer extends BaseRenderer {
    constructObject(element: CC, props: Record<string, unknown>): GObject.Object {
        return this.newObject(element, props as CCProps<GObject.Object>)
    }

    createText(string: string): GObject.Object {
        return St.Label.new(string)
    }

    setProperty(object: GObject.Object, key: string, value: unknown): void {
        if (object instanceof Clutter.Actor && key === "visible" && typeof value === "boolean") {
            /**
             * special-cased for conveniency, otherwise users would have to specify a reactive
             * `visible` prop with {@link Clutter.Actor.prototype.showOnSetParent} set to false
             */
            object.visible = value
            return
        }

        super.setProperty(object, key, value)
    }

    appendChild(parent: GObject.Object, child: GObject.Object): void {
        if (parent instanceof Clutter.Actor) {
            if (child instanceof Clutter.Actor) {
                return parent.add_child(child)
            }
            if (child instanceof Clutter.Action) {
                return parent.add_action(child)
            }
            if (child instanceof Clutter.Constraint) {
                return parent.add_constraint(child)
            }
            if (child instanceof Clutter.LayoutManager) {
                return parent.set_layout_manager(child)
            }
        }

        throw new MissingMethodError("appendChild", parent, child)
    }
    removeChild(parent: GObject.Object, child: GObject.Object): void {
        if (parent instanceof Clutter.Actor) {
            if (child instanceof Clutter.Action) {
                return parent.remove_action(child)
            }
            if (child instanceof Clutter.Actor) {
                return parent.remove_child(child)
            }
            if (child instanceof Clutter.Constraint) {
                return parent.remove_constraint(child)
            }
            if (child instanceof Clutter.LayoutManager) {
                return parent.set_layout_manager(null)
            }
        }

        throw new MissingMethodError("removeChild", parent, child)
    }

    disposeObject(object: GObject.Object): void {
        if (object instanceof Clutter.Actor) {
            object.destroy()
        }
    }
}
