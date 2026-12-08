import { BaseApp } from "@zeppos/zml/base-app";
import { cleanupStaleFiles, handleReceivedFile } from "./lib/files";

App(
  BaseApp({
    globalData: {
      // "<key>_<page>" -> image path on the watch, so media is fetched once per session.
      images: {},
      imageOrder: [],
      stagedByThread: {},
    },
    onCreate() {
      // Clear leftover media/remote PNGs from previous app sessions so watch flash never fills up.
      cleanupStaleFiles();
    },
    // Registered once at app level because ZML's page-level offFile() unbinds inbox globally on page destroy.
    onReceivedFile(fileObj) {
      handleReceivedFile(fileObj);
    },
  }),
);
