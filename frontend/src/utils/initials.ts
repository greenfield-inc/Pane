/** "Mara Ruiz" is MR and "mara" is M; '' when there is no letter to show. */
export function initialsOf(name: string | undefined): string {
  const letters = (name ?? '').split(/\s+/u).flatMap(word => word.match(/\p{L}/u) ?? []);
  return [letters[0], letters.length > 1 ? letters.at(-1) : undefined].join('').toUpperCase();
}
