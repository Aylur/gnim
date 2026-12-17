import { GnomeRenderer } from "@gnim-js/gnome-shell"
import type { Console } from "console"
import type { GettextDomain } from "gnim/intl"
import type { CreateSettings } from "gnim/schema"
import { createContext, getContext, render } from "gnim"
import { createDomain } from "gnim/intl"
import { createSettings } from "gnim/schema"
import { createExtensionSchema } from "../org.gnome.shell.extensions.__extension-id__.gschema"
import { Extension } from "resource:///org/gnome/shell/extensions/extension.js"
import PanelButton from "./PanelButton"

interface ExtensionContext {
  logger: Console
  gettext: GettextDomain
  settings: CreateSettings<ReturnType<typeof createExtensionSchema>>
  extension: Extension
  renderer: GnomeRenderer
}

const ExtensionContext = createContext<ExtensionContext | null>(null)

export function useExtension() {
  const ctx = getContext(ExtensionContext)
  if (!ctx) throw Error("missing ExtensionContext")
  return ctx
}

export default class extends Extension {
  override enable(): void {
    const renderer = new GnomeRenderer()
    const ctx: ExtensionContext = {
      gettext: createDomain(this),
      settings: createSettings(this.getSettings(), createExtensionSchema()),
      logger: this.getLogger(),
      extension: this,
      renderer,
    }

    this.disable = render(renderer, () => (
      <ExtensionContext value={ctx}>
        <PanelButton />
      </ExtensionContext>
    ))
  }
}
