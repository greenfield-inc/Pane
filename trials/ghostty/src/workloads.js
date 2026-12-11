// Deterministic terminal output. The same seed gives every engine the same bytes.
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const WORDS = 'const await import export return function terminal render buffer worktree session agent patch diff merge branch commit build error warning passed failed running 0x7f3a src/utils/paneTerminal.ts node_modules 1234 56.78ms --filter'.split(' ');
const WIDE = ['안녕하세요', '터미널', '日本語テキスト', 'ターミナル', '中文字符', '终端模拟器', '🚀', '✅', '👩‍💻', '🇰🇷', 'é', 'naïve', 'Ελληνικά', 'русский', '─│┌┐└┘├┤', '█▓▒░', '', '→'];

function words(r, width) {
  let line = '';
  while (line.length < width) line += `${WORDS[Math.floor(r() * WORDS.length)]} `;
  return line.slice(0, width);
}

export const WORKLOADS = {
  /** Uncoloured log lines of mixed length. */
  plain(bytes) {
    const r = random(1);
    const parts = [];
    for (let size = 0; size < bytes;) { const line = `${words(r, 20 + Math.floor(r() * 120))}\r\n`; parts.push(line); size += line.length; }
    return parts.join('');
  },
  /**
   * A 16-colour, 256-colour or 24-bit change every word, with bold, dim and italic. The 256-colour and
   * 24-bit picks come from fixed sets of 24, as a syntax theme's do: a new colour for every word would
   * time glyph drawing, which every engine here shares or is dominated by.
   */
  colour(bytes) {
    const r = random(2);
    const n = k => Math.floor(r() * k);
    const indexed = Array.from({ length: 24 }, () => 16 + n(216));
    const rgb = Array.from({ length: 24 }, () => `${n(256)};${n(256)};${n(256)}`);
    const parts = [];
    let size = 0;
    while (size < bytes) {
      let line = '';
      for (let col = 0; col < 110;) {
        const word = WORDS[n(WORDS.length)];
        const kind = n(4);
        const sgr = kind === 0 ? `${30 + n(8)}` : kind === 1 ? `38;5;${indexed[n(24)]}` : kind === 2 ? `38;2;${rgb[n(24)]}` : `${1 + n(3)};${90 + n(8)}`;
        line += `\x1b[${sgr}m${word}\x1b[0m `;
        col += word.length + 1;
      }
      line += '\r\n';
      parts.push(line);
      size += line.length;
    }
    return parts.join('');
  },
  /** Korean, Japanese, Chinese, emoji sequences, accents, box drawing and Powerline glyphs. */
  unicode(bytes) {
    const r = random(3);
    const parts = [];
    let size = 0;
    while (size < bytes) {
      let line = '';
      for (let i = 0; i < 14; i++) line += `${r() < 0.6 ? WIDE[Math.floor(r() * WIDE.length)] : WORDS[Math.floor(r() * WORDS.length)]} `;
      line += '\r\n';
      parts.push(line);
      size += line.length;
    }
    return parts.join('');
  },
  /** A full-screen program repainting 120x40 with absolute positions, inside synchronized output. */
  redraw(bytes) {
    const r = random(4);
    const parts = ['\x1b[?1049h\x1b[?25l'];
    let size = 0;
    for (let frame = 0; size < bytes; frame++) {
      let screen = '\x1b[?2026h\x1b[H';
      for (let y = 1; y <= 40; y++) {
        screen += `\x1b[${y};1H\x1b[48;5;${(y + frame) % 24 + 232}m\x1b[38;5;${((y * 7 + frame) % 12) * 18 + 16}m${words(r, 60)}\x1b[38;2;${(y % 8) * 32};${(frame % 8) * 32};180m${words(r, 58)}\x1b[0m\x1b[K`;
      }
      screen += '\x1b[?2026l';
      parts.push(screen);
      size += screen.length;
    }
    parts.push('\x1b[?1049l\x1b[?25h');
    return parts.join('');
  },
  /** Long soft-wrapped paragraphs mixed with short coloured lines: what reflow has to move. */
  wrapped(lines) {
    const r = random(5);
    const parts = [];
    for (let i = 0; i < lines; i++) parts.push(i % 3 === 0 ? `\x1b[3${i % 8}m${words(r, 300)}\x1b[0m` : words(r, 30 + Math.floor(r() * 80)));
    return `${parts.join('\r\n')}\r\n`;
  },
};

export function chunks(text, size) {
  const parts = [];
  for (let i = 0; i < text.length;) {
    let end = Math.min(text.length, i + size);
    const code = text.charCodeAt(end - 1);
    if (end < text.length && code >= 0xd800 && code <= 0xdbff) end += 1; // keep surrogate pairs whole
    parts.push(text.slice(i, end));
    i = end;
  }
  return parts;
}
