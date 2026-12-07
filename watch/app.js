import { BaseApp } from "@zeppos/zml/base-app";

App(
  BaseApp({
    globalData: {
      // "<key>_<page>" -> image path on the watch, so media is fetched once per session.
      images: {},
      // Set by pages that want the thread list refreshed when they go back.
      dirty: false,
    },
    onCreate() {},
    onDestroy() {},
  }),
);
