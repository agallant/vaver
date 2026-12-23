/// <reference types="vite/client" />

declare const __BUILD_SHA__: string;
declare const __BUILD_LABEL__: string;

/** Files an installed app is opened with (file handlers; Chromium). */
interface LaunchParams {
  readonly files: readonly FileSystemFileHandle[];
}
interface Window {
  launchQueue?: { setConsumer(consumer: (params: LaunchParams) => void): void };
}
