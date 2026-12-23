import type { BroughtComputer } from './broughtBy';

/** Under an Unlink confirmation: each computer that came in through the one being unlinked, ticked, so the owner can untick one to keep it. */
export function BroughtChoices({ through, brought, kept, onChange }: { through: string; brought: readonly BroughtComputer[]; kept: ReadonlySet<string>; onChange: (kept: Set<string>) => void }) {
  if (!brought.length) return null;
  return (
    <fieldset className="mt-2 space-y-1" data-testid="unlink-brought">
      <legend className="text-xs text-text-secondary">Also linked through {through}. Unlink these too:</legend>
      {brought.map((computer) => (
        <label key={computer.id} className="flex items-center gap-2 text-xs text-text-primary">
          <input
            type="checkbox"
            checked={!kept.has(computer.id)}
            onChange={(event) => {
              const next = new Set(kept);
              if (event.target.checked) next.delete(computer.id);
              else next.add(computer.id);
              onChange(next);
            }}
            className="h-4 w-4 shrink-0 rounded border-border-primary accent-interactive"
          />
          {computer.name}
        </label>
      ))}
    </fieldset>
  );
}
