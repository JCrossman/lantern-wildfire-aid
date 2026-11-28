import { useEffect } from "react";

/** Large on-screen keypad (64px keys). Also accepts a physical keyboard. */
export function Keypad({ onDigit, onBack, label }: { onDigit: (d: string) => void; onBack: () => void; label: string }) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.("input,textarea,goa-input")) return;
      if (/^\d$/.test(e.key)) onDigit(e.key);
      else if (e.key === "Backspace") onBack();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onDigit, onBack]);
  const keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "⌫"];
  return (
    <div className="lp-keypad" role="group" aria-label={label}>
      {keys.map((k, i) =>
        k === "" ? (
          <span key={i} />
        ) : (
          <button
            key={i}
            type="button"
            className="lp-key"
            aria-label={k === "⌫" ? "Delete last digit" : k}
            onClick={() => (k === "⌫" ? onBack() : onDigit(k))}
          >
            {k}
          </button>
        ),
      )}
    </div>
  );
}
