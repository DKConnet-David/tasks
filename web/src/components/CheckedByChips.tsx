// Closed list for the "Who checked?" picker. Mirrors CHECKERS in
// server/src/types.ts — keep both in sync.
export const CHECKERS = ["Thinus", "Lorenzo", "Kallie", "CP", "David"] as const;

/** Single-select chip row: tapping the lit chip clears the selection. */
export function CheckedByChips({
  selected,
  onChange,
  disabled,
}: {
  selected: string | null;
  onChange: (next: string | null) => void;
  disabled: boolean;
}) {
  return (
    <div className="stack" style={{ gap: 6 }}>
      <span style={{ color: "var(--c-accent)", fontWeight: 500, fontSize: "0.9em" }}>
        Who checked? Tap to tag.
      </span>
      <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
        {CHECKERS.map((name) => {
          const on = selected === name;
          return (
            <button
              key={name}
              type="button"
              disabled={disabled}
              onClick={() => onChange(on ? null : name)}
              className={on ? "" : "secondary"}
              style={{ padding: "6px 12px", fontSize: "0.9em", borderRadius: 999 }}
            >
              {on ? "✓ " : ""}{name}
            </button>
          );
        })}
      </div>
    </div>
  );
}
