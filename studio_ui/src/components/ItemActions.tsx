import { useState } from "react";
import { Clapperboard, Download, Film, Repeat, Star, Trash2, Wand2 } from "lucide-react";
import { cx } from "../lib/format";
import { useStudio } from "../state/store";
import type { GalleryItem } from "../types";
import { Button } from "./ui";

/** Send a result onward. Used under image results and inside the gallery inspector. */
export function ItemActions({ item, withDelete, onDone }: { item: GalleryItem; withDelete?: boolean; onDone?: () => void }) {
  const { send, toggleStar, removeItem } = useStudio();
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const still = item.kind !== "video";
  const go = (fn: () => void) => () => { fn(); onDone?.(); };
  const icon = "h-3.5 w-3.5";

  return (
    <div className="flex flex-wrap gap-1.5">
      {still && (
        <>
          <Button size="sm" icon={<Wand2 className={icon} />} onClick={go(() => send({ to: "editor", engine: "qwen_2511", item }))}>Edit in Qwen-2511</Button>
          <Button size="sm" icon={<Wand2 className={icon} />} onClick={go(() => send({ to: "editor", engine: "flux3_klein", item }))}>SFW edit in FLUX.3</Button>
          <Button size="sm" icon={<Film className={icon} />} onClick={go(() => send({ to: "video", engine: "wan22_i2v", item }))}>Animate in Wan 2.2</Button>
          <Button size="sm" icon={<Clapperboard className={icon} />} onClick={go(() => send({ to: "video", engine: "ltx23", item }))}>Animate with audio in LTX-2.3</Button>
        </>
      )}
      <Button
        size="sm" aria-pressed={item.starred}
        icon={<Star className={cx(icon, item.starred && "fill-amber-300 text-amber-300")} />}
        onClick={() => void toggleStar(item)}
      >
        {item.starred ? "Starred" : "Star"}
      </Button>
      <Button
        size="sm" icon={<Repeat className={icon} />}
        onClick={go(() => {
          if (item.kind === "image") send({ to: "image", item });
          else if (item.kind === "edit") send({ to: "editor", item });
          else send({ to: "video", engine: item.engine === "ltx23" ? "ltx23" : "wan22_i2v", item, remix: true });
        })}
      >
        {item.kind === "image" ? "Remix seed" : "Remix"}
      </Button>
      <a href={item.url} download className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-raised px-2.5 py-1.5 text-xs hover:border-line-strong">
        <Download className={icon} aria-hidden /> Download
      </a>
      {withDelete && (
        <Button
          size="sm" variant={confirming ? "danger" : "dangerSoft"} busy={deleting} icon={<Trash2 className={icon} />}
          onBlur={() => setConfirming(false)}
          onClick={async () => {
            if (!confirming) return setConfirming(true);
            setDeleting(true);
            const ok = await removeItem(item);
            setDeleting(false);
            if (ok) onDone?.();
          }}
        >
          {confirming ? "Confirm delete" : "Delete"}
        </Button>
      )}
    </div>
  );
}
