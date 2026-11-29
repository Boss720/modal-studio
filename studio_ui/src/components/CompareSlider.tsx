import { useState } from "react";
import { MoveHorizontal } from "lucide-react";

/** Drag (or arrow keys) to wipe between the source image and the edited result. */
export function CompareSlider({ before, after }: { before: string; after: string }) {
  const [pos, setPos] = useState(50);
  return (
    <div className="checker relative mx-auto w-fit max-w-full select-none overflow-hidden rounded-xl border border-line has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-cyan-400">
      <img src={after} alt="Edited result" draggable={false} className="block max-h-[70vh] min-h-40 max-w-full" />
      <div className="checker absolute inset-0" style={{ clipPath: `inset(0 ${100 - pos}% 0 0)` }}>
        <img src={before} alt="Original" draggable={false} className="h-full w-full object-contain" />
      </div>
      <div className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-white shadow-[0_0_0_1px_rgba(0,0,0,0.5)]" style={{ left: `${pos}%` }}>
        <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white p-1.5 text-black">
          <MoveHorizontal className="h-4 w-4" aria-hidden />
        </span>
      </div>
      <span className="pointer-events-none absolute left-2 top-2 rounded-md bg-black/70 px-2 py-0.5 text-[11px]">Before</span>
      <span className="pointer-events-none absolute right-2 top-2 rounded-md bg-black/70 px-2 py-0.5 text-[11px]">After</span>
      <input
        type="range" min={0} max={100} step={1} value={pos}
        onChange={(e) => setPos(Number(e.target.value))}
        aria-label="Before and after comparison position"
        className="!absolute !inset-0 !h-full !w-full !cursor-ew-resize opacity-0"
      />
    </div>
  );
}
