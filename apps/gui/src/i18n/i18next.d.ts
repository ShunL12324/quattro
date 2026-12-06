// Every key and its placeholders are typed from the English files (the reference locale): a key that
// does not exist, or a missing / misnamed placeholder, is a type error.
import "i18next";

import type activity from "./locales/en/activity.json";
import type app from "./locales/en/app.json";
import type changes from "./locales/en/changes.json";
import type chat from "./locales/en/chat.json";
import type common from "./locales/en/common.json";
import type errors from "./locales/en/errors.json";
import type files from "./locales/en/files.json";
import type members from "./locales/en/members.json";
import type notices from "./locales/en/notices.json";
import type panel from "./locales/en/panel.json";
import type settings from "./locales/en/settings.json";
import type tasks from "./locales/en/tasks.json";

declare module "i18next" {
  interface CustomTypeOptions {
    defaultNS: "common";
    resources: {
      activity: typeof activity;
      app: typeof app;
      changes: typeof changes;
      chat: typeof chat;
      common: typeof common;
      errors: typeof errors;
      files: typeof files;
      members: typeof members;
      notices: typeof notices;
      panel: typeof panel;
      settings: typeof settings;
      tasks: typeof tasks;
    };
  }
}
