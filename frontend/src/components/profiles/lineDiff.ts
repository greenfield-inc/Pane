export interface DiffLine { kind: 'same' | 'added' | 'removed' | 'gap'; text: string }

/** Unchanged lines kept around each change. */
const AROUND = 2;
/** Above this many line pairs the changed middle shows as removed, then added. */
const MOST_PAIRS = 4_000_000;

/** The lines that differ between two texts, with a little around each change. */
export function lineDiff(before: string, after: string): DiffLine[] {
  const split = (text: string) => (text ? text.replace(/\n$/, '').split('\n') : []);
  const a = split(before);
  const b = split(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const x = a.slice(start, a.length - end);
  const y = b.slice(start, b.length - end);
  const line = (kind: DiffLine['kind']) => (text: string): DiffLine => ({ kind, text });
  const lines = a.slice(0, start).map(line('same'));
  if (x.length * y.length > MOST_PAIRS) lines.push(...x.map(line('removed')), ...y.map(line('added')));
  else {
    // The longest common subsequence, from the end.
    const width = y.length + 1;
    const common = new Uint32Array((x.length + 1) * width);
    for (let i = x.length - 1; i >= 0; i--) {
      for (let j = y.length - 1; j >= 0; j--) common[i * width + j] = x[i] === y[j] ? common[(i + 1) * width + j + 1] + 1 : Math.max(common[(i + 1) * width + j], common[i * width + j + 1]);
    }
    let i = 0;
    let j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) { lines.push({ kind: 'same', text: x[i] }); i++; j++; }
      else if (i < x.length && (j === y.length || common[(i + 1) * width + j] >= common[i * width + j + 1])) lines.push({ kind: 'removed', text: x[i++] });
      else lines.push({ kind: 'added', text: y[j++] });
    }
  }
  lines.push(...a.slice(a.length - end).map(line('same')));
  const near = (index: number) => lines.slice(Math.max(0, index - AROUND), index + AROUND + 1).some(item => item.kind !== 'same');
  return lines.flatMap((item, index) => (near(index) ? [item] : index > 0 && !near(index - 1) ? [] : [{ kind: 'gap' as const, text: '' }]));
}
