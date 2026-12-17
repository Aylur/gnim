import {
  defineSchemaList,
  Schema,
  variant as v,
  gettext as t,
} from "gnim/schema"
import { uuid, "settings-schema" as id } from "../metadata.json"

export const createExtensionSchema = () =>
  new Schema(id)
    .key("simple-key", "s", {
      default: "hello",
      summary: t("An example simple setting"),
    })
    .key("complex-key", "a{sv}", {
      default: {
        key1: v("a{ss}", { nested: "value" }),
        key2: v("s", "value"),
      },
      summary: t("An example complex setting"),
    })

const schemaList = /* @__PURE__ */ defineSchemaList({
  gettextDomain: uuid,
  schemas: [/* @__PURE__ */ createExtensionSchema()],
})

export default schemaList
