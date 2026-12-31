import { useEffect, useState } from 'react';
import type { NotifyItem } from '../../../../../shared/types/notify';
import { questionsOf } from '../../../../../shared/approvalReply';
import { isLightTheme, useTheme } from '../../../contexts/ThemeContext';
import { readSummaryPage } from '../summaryPage';
import { machineFileLinks, readMachineDoc } from '../machineDoc';
import { fileImage, pageImages, type TabImages, type ViewerImage } from './approvalImages';
import { shownTabImages } from './imageViewerStore';

/** The Explainer's tab key; a linked file's is `link:<path>`. */
export const SUMMARY_TAB_KEY = 'summary';
export function linkTabKey(path: string): string {
  return `link:${path}`;
}

/** An option's picture, on the Decide tab. */
export function choiceTabKey(path: string): string {
  return `choice:${path}`;
}

/** Where an approval can hold images, in tab order: its options' pictures, the Explainer, then each linked file. */
function imageTabs(item: NotifyItem): Array<{ tabKey: string; label: string; path?: string }> {
  const pictures = new Map(questionsOf(item).flatMap((question) => question.choices).flatMap((choice) => (choice.image ? [[choice.image, choice.label] as const] : [])));
  return [
    ...[...pictures].map(([path, label]) => ({ tabKey: choiceTabKey(path), label, path })),
    { tabKey: SUMMARY_TAB_KEY, label: 'Explainer' },
    ...machineFileLinks(item).map((link) => ({ tabKey: linkTabKey(link.path), label: link.label, path: link.path })),
  ];
}

/** One tab's images, read from the machine that holds the approval (the same reads its tabs make). */
async function readTab(item: NotifyItem, tab: { tabKey: string; label: string; path?: string }, dark: boolean): Promise<ViewerImage[]> {
  if (!tab.path) {
    const page = await readSummaryPage(item, dark ? 'dark' : 'light');
    return page.kind === 'page' || page.kind === 'template' ? pageImages(page.html, tab.label, tab.tabKey, { kind: 'summary' }) : [];
  }
  const doc = await readMachineDoc(item, tab.path);
  if (doc.kind === 'html') return pageImages(doc.html, tab.label, tab.tabKey, { kind: 'link', path: tab.path });
  if (doc.kind === 'image') return fileImage(doc.dataUrl, tab.label, tab.tabKey);
  return [];
}

/**
 * Every image in the approval, tab by tab, while `active` (the viewer is open). A tab already on
 * screen is taken as shown; the others are read in the background and fill in as they arrive.
 */
export function useApprovalImages(item: NotifyItem, active: boolean): TabImages[] {
  const { theme } = useTheme();
  const dark = !isLightTheme(theme);
  const [tabs, setTabs] = useState<TabImages[]>([]);
  const tabKeys = imageTabs(item).map((tab) => tab.tabKey).join('\n');
  useEffect(() => {
    if (!active) {
      setTabs([]);
      return;
    }
    let live = true;
    const wanted = imageTabs(item);
    const shown = new Map(wanted.map((tab) => [tab.tabKey, shownTabImages(item.id, tab.tabKey)]));
    setTabs(wanted.map((tab) => ({ tabKey: tab.tabKey, images: shown.get(tab.tabKey) })));
    for (const tab of wanted) {
      if (shown.get(tab.tabKey)) continue;
      void readTab(item, tab, dark).catch(() => []).then((images) => {
        if (!live) return;
        setTabs((current) => current.map((entry) => (entry.tabKey === tab.tabKey ? { tabKey: entry.tabKey, images } : entry)));
      });
    }
    return () => { live = false; };
    // A new version of the approval can change its pages; its other changes don't.
  }, [active, item.id, item.version, item.summaryPage, tabKeys, dark]); // oxlint-disable-line react/exhaustive-deps -- read again only when the approval's pages can have changed
  return tabs;
}
