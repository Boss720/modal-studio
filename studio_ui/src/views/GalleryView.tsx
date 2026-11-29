import { useEffect, useRef, useState } from "react";
import { Images, Play, Search, Star } from "lucide-react";
import { api, type GalleryQuery } from "../api";
import { ItemActions } from "../components/ItemActions";
import { PROFILES } from "../components/RoutingSelect";
import { Button, EmptyState, Modal, Notice, Pill, Segmented, ViewHeader } from "../components/ui";
import { cx, duration, isVideo, usd } from "../lib/format";
import { errorText, useStudio } from "../state/store";
import type { GalleryItem, GalleryKind } from "../types";

type KindFilter = "" | GalleryKind;

function matches(item: GalleryItem, q: GalleryQuery) {
  if (q.kind && item.kind !== q.kind) return false;
  if (q.engine && item.engine !== q.engine) return false;
  if (q.account && item.account !== q.account) return false;
  if (q.starred && !item.starred) return false;
  if (q.q && !`${item.prompt} ${item.negative_prompt}`.toLowerCase().includes(q.q.toLowerCase())) return false;
  return true;
}

const seedOf = (item: GalleryItem) => (typeof item.params.seed === "number" ? String(item.params.seed) : "Not recorded");

function Card({ item, onOpen }: { item: GalleryItem; onOpen: () => void }) {
  return (
    <li>
      <button type="button" onClick={onOpen} className="panel block w-full overflow-hidden text-left transition-colors hover:border-cyan-400/60">
        <span className="checker relative block aspect-[4/3]">
          {isVideo(item) ? (
            <>
              <video src={item.url} preload="metadata" muted className="h-full w-full object-cover" />
              <span className="absolute inset-0 flex items-center justify-center"><span className="rounded-full bg-black/60 p-2.5"><Play className="h-5 w-5 fill-white" aria-hidden /></span></span>
            </>
          ) : (
            <img src={item.url} alt="" loading="lazy" className="h-full w-full object-cover" />
          )}
          {item.starred && <Star className="absolute right-2 top-2 h-4 w-4 fill-amber-300 text-amber-300 drop-shadow" aria-label="Starred" />}
        </span>
        <span className="block space-y-1.5 p-2.5">
          <span className="line-clamp-2 min-h-8 text-xs">{item.prompt || "No prompt"}</span>
          <span className="flex flex-wrap gap-1">
            <Pill tone="cyan">{item.engine}</Pill>
            <Pill>{item.account}</Pill>
            {item.gpu && <Pill>{item.gpu}</Pill>}
          </span>
          <span className="block text-[11px] text-faint">
            Seed {seedOf(item).toLowerCase()}, took {duration(item.duration_sec)}, est. {usd(item.est_cost_usd, 3)}
          </span>
        </span>
      </button>
    </li>
  );
}

function Inspector({ item, onClose }: { item: GalleryItem; onClose: () => void }) {
  const rows: [string, string][] = [
    ["Type", item.kind],
    ["Engine", item.engine],
    ["Account", item.account],
    ["GPU", item.gpu || "Not recorded"],
    ["Seed", seedOf(item)],
    ["Size", item.width && item.height ? `${item.width} × ${item.height}` : "Not recorded"],
    ["Duration", duration(item.duration_sec)],
    ["Estimated cost", usd(item.est_cost_usd, 4)],
    ["Created", new Date(item.created_at * 1000).toLocaleString()],
    ...Object.entries(item.params)
      .filter(([k, v]) => !["seed", "width", "height", "prompt", "negative_prompt"].includes(k) && v !== null && v !== "" && !k.endsWith("b64") && !k.endsWith("b64s"))
      .map(([k, v]): [string, string] => [k.replace(/_/g, " "), typeof v === "object" ? JSON.stringify(v) : String(v)]),
  ];
  return (
    <Modal open onClose={onClose} title="Result details" wide>
      <div className="grid gap-5 md:grid-cols-[1fr_18rem]">
        <div className="checker flex items-center justify-center overflow-hidden rounded-xl">
          {isVideo(item)
            ? <video src={item.url} controls autoPlay loop playsInline className="max-h-[62vh] w-full bg-black" />
            : <img src={item.url} alt={item.prompt} className="max-h-[62vh] max-w-full object-contain" />}
        </div>
        <div className="space-y-3">
          <div>
            <p className="label">Prompt</p>
            <p className="hint mt-1 whitespace-pre-wrap text-ink">{item.prompt || "None"}</p>
          </div>
          {item.negative_prompt && (
            <div>
              <p className="label">Negative prompt</p>
              <p className="hint mt-1 whitespace-pre-wrap">{item.negative_prompt}</p>
            </div>
          )}
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
            {rows.map(([k, v]) => (
              <div key={k} className="contents"><dt className="text-mute first-letter:uppercase">{k}</dt><dd className="break-all">{v}</dd></div>
            ))}
          </dl>
        </div>
      </div>
      <div className="mt-4 border-t border-line pt-4">
        <ItemActions item={item} withDelete onDone={onClose} />
      </div>
    </Modal>
  );
}

export function GalleryView() {
  const { tab, gallery, galleryLoaded, galleryError, galleryVersion, reloadGallery, setTab, catalog } = useStudio();
  const [kind, setKind] = useState<KindFilter>("");
  const [engine, setEngine] = useState("");
  const [account, setAccount] = useState("");
  const [starred, setStarred] = useState(false);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [fetched, setFetched] = useState<{ key: string; items: GalleryItem[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const request = useRef(0);

  useEffect(() => {
    const t = window.setTimeout(() => setQuery(search.trim()), 300);
    return () => window.clearTimeout(t);
  }, [search]);

  const filters: GalleryQuery = { kind, engine, account, starred, q: query };
  const key = JSON.stringify(filters);
  const filtered = Boolean(kind || engine || account || starred || query);

  // The server filters across all history; the same filter runs locally so results are right either way.
  useEffect(() => {
    if (tab !== "gallery" || !filtered) return;
    const id = ++request.current;
    api.gallery(JSON.parse(key) as GalleryQuery)
      .then(({ items }) => { if (id === request.current) { setFetched({ key, items }); setError(null); } })
      .catch((e) => { if (id === request.current) setError(errorText(e)); });
  }, [tab, key, filtered, galleryVersion]);

  const base = filtered && fetched?.key === key ? fetched.items : gallery;
  const items = base.filter((i) => matches(i, filters)).sort((a, b) => b.created_at - a.created_at);
  const open = items.find((i) => i.id === openId) ?? gallery.find((i) => i.id === openId) ?? null;

  const engines = [...new Set([
    ...catalog.imageEngines.map((e) => e.id as string),
    ...catalog.editEngines.map((e) => e.id as string),
    ...catalog.videoEngines.map((e) => e.id as string),
    ...gallery.map((g) => g.engine),
  ])];
  const accounts = [...new Set([...PROFILES, ...gallery.map((g) => g.account)])].filter(Boolean);
  const clear = () => { setKind(""); setEngine(""); setAccount(""); setStarred(false); setSearch(""); setQuery(""); };

  return (
    <div>
      <ViewHeader
        title="Gallery & History"
        description="Every image, edit and video, with the recipe that made it."
        actions={<Button size="sm" onClick={() => void reloadGallery()}>Reload</Button>}
      />
      <div className="panel mb-4 flex flex-wrap items-center gap-2 p-2.5">
        <Segmented<KindFilter> label="Type" value={kind} onChange={setKind} options={[{ id: "", label: "All" }, { id: "image", label: "Images" }, { id: "edit", label: "Edits" }, { id: "video", label: "Videos" }]} />
        <select aria-label="Engine" className="field !w-auto" value={engine} onChange={(e) => setEngine(e.target.value)}>
          <option value="">All engines</option>
          {engines.map((e) => <option key={e}>{e}</option>)}
        </select>
        <select aria-label="Account" className="field !w-auto" value={account} onChange={(e) => setAccount(e.target.value)}>
          <option value="">All accounts</option>
          {accounts.map((a) => <option key={a}>{a}</option>)}
        </select>
        <Button aria-pressed={starred} className={cx(starred && "!border-amber-300/60")} icon={<Star className={cx("h-4 w-4", starred && "fill-amber-300 text-amber-300")} />} onClick={() => setStarred(!starred)}>Starred</Button>
        <div className="relative min-w-48 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-faint" aria-hidden />
          <input type="search" aria-label="Search prompts" className="field !pl-8" placeholder="Search prompts" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
      </div>

      {(error || galleryError) && <Notice tone="rose" className="mb-4">The gallery can't load. {error ?? galleryError}</Notice>}

      {items.length ? (
        <>
          <p className="hint mb-2" aria-live="polite">{items.length} {items.length === 1 ? "result" : "results"}</p>
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-5">
            {items.map((i) => <Card key={i.id} item={i} onOpen={() => setOpenId(i.id)} />)}
          </ul>
        </>
      ) : filtered ? (
        <EmptyState icon={<Search className="h-7 w-7" />} title="Nothing matches these filters" body="Widen the type, engine or account, or try other words." action={<Button onClick={clear}>Clear filters</Button>} />
      ) : (
        <EmptyState icon={<Images className="h-7 w-7" />} title={galleryLoaded ? "No results yet" : "Loading your gallery"} body="Anything you generate is saved here." action={<Button variant="primary" onClick={() => setTab("image")}>Make your first image</Button>} />
      )}

      {open && tab === "gallery" && <Inspector item={open} onClose={() => setOpenId(null)} />}
    </div>
  );
}
