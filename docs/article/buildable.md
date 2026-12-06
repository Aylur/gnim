# Buildable

The buildable interface allows you to implement custom object relations.

```ts
const appendChild: unique symbol
const removeChild: unique symbol
const setChildren: unique symbol

interface Buildable {
  [appendChild]?(child: GObject.Object): boolean
  [removeChild]?(child: GObject.Object): boolean
  [setChildren]?(children: GObject.Object[], prev: GObject.Object[]): boolean
}
```

All three methods are optional. Each returns whether it handled the operation:
on `false` the renderer falls back to its default behavior.

## `[appendChild]`

It is called with each child being attached to the object: once per child in JSX
order on first render, and for every child of the new list on reactive updates.
The child can be any kind of `GObject.Object` and may already be attached.
Return `true` if the child was attached.

```ts
class MyWidget extends Gtk.Widget {
  [appendChild](child: GObject.Object) {
    if (child instanceof Gtk.Widget) {
      child.set_parent(this)
      return true
    }
    return false
  }
}
```

## `[removeChild]`

It is called with each child being detached: on unmount, and for every child of
the previous list on reactive updates, before the new list is appended. Removal
does not imply destruction: during a reorder the same child is removed and
appended again. Return `true` if the child was detached.

```ts
class MyWidget extends Gtk.Widget {
  [removeChild](child: GObject.Object) {
    if (child instanceof Gtk.Widget && child.parent === this) {
      child.unparent()
      return true
    }
    return false
  }
}
```

## `[setChildren]`

It handles an update as a single bulk operation instead of per-child calls. It
receives the new and the previous child lists: `prev` is empty on first mount,
`children` is empty on unmount. When implemented, it takes precedence over
`[appendChild]` and `[removeChild]`. Return `true` if the update was handled,
`false` to fall back to the default behavior.

> [!NOTE]
>
> When a child is present in `prev` but not in `children` it implies the child
> should be disposed.

```ts
class MyWidget extends Gtk.Widget {
  [setChildren](children: GObject.Object[], prev: GObject.Object[]) {
    for (const child of prev) {
      // remove child
    }
    for (const child of children) {
      // append child
    }
    for (const child of prev.filter((child) => !children.includes(child))) {
      // destroy child
    }
  }
}
```

## Examples

### Grid Layout

The `Gtk.Buildable` interface uses custom `<layout/>` tags in its UI definitions
to define the layout of `Gtk.Grid`. These tags don't exist at runtime and so
cannot be used within JSX. To fix this, it's possible to implement a replacement
auxiliary object (similar to `Gtk.StackChild`). You can implement
`Gtk.Buildable` or Gnim's `Buildable` interface which requires less noise.

> [!TIP]
>
> `@gnim-js/gtk4` supports `Gtk.LayoutChild` which works as a proxy that
> forwards properties to the real layout child of its parent.
>
> ```tsx
> <Gtk.Grid>
>   <Gtk.GridLayoutChild column={0} row={0} columnSpan={2}>
>     <Gtk.Button />
>   </Gtk.GridLayoutChild>
> </Gtk.Grid>
> ```

```ts
import GObject from "gi://GObject?version=2.0"
import Gtk from "gi://Gtk?version=4.0"
import { appendChild, removeChild, type Buildable } from "gnim"
import { register } from "gnim/gobject"

interface GridChildProps {
  col: number
  row: number
  colSpan?: number
  rowSpan?: number
}

@register
export class GridChild extends GObject.Object implements Buildable {
  child: Gtk.Widget | null = null

  readonly col: number
  readonly row: number
  readonly colSpan: number
  readonly rowSpan: number

  constructor(props: GridChildProps) {
    super()
    this.col = props.col
    this.row = props.row
    this.colSpan = props.colSpan ?? 1
    this.rowSpan = props.rowSpan ?? 1
  }

  [appendChild](child: GObject.Object) {
    if (child instanceof Gtk.Widget) {
      this.child = child
      return true
    }
    return false
  }

  [removeChild](child: GObject.Object) {
    if (child === this.child) {
      this.child = null
      return true
    }
    return false
  }
}

@register
export class Grid extends Gtk.Grid implements Buildable {
  [appendChild](child: GObject.Object) {
    if (child instanceof GridChild && child.child) {
      this.attach(
        child.child,
        child.col,
        child.row,
        child.colSpan,
        child.rowSpan,
      )
      return true
    }
    return false
  }

  [removeChild](child: GObject.Object) {
    if (child instanceof GridChild && child.child) {
      this.remove(child.child)
      return true
    }
    return false
  }
}
```

> [!NOTE]
>
> This implementation does not cover every use case since it's possible that
> `appendChild` is called with a new widget after it's already a child of a
> Grid. It would also require a widget recreation to move the widget around. To
> support reactive position and child properties you can implement
> setters/getters for each `GridChild` property such that they move the child in
> the parent or implement signal handlers in `Grid` so that when a property
> changes it will move the widget accordingly.

```tsx
return (
  <Grid rowHomogeneous columnHomogeneous>
    <GridChild col={0} row={0}>
      <Gtk.Button>0 0</Gtk.Button>
    </GridChild>
    <GridChild col={1} row={0} colSpan={2}>
      <Gtk.Button>1 0</Gtk.Button>
    </GridChild>
    <GridChild col={0} row={1} colSpan={2}>
      <Gtk.Button>0 1</Gtk.Button>
    </GridChild>
    <GridChild col={2} row={1}>
      <Gtk.Button>2 1</Gtk.Button>
    </GridChild>
  </Grid>
)
```
