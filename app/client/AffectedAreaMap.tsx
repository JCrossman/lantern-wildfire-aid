import React, { useRef, useState } from "react";
import { GoabButton, GoabCallout, GoabCheckbox, GoabFormItem } from "@abgov/react-components";
import { allHouseholds, boundaryError, householdsWithin, mapSize, zones, type Household, type MapPoint, type ZoneId } from "../shared/dispatch-model";

const polygon = (points: MapPoint[]) => points.map(p => `${p.x},${p.y}`).join(" ");
const clamp = (point: MapPoint): MapPoint => ({
  x: Math.max(0, Math.min(mapSize.width, Math.round(point.x))),
  y: Math.max(0, Math.min(mapSize.height, Math.round(point.y))),
});

export function AffectedAreaMap({ initialBoundaries, onChange }: { initialBoundaries: MapPoint[][]; onChange: (households: Household[], boundaries: MapPoint[][]) => void }) {
  const [boundaries, setBoundaries] = useState(initialBoundaries);
  const [presets, setPresets] = useState<ZoneId[]>(() => zones.filter(z => initialBoundaries.some(b => polygon(b) === polygon(z.boundary))).map(z => z.id));
  const [drawing, setDrawing] = useState(false);
  const [draft, setDraft] = useState<MapPoint[]>([]);
  const [error, setError] = useState(() => initialBoundaries.map(boundaryError).find(Boolean) ?? "");
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{ ring: number; corner: number; pointer: number } | null>(null);
  const invalid = boundaries.map(boundaryError).find(Boolean) ?? "";
  const selected = invalid ? [] : householdsWithin(boundaries);

  function update(next: MapPoint[][]) {
    const message = next.map(boundaryError).find(Boolean) ?? "";
    setBoundaries(next); setError(message);
    onChange(message ? [] : householdsWithin(next), next);
  }
  function eventPoint(e: React.PointerEvent): MapPoint | null {
    const matrix = svg.current?.getScreenCTM();
    if (!matrix) { setError("The map is not ready. Use the preset checkboxes below instead."); return null; }
    return clamp(new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse()));
  }
  function moveCorner(ring: number, corner: number, point: MapPoint) {
    setPresets([]);
    update(boundaries.map((boundary, i) => i === ring ? boundary.map((p, j) => j === corner ? clamp(point) : p) : boundary));
  }
  function choosePreset(id: ZoneId) {
    const next = presets.includes(id) ? presets.filter(p => p !== id) : [...presets, id];
    setPresets(next); setDrawing(false); setDraft([]);
    update(zones.filter(zone => next.includes(zone.id)).map(zone => zone.boundary));
  }
  function clear() { setPresets([]); setDrawing(false); setDraft([]); update([]); }
  function finish() {
    const message = boundaryError(draft);
    if (message) { setError(message); return; }
    setDrawing(false); update([draft]); setDraft([]);
  }
  return <>
    <p id="map-help">Draw a border around the household markers, then drag its corners to adjust. All places and coordinates are fictional; this is not an evacuation map.</p>
    <div className="map-toolbar" role="group" aria-label="Boundary tools">
      {drawing
        ? <>
          <GoabButton size="compact" leadingIcon="checkmark" onClick={finish}>Finish boundary</GoabButton>
          <GoabButton type="secondary" size="compact" leadingIcon="arrow-undo" disabled={!draft.length} onClick={() => { setDraft(draft.slice(0, -1)); setError(""); }}>Undo corner</GoabButton>
          <GoabButton type="tertiary" size="compact" onClick={clear}>Cancel drawing</GoabButton>
        </>
        : <>
          <GoabButton type="secondary" size="compact" leadingIcon="pencil" onClick={() => { clear(); setDrawing(true); }}>Draw boundary</GoabButton>
          <GoabButton type="tertiary" size="compact" disabled={!boundaries.length} onClick={clear}>Clear boundary</GoabButton>
        </>}
    </div>
    <p className="map-instructions" id="map-edit-help">{drawing ? "Click or tap to place corners, then Finish boundary. A boundary needs at least three corners." : "Drag a corner, or focus it and use arrow keys (Shift for larger steps). Delete removes a corner. Presets below work without drawing."}</p>
    <svg ref={svg} className={`dispatch-map${drawing ? " drawing" : ""}`} viewBox="0 0 620 440" role="group" aria-label="Fictional affected-area map" aria-describedby="map-help map-edit-help"
      onPointerDown={e => {
        if (!drawing || !e.isPrimary || e.button !== 0) return;
        const point = eventPoint(e);
        if (!point) return;
        if (draft.length === 32) { setError("Use at most 32 corners. Undo a corner or finish this boundary."); return; }
        setDraft([...draft, point]); setError("");
      }}
      onPointerMove={e => { if (!drag.current || e.pointerId !== drag.current.pointer) return; const point = eventPoint(e); if (point) moveCorner(drag.current.ring, drag.current.corner, point); }}
      onPointerUp={e => { if (drag.current?.pointer === e.pointerId) drag.current = null; }}
      onPointerCancel={() => { drag.current = null; }}
      onLostPointerCapture={() => { drag.current = null; }}>
      <defs>
        <pattern id="map-forest" width="22" height="24" patternUnits="userSpaceOnUse"><path d="m6 12 4-7 4 7m-4-7v12" fill="none" stroke="#71947d" strokeWidth="1" opacity=".3" /></pattern>
        <pattern id="map-blocks" width="38" height="30" patternUnits="userSpaceOnUse"><rect x="4" y="5" width="12" height="8" rx="1" fill="#c6cec3" /><rect x="23" y="17" width="9" height="8" rx="1" fill="#c6cec3" /></pattern>
      </defs>
      <g aria-hidden="true" className="map-geography">
        <rect width="620" height="440" fill="#edf1e9" />
        <path d="M0 0H620V62Q526 33 481 64T340 71Q270 8 198 47T0 114Z M0 246Q36 267 62 334L91 440H0Z M570 280Q543 352 584 440H620V250Z" fill="#d6e5d2" />
        <path d="M0 0H620V62Q526 33 481 64T340 71Q270 8 198 47T0 114Z M0 246Q36 267 62 334L91 440H0Z M570 280Q543 352 584 440H620V250Z" fill="url(#map-forest)" />
        <g fill="none" stroke="#c4d2be" strokeWidth="1">
          <path d="M0 40Q99 5 163 36T310 20M0 58Q90 26 155 49T302 36M0 81Q90 53 149 67T280 54" />
          <path d="M20 281Q70 340 66 440M7 302Q48 351 47 440M583 279Q562 361 610 420M603 260Q582 351 620 393" />
        </g>
        <path d="M70 62H274V240H70Z M361 73H548V246H361Z M111 302H500V384H111Z" fill="url(#map-blocks)" opacity=".8" />
        <path d="M310 -20C346 67 310 106 329 171S315 265 347 314 328 408 373 460" fill="none" stroke="#9fbfbd" strokeWidth="25" />
        <path d="M310 -20C346 67 310 106 329 171S315 265 347 314 328 408 373 460" fill="none" stroke="#bddce5" strokeWidth="21" />
        <path d="M0 263Q142 244 284 275T620 254 M68 440 81 325 124 250 138 55 M190 0 199 79 213 149 209 254 M482 0 474 149 484 272 465 440" className="map-road-edge" />
        <path d="M0 263Q142 244 284 275T620 254 M68 440 81 325 124 250 138 55 M190 0 199 79 213 149 209 254 M482 0 474 149 484 272 465 440" className="map-road" />
        <g fill="none" stroke="#fff" strokeWidth="4">
          <path d="M76 102 265 94M74 177 280 166M91 223 275 217M366 105 552 132M366 187 551 187M363 230 545 222M118 323 490 334M111 371 493 374M170 300 181 384M260 302 266 389M403 293 405 384" />
        </g>
        <path d="M325 273 350 280" stroke="#6b7b7f" strokeWidth="13" /><path d="M325 273 350 280" stroke="#fff" strokeWidth="7" />
        {zones.map(zone => <text key={zone.id} x={zone.label[0]} y={zone.label[1]} textAnchor="middle" className="map-place">{zone.name}</text>)}
        <text x="378" y="291" className="map-road-label">Valley Road</text>
        <text x="283" y="135" transform="rotate(80 283 135)" className="map-water-label">Pine River</text>
        <path d="M589 48V18m-6 10 6-10 6 10" fill="none" stroke="#405968" strokeWidth="2" /><text x="589" y="65" textAnchor="middle" className="map-north">N</text>
      </g>
      {boundaries.map((boundary, i) => <polygon key={i} points={polygon(boundary)} className={`map-boundary${invalid ? " invalid" : ""}`} />)}
      <g aria-hidden="true">{allHouseholds.map(h => <circle key={h.id} cx={h.location.x} cy={h.location.y} r="5" className={`map-household${selected.some(s => s.id === h.id) ? " included" : ""}`} />)}</g>
      {drawing && <g aria-hidden="true"><polyline points={polygon(draft)} className="map-draft" />{draft.map((p, i) => <g key={i}><circle cx={p.x} cy={p.y} r="5" className="map-corner-dot" /><text x={p.x + 10} y={p.y - 8} className="map-corner-number">{i + 1}</text></g>)}</g>}
      {!drawing && boundaries.flatMap((boundary, ring) => boundary.map((point, corner) =>
        <g key={`${ring}-${corner}`} className="map-corner" role="button" tabIndex={0} aria-label={`Boundary ${ring + 1} corner ${corner + 1}`} aria-describedby="map-edit-help"
          onPointerDown={e => { e.stopPropagation(); if (!e.isPrimary || e.button !== 0) return; drag.current = { ring, corner, pointer: e.pointerId }; svg.current?.setPointerCapture(e.pointerId); }}
          onKeyDown={e => {
            const step = e.shiftKey ? 20 : 5;
            const moves: Record<string, MapPoint> = { ArrowLeft: { x: -step, y: 0 }, ArrowRight: { x: step, y: 0 }, ArrowUp: { x: 0, y: -step }, ArrowDown: { x: 0, y: step } };
            const move = moves[e.key];
            if (move) { e.preventDefault(); moveCorner(ring, corner, { x: point.x + move.x, y: point.y + move.y }); }
            if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); setPresets([]); update(boundaries.map((b, i) => i === ring ? b.filter((_, j) => j !== corner) : b)); }
          }}>
          <circle cx={point.x} cy={point.y} r="5" className="map-corner-hit" />
          <circle cx={point.x} cy={point.y} r="5" className="map-corner-dot" />
        </g>))}
    </svg>
    <div className="map-legend"><span><i className="included" />Inside boundary</span><span><i />Outside boundary</span><span>15 fixed synthetic locations</span></div>
    <div role="alert">{error && <GoabCallout type="emergency" emphasis="medium" heading="Boundary needs attention">{error}{invalid ? " Selection and budget are cleared until the boundary is valid." : ""}</GoabCallout>}</div>
    <div className="dispatch-zone-options">
      <GoabFormItem label="Keyboard-friendly area presets" helpText="Each preset adds a fictional neighbourhood boundary. Choosing a preset replaces a drawn border.">
        <div className="dispatch-checks dispatch-checks-row" role="group" aria-label="Keyboard-friendly area presets">
          {zones.map(zone => <GoabCheckbox key={zone.id} name={`preset-${zone.id}`} text={zone.name} checked={presets.includes(zone.id)} onChange={() => choosePreset(zone.id)} />)}
        </div>
      </GoabFormItem>
    </div>
    <p className="map-selection-status" role="status">{drawing ? `${draft.length} ${draft.length === 1 ? "corner" : "corners"} placed. Finish the border to select households.` : invalid ? "Invalid boundary. No households selected." : !boundaries.length ? "No boundary selected." : `${selected.length} ${selected.length === 1 ? "household" : "households"} inside the boundary${selected.length ? ", including its edges." : ". Try widening it or choose a preset."}`}</p>
  </>;
}
