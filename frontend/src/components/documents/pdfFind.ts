import { useLayoutEffect, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { reportFindResult, type FindAdapter } from '../find/findController';
import { findInPrepared, prepareSegments, stepMatchIndex, type PreparedText, type TextMatch } from '../find/findText';

export interface PageMatches {
  hits: TextMatch[];
  current?: TextMatch;
  /** Consume once, so scrolling back by hand never jumps to the match again. */
  reveal?: () => boolean;
}

export interface PdfFinder extends Omit<FindAdapter, 'search'> {
  search(query: string, findId: string): void;
}

// The surrounding surface owns the bar. A PDF can replace another PDF while it stays open.
export const pdfFinders = new WeakMap<HTMLElement, PdfFinder>();

/** Search pages in order on demand, including those too far away to have a canvas. */
export function usePdfFind(pdf: PDFDocumentProxy | null, scroller: HTMLElement | null) {
  const [matches, setMatches] = useState(new Map<number, PageMatches>());
  useLayoutEffect(() => {
    if (!pdf || !scroller) return;
    const pages: PreparedText[] = [];
    let query = '';
    let findId = '';
    let reading = false;
    let current = 0;
    let total = 0;
    let pendingSteps = 0;
    const results = new Map<number, PageMatches>();

    const add = (page: number, text: PreparedText) => {
      const hits = findInPrepared(text, query);
      if (!hits.length) return;
      total += hits.length;
      results.set(page, { hits });
    };
    const show = (ordinal: number) => {
      current = ordinal;
      let pending = true;
      const reveal = () => {
        const requested = pending;
        pending = false;
        return requested;
      };
      for (const [page, match] of results) {
        const { hits } = match;
        const hit = hits[ordinal - 1];
        if (hit || match.current) results.set(page, hit ? { hits, current: hit, reveal } : { hits });
        if (hit) scroller.querySelector(`[data-pdf-page="${page}"]`)?.scrollIntoView({ block: 'nearest' });
        ordinal -= hits.length;
      }
      setMatches(new Map(results));
    };
    // Cmd+G can reopen Find and step before even the first page has arrived.
    // Wait to wrap until the last page tells us where the results end.
    const navigate = () => {
      if (!total) return;
      const start = current || 1;
      const wanted = start + pendingSteps;
      if (pages.length < pdf.numPages && (wanted < 1 || wanted > total)) return;
      let next = start;
      while (pendingSteps) {
        next = stepMatchIndex(next, total, pendingSteps > 0 ? 'next' : 'prev');
        pendingSteps -= Math.sign(pendingSteps);
      }
      show(next);
    };
    const read = async () => {
      if (reading) return;
      reading = true;
      while (query && pages.length < pdf.numPages) {
        const number = pages.length + 1;
        const content = await pdf.getPage(number).then(page => page.getTextContent()).catch(() => null);
        if (!query) break;
        if (number !== pages.length + 1) continue;
        let breakBefore = false;
        const text = prepareSegments((content?.items ?? []).flatMap(item => {
          if (!('str' in item)) return [];
          const segment = { text: item.str, breakBefore };
          breakBefore = item.hasEOL;
          return [segment];
        }));
        pages.push(text);
        const before = total;
        add(number, text);
        if (before === total && !(pendingSteps && number === pdf.numPages)) continue;
        if (!before || pendingSteps) navigate();
        else setMatches(new Map(results));
        reportFindResult(findId, { current, total });
      }
      reading = false;
    };
    const clear = () => {
      query = '';
      pages.length = 0;
      results.clear();
      setMatches(new Map());
    };
    pdfFinders.set(scroller, {
      mode: () => 'text',
      search(value, id) {
        query = value;
        findId = id;
        pendingSteps = 0;
        total = 0;
        results.clear();
        pages.forEach((text, index) => add(index + 1, text));
        show(total ? 1 : 0);
        reportFindResult(id, { current, total });
        void read();
      },
      step(direction) {
        pendingSteps += direction === 'next' ? 1 : -1;
        navigate();
        return { current, total };
      },
      clear,
    });
    return () => {
      query = '';
      pdfFinders.delete(scroller);
    };
  }, [pdf, scroller]);
  return matches;
}
