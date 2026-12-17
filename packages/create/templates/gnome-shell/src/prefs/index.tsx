import { GtkRenderer } from "@gnim-js/gtk4"
import type { Console } from "console"
import Adw from "gi://Adw"
import { createContext, getContext, render } from "gnim"
import { createDomain, type GettextDomain } from "gnim/intl"
import { createSettings, type CreateSettings } from "gnim/schema"
import { createExtensionSchema } from "../org.gnome.shell.extensions.__extension-id__.gschema"
import { ExtensionPreferences } from "resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js"
import PreferencesPage from "./PreferencesPage"

interface PrefsContext {
  logger: Console
  gettext: GettextDomain
  settings: CreateSettings<ReturnType<typeof createExtensionSchema>>
  window: Adw.PreferencesWindow
  renderer: GtkRenderer
}

const PrefsContext = createContext<PrefsContext | null>(null)

export function usePrefs() {
  const ctx = getContext(PrefsContext)
  if (!ctx) throw Error("missing PrefsContext")
  return ctx
}

export default class extends ExtensionPreferences {
  override async fillPreferencesWindow(window: Adw.PreferencesWindow) {
    const renderer = new GtkRenderer()
    const settings = createSettings(this.getSettings(), createExtensionSchema())
    const logger = this.getLogger()
    const gettext = createDomain(this)

    const dispose = render(renderer, () => {
      return (
        <PrefsContext value={{ settings, logger, gettext, window, renderer }}>
          <Adw.PreferencesWindow
            construct={window}
            onCloseRequest={() => (dispose(), false)}
          >
            <PreferencesPage />
          </Adw.PreferencesWindow>
        </PrefsContext>
      )
    })
  }
}
