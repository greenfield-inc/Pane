// Draws the test's page many times and counts pictures that still show some of the magenta cover.
const { app, nativeImage } = require('electron');
const path = require('node:path');
const { drawPage } = require(path.resolve('main/dist/main/src/services/filePreviews/drawPage.js'));
const levels = Array.from({ length: 40 }, (_, level) => `<g id="g${level + 1}"><use href="#g${level}"/><use href="#g${level}"/></g>`).join('');
const endless = `<!doctype html><svg width="300" height="300"><g id="g0"><rect width="9" height="9"/></g>${levels}</svg>`;
const page = color => `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>html{background:${color}}</style><h1>The plan</h1><div style="width:1400px">Wide</div>`;
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  const count = { right: 0, magentaCorner: 0, someMagenta: 0, none: 0, other: 0 }; const times = [];
  const rounds = Number(process.argv.at(-1));
  for (let i = 0; i < rounds; i++) {
    await drawPage(endless, false);
    const red = i % 2 === 0; const start = Date.now();
    const jpeg = await drawPage(page(red ? 'red' : 'green'), false);
    times.push(Date.now() - start);
    if (!jpeg) { count.none++; continue; }
    const image = nativeImage.createFromBuffer(jpeg); const { width, height } = image.getSize(); const p = image.toBitmap();
    const at = (x, y) => { const o = (y * width + x) * 4; return [p[o + 2], p[o + 1], p[o]]; };
    const magenta = ([r, g, b]) => r > 200 && g < 60 && b > 200;
    const [r, g, b] = at(width - 1, height - 1);
    let some = false; for (let y = 0; y < height; y += 8) for (let x = 0; x < width; x += 8) some ||= magenta(at(x, y));
    if (magenta([r, g, b])) count.magentaCorner++; else if (some) count.someMagenta++;
    else if (red ? r > 240 && g < 15 && b < 15 : r < 15 && Math.abs(g - 128) < 15 && b < 15) count.right++; else count.other++;
  }
  times.sort((a, b) => a - b);
  console.log('PROBE previews', JSON.stringify({ rounds, ...count, p50: times[times.length >> 1], p90: times[Math.floor(times.length * 0.9)], max: times.at(-1) }));
  app.exit(0);
}).catch(error => { console.error('PROBE error', error); app.exit(1); });
