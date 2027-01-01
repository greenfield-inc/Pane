/** A leading Q-n, or a range or list of them (Q-1–3, Q-4-6, Q-7, Q-8), then its separator. */
const QN = /^\s*(Q-\d+(?:(?:[–—-]|\s*[,/&]\s*)(?:Q-)?\d+)*)\s*[:·.–—-]?\s*/;

/** The Q-n the asker put at the start of a title, when it did. */
export function leadingQn(title: string): string | undefined {
  return QN.exec(title)?.[1];
}
