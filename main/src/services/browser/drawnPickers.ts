/**
 * A page drawn as a picture from a hidden window can't show the menus Chromium opens as windows of
 * their own: a dropdown's and a date field's. browserPagePreload.ts runs this in such a page's
 * frames, outside the page's own world, so both open inside the page, where the picture has them.
 */

/** For a dropdown `drawDropdowns` switched: its list, whatever the site's style, and no second arrow. */
export const DRAWN_SELECT_CSS = 'select::picker(select) { appearance: base-select !important; } select::picker-icon { display: none !important; }';

/**
 * Chromium's own dropdown, drawn by the page: the mouse, arrows, letters and Enter work as usual. A
 * dropdown looks as its site made it until the person uses it, and again once they leave it.
 */
export function drawDropdowns(): void {
  const use = (event: Event) => {
    const select = event.composedPath()[0];
    if (!event.isTrusted || !(select instanceof HTMLSelectElement) || select.multiple || select.size > 1) return;
    const { style } = select;
    if (style.getPropertyValue('appearance') === 'base-select') return;
    // It keeps its place and size, which the drawn kind would change.
    const { display, fontSize } = getComputedStyle(select);
    const drawn = { appearance: 'base-select', 'box-sizing': 'border-box', display: display === 'block' ? 'flex' : display, width: `${select.offsetWidth}px`, height: `${select.offsetHeight}px`, 'min-height': '0px', 'font-size': fontSize };
    const before = Object.entries(drawn).map(([name, value]) => ({ name, value, was: style.getPropertyValue(name), priority: style.getPropertyPriority(name) }));
    for (const { name, value } of before) style.setProperty(name, value, 'important');
    const leave = ({ relatedTarget }: FocusEvent) => {
      // The focus only moved into its open list.
      if (relatedTarget instanceof Node && select.contains(relatedTarget)) return;
      select.removeEventListener('focusout', leave);
      // What the page changed meanwhile stays.
      for (const { name, value, was, priority } of before) if (style.getPropertyValue(name) === value) style.setProperty(name, was, priority);
    };
    select.addEventListener('focusout', leave);
  };
  addEventListener('mousedown', use, true);
  addEventListener('keydown', use, true);
}

const CALENDAR_CSS = `
  div { font: 13px system-ui; color: #1c1c1c; }
  .days { display: grid; grid-template-columns: repeat(7, 28px); }
  .head { display: flex; align-items: center; }
  .head span { flex: 1; text-align: center; }
  button { all: unset; box-sizing: border-box; min-width: 28px; height: 28px; text-align: center; border-radius: 4px; cursor: pointer; }
  button:hover { background: #e4e4e4; }
  button:disabled { color: #aaa; pointer-events: none; }
  button[aria-pressed=true] { background: #1a56c4; color: #fff; }
`;

const DAY_MS = 86_400_000;

/** A click on a date field opens a calendar under it. Typing still goes to the field, as before. */
export function drawDatePickers(): void {
  let close: (() => void) | undefined;

  const open = (input: HTMLInputElement) => {
    const box = document.createElement('div');
    box.popover = 'manual';
    const at = input.getBoundingClientRect();
    box.style.cssText = `all:initial;position:fixed;inset:auto;padding:6px;background:#fff;border:1px solid #888;border-radius:6px;left:${Math.max(0, Math.min(at.left, innerWidth - 224))}px;${at.bottom + 240 > innerHeight && at.top > innerHeight - at.bottom ? `bottom:${innerHeight - at.top}px` : `top:${at.bottom}px`}`;
    const root = box.attachShadow({ mode: 'closed' });
    const style = new CSSStyleSheet();
    style.replaceSync(CALENDAR_CSS);
    root.adoptedStyleSheets = [style];
    // The field keeps the focus, and the page's own click handlers don't hear the calendar.
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) box.addEventListener(type, event => { event.stopPropagation(); if (type === 'mousedown') event.preventDefault(); });

    const start = input.valueAsDate ?? new Date();
    let year = start.getUTCFullYear();
    let month = start.getUTCMonth();
    const button = (label: string, name: string, press: () => void) => {
      const made = document.createElement('button');
      made.textContent = label;
      made.ariaLabel = name;
      made.addEventListener('click', press);
      return made;
    };
    const draw = () => {
      const first = new Date(0);
      first.setUTCFullYear(year, month, 1);
      year = first.getUTCFullYear();
      month = first.getUTCMonth();
      const turn = (months: number) => () => { month += months; draw(); };
      const title = document.createElement('span');
      title.textContent = first.toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
      const head = document.createElement('div');
      head.className = 'head';
      head.append(button('«', 'Previous year', turn(-12)), button('‹', 'Previous month', turn(-1)), title, button('›', 'Next month', turn(1)), button('»', 'Next year', turn(12)));
      const days = document.createElement('div');
      days.className = 'days';
      for (let day = first.getTime(); new Date(day).getUTCMonth() === month; day += DAY_MS) {
        const value = new Date(day).toISOString().slice(0, 10);
        const pick = button(String(new Date(day).getUTCDate()), value, () => {
          input.value = value;
          input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
          close?.();
        });
        pick.disabled = (input.min !== '' && value < input.min) || (input.max !== '' && value > input.max);
        pick.ariaPressed = String(value === input.value);
        if (days.childElementCount === 0) pick.style.gridColumnStart = String(first.getUTCDay() + 1);
        days.append(pick);
      }
      root.replaceChildren(head, days);
    };
    draw();
    // Inside an open dialog, or the dialog would make the calendar inert.
    (input.closest('dialog') ?? document.body).append(box);
    box.showPopover();
    close = () => { close = undefined; box.remove(); };
  };

  addEventListener('click', event => {
    const input = event.composedPath()[0];
    if (!event.isTrusted || !(input instanceof HTMLInputElement) || input.type !== 'date' || input.disabled || input.readOnly) return;
    // Chromium's own calendar would open where nobody sees it.
    event.preventDefault();
    close?.();
    open(input);
  }, true);
  addEventListener('mousedown', event => { if (!(event.target instanceof HTMLElement && event.target.popover === 'manual')) close?.(); }, true);
  addEventListener('keydown', event => { if (['Escape', 'Enter', 'Tab'].includes(event.key)) close?.(); }, true);
  addEventListener('scroll', () => close?.(), true);
}
