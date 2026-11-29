import { useEffect, useRef, useState, type DragEvent, type ReactNode } from "react";
import { ImagePlus, Images, Upload, X } from "lucide-react";
import { cx, fileToDataUrl, stripDataUrl } from "../lib/format";
import { useStudio } from "../state/store";
import type { GalleryItem } from "../types";
import { Button, EmptyState, Modal } from "./ui";

export type SourceImage =
  | { kind: "gallery"; id: string; url: string; name: string }
  | { kind: "upload"; url: string; name: string };

export const fromGallery = (item: GalleryItem): SourceImage => ({
  kind: "gallery",
  id: item.id,
  url: item.url,
  name: item.prompt || item.id,
});

/** Request fields for a source image: gallery id when we have one, otherwise base64. */
export const sourceFields = (s: SourceImage | null) => ({
  gallery_item_id: s?.kind === "gallery" ? s.id : null,
  init_image_b64: s?.kind === "upload" ? stripDataUrl(s.url) : null,
});

const MAX_BYTES = 20 * 1024 * 1024;

export async function readImages(files: Iterable<File>, onProblem: (msg: string) => void): Promise<SourceImage[]> {
  const out: SourceImage[] = [];
  for (const file of files) {
    if (!/^image\/(png|jpe?g|webp)$/.test(file.type)) onProblem(`${file.name}: use a PNG, JPEG or WebP image.`);
    else if (file.size > MAX_BYTES) onProblem(`${file.name} is larger than 20 MB.`);
    else {
      try {
        out.push({ kind: "upload", url: await fileToDataUrl(file), name: file.name });
      } catch {
        onProblem(`Could not read ${file.name}.`);
      }
    }
  }
  return out;
}

function GalleryPicker({ open, onClose, onPick }: { open: boolean; onClose: () => void; onPick: (item: GalleryItem) => void }) {
  const { gallery } = useStudio();
  const images = gallery.filter((x) => x.kind !== "video");
  return (
    <Modal open={open} onClose={onClose} title="Pick from your gallery" wide>
      {images.length === 0 ? (
        <EmptyState icon={<Images className="h-6 w-6" />} title="No images yet" body="Generate one in Image Studio, or upload a file instead." />
      ) : (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-5">
          {images.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                onClick={() => { onPick(item); onClose(); }}
                className="checker block aspect-square w-full overflow-hidden rounded-lg border border-line hover:border-cyan-400"
              >
                <img src={item.url} alt={item.prompt} loading="lazy" className="h-full w-full object-cover" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

function DropArea({ onFiles, children, className }: { onFiles: (f: File[]) => void; children: ReactNode; className?: string }) {
  const [over, setOver] = useState(false);
  const drop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    onFiles(Array.from(e.dataTransfer.files));
  };
  return (
    <div
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={drop}
      onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); onFiles(Array.from(e.clipboardData.files)); } }}
      className={cx("rounded-xl border border-dashed transition-colors", over ? "border-cyan-400 bg-cyan-400/5" : "border-line-strong", className)}
    >
      {children}
    </div>
  );
}

export function SourcePicker({ value, onChange, label }: { value: SourceImage | null; onChange: (s: SourceImage | null) => void; label: string }) {
  const { toast } = useStudio();
  const input = useRef<HTMLInputElement>(null);
  const [picking, setPicking] = useState(false);
  const take = async (files: File[]) => {
    const [first] = await readImages(files.slice(0, 1), (m) => toast("error", "Image not added", m));
    if (first) onChange(first);
  };
  return (
    <div>
      <p className="label mb-1.5">{label}</p>
      <DropArea onFiles={take} className="p-3">
        {value ? (
          <div className="flex items-center gap-3">
            <img src={value.url} alt="" className="checker h-20 w-20 rounded-lg object-cover" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs">{value.name}</p>
              <p className="hint">{value.kind === "gallery" ? "From gallery" : "Uploaded from this computer"}</p>
              <div className="mt-1.5 flex flex-wrap gap-1">
                <Button size="sm" onClick={() => input.current?.click()}>Replace</Button>
                <Button size="sm" variant="ghost" onClick={() => setPicking(true)}>Gallery</Button>
                <Button size="sm" variant="ghost" onClick={() => onChange(null)}>Remove</Button>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2 py-4 text-center">
            <ImagePlus className="h-6 w-6 text-faint" aria-hidden />
            <p className="hint">Drop or paste an image here</p>
            <div className="flex flex-wrap justify-center gap-2">
              <Button size="sm" icon={<Upload className="h-3.5 w-3.5" />} onClick={() => input.current?.click()}>Upload</Button>
              <Button size="sm" icon={<Images className="h-3.5 w-3.5" />} onClick={() => setPicking(true)}>From gallery</Button>
            </div>
          </div>
        )}
        <input
          ref={input} type="file" accept="image/png,image/jpeg,image/webp" className="hidden"
          onChange={(e) => { void take(Array.from(e.target.files ?? [])); e.target.value = ""; }}
        />
      </DropArea>
      <GalleryPicker open={picking} onClose={() => setPicking(false)} onPick={(i) => onChange(fromGallery(i))} />
    </div>
  );
}

export function MultiRefPicker({
  value, onChange, max, label, hint,
}: { value: SourceImage[]; onChange: (s: SourceImage[]) => void; max: number; label: string; hint: string }) {
  const { toast } = useStudio();
  const input = useRef<HTMLInputElement>(null);
  const [picking, setPicking] = useState(false);
  const current = useRef(value);
  useEffect(() => { current.current = value; }, [value]);

  const add = (more: SourceImage[]) => {
    const merged = [...current.current, ...more];
    if (merged.length > max) toast("warning", `Only ${max} reference images fit`, "Extra images were left out.");
    current.current = merged.slice(0, max);
    onChange(current.current);
  };
  const take = async (files: File[]) => add(await readImages(files, (m) => toast("error", "Image not added", m)));

  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between">
        <p className="label">{label}</p>
        <span className="text-xs text-mute">{value.length} of {max}</span>
      </div>
      <DropArea onFiles={take} className="p-3">
        {value.length > 0 && (
          <ul className="mb-3 grid grid-cols-5 gap-2">
            {value.map((ref, i) => (
              <li key={`${i}-${ref.name}`} className="relative">
                <img src={ref.url} alt={`Reference ${i + 1}: ${ref.name}`} className="checker aspect-square w-full rounded-lg object-cover" />
                <button
                  type="button"
                  aria-label={`Remove reference ${i + 1}`}
                  onClick={() => onChange(value.filter((_, j) => j !== i))}
                  className="absolute -right-1.5 -top-1.5 rounded-full border border-line-strong bg-raised p-0.5 hover:bg-rose-500"
                >
                  <X className="h-3 w-3" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={value.length >= max} icon={<Upload className="h-3.5 w-3.5" />} onClick={() => input.current?.click()}>Upload</Button>
          <Button size="sm" disabled={value.length >= max} icon={<Images className="h-3.5 w-3.5" />} onClick={() => setPicking(true)}>From gallery</Button>
          <span className="hint">{hint}</span>
        </div>
        <input
          ref={input} type="file" multiple accept="image/png,image/jpeg,image/webp" className="hidden"
          onChange={(e) => { void take(Array.from(e.target.files ?? [])); e.target.value = ""; }}
        />
      </DropArea>
      <GalleryPicker open={picking} onClose={() => setPicking(false)} onPick={(i) => add([fromGallery(i)])} />
    </div>
  );
}
