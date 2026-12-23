/**
 * The style sheet of docs/approval-page.html, the example agents copy, which the page Pane writes
 * uses too. summaryPage.test.ts fails when the two differ: change both together.
 */
export const APPROVAL_PAGE_STYLE = `/* Light colors, then dark ones. The page follows the light or dark theme of the Pane it opens in. */
:root{color-scheme:light dark;--bg:#f5f5f7;--box:#fff;--text:#1d1d1f;--soft:#3a3a3c;--muted:#6e6e73;--line:#e5e5ea;--quiet:#f2f2f7;--shot:#fafafa;--green:#2e8b57;--green-text:#1f6b40;--green-bg:#eaf6ee}
@media (prefers-color-scheme:dark){:root{--bg:#000;--box:#1c1c1e;--text:#f5f5f7;--soft:#c7c7cc;--muted:#98989d;--line:#38383a;--quiet:#2c2c2e;--shot:#2c2c2e;--green:#3fb950;--green-text:#56d364;--green-bg:#12261e}}
*{box-sizing:border-box}
body{margin:0;font:17px/1.45 -apple-system,system-ui,sans-serif;color:var(--text);background:var(--bg)}
main{max-width:560px;overflow-wrap:anywhere;margin:0 auto;padding:16px 14px 48px}
h1{font-size:23px;line-height:1.25;margin:4px 0 8px}
.lede{margin:0 0 14px;color:var(--soft)}
.lede b,.how b,.pick b{color:var(--green-text)}
.how{background:var(--box);border-radius:14px;padding:12px 14px;margin-bottom:18px;border:2px solid var(--green)}
.group{font-size:13px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);margin:26px 4px 8px}
.d{background:var(--box);border-radius:16px;padding:14px;margin-bottom:14px;box-shadow:0 1px 2px rgba(0,0,0,.06)}
.q{font-size:19px;font-weight:700;line-height:1.3;margin:0 0 10px;display:flex;align-items:flex-start}
.q>span:last-child{flex:1;min-width:0}
.n{flex:none;background:var(--text);color:var(--box);font-weight:700;border-radius:999px;min-width:30px;height:30px;line-height:30px;text-align:center;margin-right:8px;font-size:16px}
figure{margin:0 0 10px}
figure img,figure svg{width:100%;height:auto;border-radius:10px;border:1px solid var(--line);display:block;background:var(--shot)}
figcaption{font-size:14px;color:var(--muted);margin-top:4px}
.pair{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:8px}
.trio{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}
.pick{background:var(--green-bg);border-left:5px solid var(--green);border-radius:10px;padding:10px 12px;margin-top:4px}
.why{font-size:15px;color:var(--soft);margin-top:4px}
.d>.why{margin:0 0 10px}
.alt{font-size:15px;color:var(--muted);margin:8px 0 0;padding-left:18px}
.alt li{margin:2px 0}
.noshot{font-size:14px;color:var(--muted);background:var(--quiet);border-radius:10px;padding:8px 10px;margin-bottom:10px}
.end{background:var(--box);border-radius:14px;padding:14px;margin-top:22px}
`;
