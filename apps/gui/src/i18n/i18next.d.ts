// Every key and its placeholders are typed from the English files (the reference locale), through
// resources.d.ts, which keeps each text as a literal type (generated: `pnpm i18n:types`; `pnpm check`
// fails when it is stale). A key that does not exist, or a missing / misnamed {{placeholder}}
// argument, is a type error.
import "i18next";

import type { Resources } from "./resources";

declare module "i18next" {
  interface CustomTypeOptions {
    defaultNS: "common";
    resources: Resources;
  }
}
