import React, { useEffect, useId, useRef, useState } from "react";
import type { Language } from "../server/model";
import type { Translation } from "../server/translation";

export function SourceMessage({ id, text, language, summary }: { id: string; text: string; language: Language; summary: string }) {
  const panel = useId();
  const controller = useRef<AbortController | null>(null);
  const [open, setOpen] = useState(false);
  const [translation, setTranslation] = useState<Translation>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => () => controller.current?.abort(), []);
  async function toggle() {
    if (open) { controller.current?.abort(); setOpen(false); setLoading(false); return; }
    setOpen(true);
    if (translation) return;
    const pending = new AbortController();
    controller.current = pending;
    setLoading(true); setError("");
    try {
      const response = await fetch(`/api/records/${encodeURIComponent(id)}/translation`, { signal: pending.signal });
      if (!response.ok) throw new Error("An English translation is unavailable right now. Try again later or ask for language support. The original message is unchanged.");
      const result = await response.json() as Translation;
      if (!pending.signal.aborted) setTranslation(result);
    } catch (e) {
      if (!pending.signal.aborted) setError(e instanceof Error ? e.message : "The translation could not load. Try again later.");
    } finally {
      if (!pending.signal.aborted) setLoading(false);
    }
  }
  return <div className="source-message">
    <p lang={language} dir="auto">{language === "en" ? summary : text}</p>
    {language !== "en" && <>
      <button type="button" className="text-button" aria-expanded={open} aria-controls={panel} onClick={toggle}>{open ? "Hide translation" : "See translation"}</button>
      <div id={panel} className="message-translation" hidden={!open} role="region" aria-label="English translation" lang="en" dir="ltr" aria-busy={loading} aria-live="polite">
        <p><strong>English translation</strong></p>
        {loading ? <p role="status">Translating this message...</p>
          : error ? <p role="status">{error}</p>
          : translation?.status === "available" ? <>
            <p>{translation.text}</p>
            <p className="muted">{translation.source === "demo" ? "Demo translation" : "Automatic translation"} — not verified. Check the meaning with the requester. Viewing this does not record a human check or consent.</p>
          </>
          : translation?.status === "not_needed" ? <p>This message is already in English.</p>
          : translation?.status === "unavailable" ? <p role="status">{translation.error}</p> : null}
      </div>
    </>}
  </div>;
}
