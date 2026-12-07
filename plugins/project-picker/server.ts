// bb-plugin-project-picker — backend entry.
//
// Everything this plugin does happens in the new-thread composer (app.tsx);
// the server only exists because every plugin needs one.
import type { BbPluginApi } from "@get-bb/plugin-sdk";

export default async function plugin(bb: BbPluginApi) {
  bb.log.info("loaded");
}
