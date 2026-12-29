// Adapted from GlanceCode (https://github.com/sousyllc/glancecode), MIT License, Copyright (c) 2026 Sousy LLC. See LICENSE.
// Owns the glasses page. A screen is a list of boxes; this turns them into SDK containers and
// sends the cheapest update: in-place text and image updates when the layout is unchanged, a rebuild otherwise.
import {
  CreateStartUpPageContainer,
  ImageContainerProperty,
  ImageRawDataUpdate,
  ListContainerProperty,
  ListItemContainerProperty,
  RebuildPageContainer,
  TextContainerProperty,
  TextContainerUpgrade,
} from '@evenrealities/even_hub_sdk';
import type { GlassesBridge } from './bridge';
import { clampBytes, fitLine } from './text';
import { later, type Cancel } from './timers';

/** Text brightness, 0 (off) to 4 (full). */
export type Brightness = 0 | 1 | 2 | 3 | 4;

export const BRIGHT: Brightness = 4;
export const DIM: Brightness = 2;
export const DIMMER: Brightness = 1;

interface BoxFrame {
  /** Container name: at most 16 characters, unique on the page. */
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** The one box on a page that receives gestures. */
  capture?: boolean;
  border?: boolean;
}

export interface TextBox extends BoxFrame {
  kind: 'text';
  lines: string[];
  brightness?: Brightness;
  pad?: number;
}

export interface ListBox extends BoxFrame {
  kind: 'list';
  items: string[];
}

/** A grayscale picture. `key` names what it shows; it is drawn and sent only when the key changes. */
export interface ImageBox extends BoxFrame {
  kind: 'image';
  key: string;
  /** Image bytes the glasses take (a PNG), drawn when the key changes. */
  draw(): Promise<Uint8Array>;
}

export type Box = TextBox | ListBox | ImageBox;

export interface Page {
  boxes: Box[];
  /** Names the question a press on this page's list answers: it changes when the question does, not when text around it does. */
  asks?: string;
}

const MAX_BOXES = 12;
const MAX_TEXT_BOXES = 8;
const MAX_IMAGE_BOXES = 4;
/** The firmware shows at most this many rows in one list. */
export const MAX_LIST_ITEMS = 20;
/** The simulator caps a list item at 63 UTF-8 bytes (Even's docs say 64 characters). */
const MAX_LIST_ITEM_BYTES = 63;
/** The simulator caps a text container at 999 UTF-8 bytes (Even's docs say 1,000 characters on create). */
const MAX_TEXT_BYTES = 999;
export const LIST_PAD = 4;
const TEXT_PAD = 4;
const LIST_ITEM_INSET = 16;

export function textContent(box: TextBox): string {
  return clampBytes(box.lines.join('\n'), MAX_TEXT_BYTES) || ' ';
}

export function listItems(box: ListBox): string[] {
  const maxPx = box.w - 2 * LIST_PAD - LIST_ITEM_INSET;
  return box.items.slice(0, MAX_LIST_ITEMS).map((item) => clampBytes(fitLine(item, maxPx), MAX_LIST_ITEM_BYTES) || ' ');
}

/** What a press on the page's list answers: its question, and the rows to pick from. */
function questionOf(page: Page): string {
  return JSON.stringify([page.asks ?? '', page.boxes.flatMap((box) => (box.kind === 'list' ? listItems(box) : []))]);
}

/** What `rebuildPageContainer` needs; changes to anything else go through `textContainerUpgrade`. */
function layoutKey(page: Page): string {
  return JSON.stringify(page.boxes.map((box) => (box.kind === 'list'
    ? [box.kind, box.name, box.x, box.y, box.w, box.h, Boolean(box.capture), Boolean(box.border), listItems(box)]
    : box.kind === 'image'
      ? [box.kind, box.name, box.x, box.y, box.w, box.h]
      : [box.kind, box.name, box.x, box.y, box.w, box.h, Boolean(box.capture), Boolean(box.border), box.pad ?? TEXT_PAD])));
}

/** Throws when a page breaks a G2 rule; screens are built to pass, so this guards against regressions. */
export function checkPage(page: Page): void {
  if (page.boxes.length === 0 || page.boxes.length > MAX_BOXES) throw new Error(`A page needs 1 to ${MAX_BOXES} boxes; got ${page.boxes.length}.`);
  if (page.boxes.filter((box) => box.kind === 'text').length > MAX_TEXT_BOXES) throw new Error(`A page holds at most ${MAX_TEXT_BOXES} text boxes.`);
  if (page.boxes.filter((box) => box.kind === 'image').length > MAX_IMAGE_BOXES) throw new Error(`A page holds at most ${MAX_IMAGE_BOXES} images.`);
  if (page.boxes.filter((box) => box.capture && box.kind !== 'image').length !== 1) throw new Error('A page needs exactly one box that captures input.');
  const names = new Set(page.boxes.map((box) => box.name));
  if (names.size !== page.boxes.length || [...names].some((name) => name.length > 16)) throw new Error('Box names must be unique and at most 16 characters.');
}

function containers(page: Page) {
  const textObject: TextContainerProperty[] = [];
  const listObject: ListContainerProperty[] = [];
  const imageObject: ImageContainerProperty[] = [];
  page.boxes.forEach((box, index) => {
    if (box.kind === 'image') {
      imageObject.push(new ImageContainerProperty({ containerID: index + 1, containerName: box.name, xPosition: box.x, yPosition: box.y, width: box.w, height: box.h }));
      return;
    }
    const frame = {
      containerID: index + 1,
      containerName: box.name,
      xPosition: box.x,
      yPosition: box.y,
      width: box.w,
      height: box.h,
      borderWidth: box.border ? 2 : 0,
      borderColor: box.border ? 13 : 0,
      borderRadius: box.border ? 6 : 0,
      isEventCapture: box.capture ? 1 : 0,
    };
    if (box.kind === 'list') {
      const items = listItems(box);
      listObject.push(new ListContainerProperty({
        ...frame,
        paddingLength: LIST_PAD,
        itemContainer: new ListItemContainerProperty({ itemCount: items.length, itemWidth: box.w - 2 * LIST_PAD, isItemSelectBorderEn: 1, itemName: items }),
      }));
    } else {
      textObject.push(new TextContainerProperty({
        ...frame,
        paddingLength: box.pad ?? TEXT_PAD,
        content: textContent(box),
        textColor: box.brightness ?? BRIGHT,
      }));
    }
  });
  const built: Partial<RebuildPageContainer> = {
    containerTotalNum: page.boxes.length, textObject, listObject,
  };
  if (imageObject.length) built.imageObject = imageObject;
  return built;
}

interface Shown {
  layout: string;
  texts: Map<string, { content: string; brightness: Brightness }>;
  /** Each image's key; an image not yet sent has none. */
  images: Map<string, string>;
}

function shownOf(page: Page): Shown {
  const texts = new Map<string, { content: string; brightness: Brightness }>();
  for (const box of page.boxes) {
    if (box.kind === 'text') texts.set(box.name, { content: textContent(box), brightness: box.brightness ?? BRIGHT });
  }
  return { layout: layoutKey(page), texts, images: new Map() };
}

/** What the last write sent: a rebuild or not, text upgrades, and images. */
export interface WriteSummary {
  rebuilt: boolean;
  texts: number;
  images: number;
}

/** A page the glasses did not take is sent again this much later, twice as long after each failure, up to the longest. */
const RESEND_MS = 500;
const RESEND_MAX_MS = 30_000;

/** The glasses answer a write they did not take with false. */
function taken(result: boolean): void {
  if (result === false) throw new Error('The glasses did not take the write.');
}

/** Serializes every write to the glasses; a page shown while a write is in flight replaces any older pending one. */
export class Display {
  private created = false;
  private shown: Shown | null = null;
  private pending: Page | null = null;
  private busy: Promise<void> | null = null;
  /** The newest page's question. */
  private wanted = '';
  /** The question on the lenses and when it got there; null while a write is changing it or one has failed. */
  private landed: { question: string; at: number } | null = null;
  private resend: Cancel | null = null;
  private failures = 0;
  /** When the last write to the glasses finished; the input router ignores phantom scrolls right after it. */
  lastWriteAt = 0;
  lastWrite: WriteSummary = { rebuilt: false, texts: 0, images: 0 };
  onPage: (page: Page) => void = () => {};

  constructor(private readonly bridge: GlassesBridge, private readonly wait: (fn: () => void, ms: number) => Cancel = later) {}

  /** When the newest page's question reached the lenses; Infinity while they don't show it. */
  get askedAt(): number {
    return this.landed?.question === this.wanted ? this.landed.at : Infinity;
  }

  /** Forget what is on the glasses, so the next page is sent in full. */
  invalidate(): void {
    this.shown = null;
    this.landed = null;
  }

  show(page: Page): Promise<void> {
    checkPage(page);
    this.resend?.cancel();
    this.pending = page;
    this.wanted = questionOf(page);
    this.onPage(page);
    this.busy ??= this.flush().finally(() => {
      this.busy = null;
    });
    return this.busy;
  }

  private async flush(): Promise<void> {
    while (this.pending) {
      const page = this.pending;
      this.pending = null;
      const question = questionOf(page);
      if (this.landed?.question !== question) this.landed = null;
      try {
        // A page that changed nothing on the glasses can't cause a phantom scroll, so swipes stay live.
        if (await this.write(page)) this.lastWriteAt = Date.now();
        this.landed ??= { question, at: Date.now() };
        this.failures = 0;
      } catch (error) {
        // The glasses may have dropped the write: they still show the page before, so this one goes again in full.
        this.invalidate();
        this.lastWriteAt = Date.now();
        console.error('[Pane glasses] display write failed', error);
        this.sendAgain(page);
      }
    }
  }

  private sendAgain(page: Page): void {
    // A newer page goes next anyway.
    if (this.pending) return;
    this.resend = this.wait(() => void this.show(page), Math.min(RESEND_MS * 2 ** this.failures, RESEND_MAX_MS));
    this.failures += 1;
  }

  /** Draws the whole page. Its list starts at the first row again, so a press on it waits again too. */
  private async rebuild(page: Page): Promise<void> {
    this.landed = null;
    taken(await this.bridge.rebuildPageContainer(new RebuildPageContainer(containers(page))));
  }

  /** Sends what changed; false when the glasses already show the page. */
  private async write(page: Page): Promise<boolean> {
    const next = shownOf(page);
    this.lastWrite = { rebuilt: true, texts: 0, images: 0 };
    if (!this.created) {
      const result = await this.bridge.createStartUpPageContainer(new CreateStartUpPageContainer(containers(page)));
      this.created = true;
      // A second startup call is refused; a failed one leaves later pages to rebuild.
      if (Number(result) !== 0) await this.rebuild(page);
      this.shown = next;
      await this.sendImages(page, next);
      return true;
    }
    const shown = this.shown;
    const changed = [...next.texts].filter(([name, want]) => {
      const have = shown?.texts.get(name);
      return !have || have.content !== want.content || have.brightness !== want.brightness;
    }).length;
    // A whole new screen goes in one rebuild: box-by-box upgrades would show the old body under
    // the new header for a moment.
    const wholeScreen = next.texts.size > 1 && changed === next.texts.size;
    if (!shown || shown.layout !== next.layout || wholeScreen) {
      await this.rebuild(page);
      this.shown = next;
      // A rebuilt image container is blank until its picture is sent.
      await this.sendImages(page, next);
      return true;
    }
    this.lastWrite = { rebuilt: false, texts: 0, images: 0 };
    let wrote = false;
    for (const [index, box] of page.boxes.entries()) {
      if (box.kind !== 'text') continue;
      const want = next.texts.get(box.name);
      const have = shown.texts.get(box.name);
      if (!want || (have && have.content === want.content && have.brightness === want.brightness)) continue;
      taken(await this.bridge.textContainerUpgrade(new TextContainerUpgrade({
        containerID: index + 1,
        containerName: box.name,
        content: want.content,
        textColor: want.brightness,
      })));
      shown.texts.set(box.name, want);
      this.lastWrite.texts += 1;
      wrote = true;
    }
    return (await this.sendImages(page, shown)) || wrote;
  }

  /** Sends each image whose key differs from the one `shown` holds; true when any was sent. */
  private async sendImages(page: Page, shown: Shown): Promise<boolean> {
    let wrote = false;
    for (const [index, box] of page.boxes.entries()) {
      if (box.kind !== 'image' || shown.images.get(box.name) === box.key) continue;
      // A picture that can't be drawn stays blank; the text beside it still shows.
      shown.images.set(box.name, box.key);
      let imageData: Uint8Array;
      try {
        imageData = await box.draw();
      } catch (error) {
        console.error('[Pane glasses] image not drawn', error);
        continue;
      }
      await this.bridge.updateImageRawData(new ImageRawDataUpdate({ containerID: index + 1, containerName: box.name, imageData }));
      this.lastWrite.images += 1;
      wrote = true;
    }
    return wrote;
  }
}
