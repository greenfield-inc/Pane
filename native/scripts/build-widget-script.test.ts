import { createHash } from 'node:crypto';
import vm from 'node:vm';

import { describe, expect, it } from 'vitest';

import { WIDGET_SCRIPT_API, widgetReads, type ExtensionInput, type ExtensionOutput } from '../src/features/widgets/extension/widgetExtension';

import { bundleWidgetScript, compiledScriptIsForThisRuntime, packageFor, widgetScriptIsCurrent } from './build-widget-script.mjs';

describe('the widget extension\'s script', () => {
  it('is checked in as built from the current code', async () => {
    // Fails after a change to anything the script bundles: run `pnpm --filter @pane/native run build:widget-script`.
    // That rewrites the package the app carries, which ships over the air.
    expect(await widgetScriptIsCurrent()).toBe(true);
  });

  it('has a compiled-in copy written for this runtimeVersion and script contract', async () => {
    // Fails after a `runtimeVersion` bump or a new WIDGET_SCRIPT_API: run
    // `pnpm --filter @pane/native run build:widget-script --native`. That is a native change.
    expect(await compiledScriptIsForThisRuntime()).toBe(true);
  });

  it('is packaged with its reads, its contract version and a hash of exactly the bytes the app saves', async () => {
    const script = await bundleWidgetScript();
    const saved = packageFor(script);
    // SAFETY: the package is the output of this repository's own generator, read back as written.
    const parsed = JSON.parse(saved.package) as { api: number; reads: unknown; readsReadOnly: unknown; source: string };
    expect(parsed.source).toBe(script);
    expect(parsed.api).toBe(WIDGET_SCRIPT_API);
    expect(saved.api).toBe(WIDGET_SCRIPT_API);
    expect(parsed.reads).toEqual(widgetReads(false));
    expect(parsed.readsReadOnly).toEqual(widgetReads(true));
    expect(saved.sha256).toBe(createHash('sha256').update(Buffer.from(saved.package, 'utf8')).digest('hex'));
    // ASCII only: the same bytes whatever writes the text.
    expect(Buffer.byteLength(saved.package, 'utf8')).toBe(saved.package.length);
  });

  it('runs with nothing but the language: no React Native, no timers, no network', async () => {
    const context = vm.createContext({});
    vm.runInContext(await bundleWidgetScript(), context);
    const reads = JSON.parse(vm.runInContext('paneWidgetReads(false)', context) as string) as { channel: string }[];
    expect(reads.map(read => read.channel)).toContain('sessions:get-all-with-projects');

    const input: ExtensionInput = {
      computers: [{ id: 'devbox', name: 'Studio', color: { light: '#7c3aed', dark: '#c4b5fd' }, readOnly: false }],
      answers: { devbox: { 'sessions:get-all-with-projects': { status: 200, body: JSON.stringify({ ok: true, result: [] }) } } },
      files: {},
      now: Date.parse('2026-12-01T10:24:00Z'),
    };
    context.input = JSON.stringify(input);
    vm.runInContext('paneWidgetRefresh(input)', context);
    // JavaScriptCore settles every promise before the call returns to Swift; in Node that takes a turn of the loop.
    await new Promise(resolve => setImmediate(resolve));
    const output = JSON.parse(vm.runInContext('paneWidgetOutput', context) as string) as ExtensionOutput;
    expect(JSON.parse(output.snapshot)).toMatchObject({ version: 1, state: 'ready', machines: [{ name: 'Studio', label: 'Not up to date' }] });
  });

  it('answers with an error, never an exception, for input it cannot read', async () => {
    const context = vm.createContext({});
    vm.runInContext(await bundleWidgetScript(), context);
    vm.runInContext('paneWidgetRefresh("not json")', context);
    expect(JSON.parse(vm.runInContext('paneWidgetOutput', context) as string)).toEqual({ error: 'SyntaxError' });
  });
});
