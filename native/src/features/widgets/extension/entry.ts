import { refreshFromAnswers, WIDGET_SCRIPT_API, widgetReads, type ExtensionInput } from './widgetExtension';

/**
 * What the widget extension's script exposes to Swift (native/targets/widgets/Refresh.swift).
 * Everything crosses as JSON text. `paneWidgetApi` and `paneWidgetReads` are read when the script
 * is generated (scripts/build-widget-script.mjs), which writes their answers beside the script. `paneWidgetRefresh` is asynchronous inside and has settled by
 * the time the call returns to Swift (nothing in it waits on anything but resolved promises), so
 * Swift reads `paneWidgetOutput` straight after: an `ExtensionOutput`, or `{ "error": "<kind>" }`.
 */
// SAFETY: the script's own globals, set below; nothing else in the bare context it runs in declares them.
const scope = globalThis as unknown as {
  paneWidgetApi: number;
  paneWidgetReads(readOnly: boolean): string;
  paneWidgetRefresh(input: string): void;
  paneWidgetOutput?: string;
};

scope.paneWidgetApi = WIDGET_SCRIPT_API;

scope.paneWidgetReads = readOnly => JSON.stringify(widgetReads(readOnly));

scope.paneWidgetRefresh = input => {
  scope.paneWidgetOutput = undefined;
  const failed = (error: unknown) => {
    // The error's class only: its message can carry a computer's name.
    scope.paneWidgetOutput = JSON.stringify({ error: error instanceof Error ? error.name : 'unknown' });
  };
  try {
    // SAFETY: Swift builds this text from the fields of ExtensionInput; a wrong shape fails below and keeps the last snapshot.
    void refreshFromAnswers(JSON.parse(input) as ExtensionInput).then(output => {
      scope.paneWidgetOutput = JSON.stringify(output);
    }, failed);
  } catch (error) {
    failed(error);
  }
};
