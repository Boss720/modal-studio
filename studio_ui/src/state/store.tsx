import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api } from "../api";
import { buildCatalog, type Catalog } from "../catalog";
import { normalizeFleet, normalizeJob } from "../lib/normalize";
import type { EditEngine, FleetStatus, GalleryItem, JobRecord, TelemetryMessage, VideoEngine } from "../types";

export type Tab = "chat" | "image" | "editor" | "video" | "gallery" | "fleet";
export const TABS: Tab[] = ["chat", "image", "editor", "video", "gallery", "fleet"];

/** One-shot instruction passed from one tab to another. */
export type Handoff = { nonce: number } & (
  | { to: "editor"; engine?: EditEngine; item: GalleryItem }
  | { to: "video"; engine: VideoEngine; item: GalleryItem; remix?: boolean }
  | { to: "image"; item: GalleryItem }
);
export type HandoffInput = Handoff extends infer H ? (H extends Handoff ? Omit<H, "nonce"> : never) : never;

export type ToastTone = "info" | "success" | "warning" | "error";
export interface Toast {
  id: number;
  tone: ToastTone;
  title: string;
  body?: string;
}

interface Studio {
  tab: Tab;
  setTab: (t: Tab) => void;
  handoff: Handoff | null;
  send: (h: HandoffInput) => void;
  catalog: Catalog;
  fleet: FleetStatus | null;
  fleetError: string | null;
  setFleet: (f: FleetStatus) => void;
  reloadFleet: () => Promise<void>;
  live: boolean;
  jobs: JobRecord[];
  trackJob: (j: JobRecord) => void;
  gallery: GalleryItem[];
  galleryLoaded: boolean;
  galleryError: string | null;
  galleryVersion: number;
  reloadGallery: () => Promise<void>;
  toggleStar: (item: GalleryItem) => Promise<void>;
  removeItem: (item: GalleryItem) => Promise<boolean>;
  toasts: Toast[];
  toast: (tone: ToastTone, title: string, body?: string) => void;
  dismissToast: (id: number) => void;
}

const Ctx = createContext<Studio | null>(null);

export const useStudio = () => {
  const value = useContext(Ctx);
  if (!value) throw new Error("useStudio must be used inside StudioProvider");
  return value;
};

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
export const isActive = (j: JobRecord) => j.status === "queued" || j.status === "routing" || j.status === "running";

const tabFromHash = (): Tab => {
  const h = window.location.hash.replace(/^#\/?/, "") as Tab;
  return TABS.includes(h) ? h : "chat";
};

export function StudioProvider({ children }: { children: ReactNode }) {
  const [tab, setTabState] = useState<Tab>(tabFromHash);
  const [handoff, setHandoff] = useState<Handoff | null>(null);
  const [catalog, setCatalog] = useState<Catalog>(() => buildCatalog(null));
  const [fleet, setFleet] = useState<FleetStatus | null>(null);
  const [fleetError, setFleetError] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  const [jobMap, setJobMap] = useState<Record<string, JobRecord>>({});
  const [gallery, setGallery] = useState<GalleryItem[]>([]);
  const [galleryLoaded, setGalleryLoaded] = useState(false);
  const [galleryError, setGalleryError] = useState<string | null>(null);
  const [galleryVersion, setGalleryVersion] = useState(0);
  const [toasts, setToasts] = useState<Toast[]>([]);

  const toastId = useRef(0);
  const catalogLoaded = useRef(false);
  const seenJobs = useRef(new Map<string, JobRecord>());
  const seenFailoverJobIds = useRef<Set<string>>(new Set());
  let handoffSeq = 0;

  const dismissToast = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);

  const toast = useCallback(
    (tone: ToastTone, title: string, body?: string) => {
      const id = ++toastId.current;
      setToasts((list) => {
        if (list.some((x) => x.title === title && x.body === body)) return list;
        return [...list, { id, tone, title, body }].slice(-4);
      });
      window.setTimeout(() => dismissToast(id), tone === "error" || tone === "warning" ? 10000 : 6000);
    },
    [dismissToast],
  );

  const setTab = useCallback((t: Tab) => {
    setTabState(t);
    window.history.replaceState(null, "", `#${t}`);
  }, []);

  useEffect(() => {
    const onHash = () => setTabState(tabFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const send = useCallback(
    (h: HandoffInput) => {
      setHandoff({ ...h, nonce: ++handoffSeq + Date.now() } as Handoff);
      setTab(h.to);
    },
    [setTab],
  );

  const loadCatalog = useCallback(async () => {
    if (catalogLoaded.current) return;
    try {
      setCatalog(buildCatalog(await api.catalog()));
      catalogLoaded.current = true;
    } catch {
      /* built-in guidance stays in place; retried with the next fleet poll */
    }
  }, []);

  const reloadGallery = useCallback(async () => {
    try {
      const { items } = await api.gallery();
      setGallery([...items].sort((a, b) => b.created_at - a.created_at));
      setGalleryLoaded(true);
      setGalleryError(null);
      setGalleryVersion((v) => v + 1);
    } catch (e) {
      setGalleryError(errorText(e));
    }
  }, []);

  const reloadFleet = useCallback(async () => {
    try {
      setFleet(await api.fleetStatus());
      setFleetError(null);
      void loadCatalog();
    } catch (e) {
      setFleetError(errorText(e));
    }
  }, [loadCatalog]);

  /** Single entry point for job state, whether it arrives by response, socket or polling. */
  const trackJob = useCallback(
    (job: JobRecord) => {
      const prev = seenJobs.current.get(job.id);
      if (prev && prev.updated_at > job.updated_at) return;
      seenJobs.current.set(job.id, job);
      setJobMap((m) => ({ ...m, [job.id]: job }));

      // Jobs first seen already finished are history: no toast for them.
      const fresh = prev !== undefined || Date.now() / 1000 - job.created_at < 120;
      if (job.failover_note && !seenFailoverJobIds.current.has(job.id)) {
        seenFailoverJobIds.current.add(job.id);
        if (fresh && prev?.failover_note !== job.failover_note) {
          toast("warning", "Switched accounts", job.failover_note);
        }
      }
      if (prev && prev.status !== job.status) {
        if (job.status === "completed" && job.kind !== "chat") {
          if (job.kind !== "warm") void reloadGallery();
          toast("success", `${job.kind === "warm" ? "GPU warm" : "Finished"} on ${job.account ?? "fleet"}`, job.prompt.slice(0, 90) || job.engine);
          void reloadFleet();
        }
        if (job.status === "failed") toast("error", `${job.engine} job failed`, job.error ?? "No error detail was reported.");
      }
    },
    [reloadGallery, reloadFleet, toast],
  );

  const pollJobs = useCallback(async () => {
    try {
      const { jobs } = await api.jobs();
      jobs.forEach((job) => {
        if (job.failover_note) seenFailoverJobIds.current.add(job.id);
        trackJob(job);
      });
    } catch {
      /* the fleet poll surfaces connectivity problems */
    }
  }, [trackJob]);

  useEffect(() => {
    void loadCatalog();
    void reloadFleet();
    void reloadGallery();
    void pollJobs();
    const timer = window.setInterval(() => void reloadFleet(), 30000);
    return () => window.clearInterval(timer);
  }, [loadCatalog, reloadFleet, reloadGallery, pollJobs]);

  const hasActive = Object.values(jobMap).some(isActive);
  useEffect(() => {
    const timer = window.setInterval(() => void pollJobs(), hasActive ? (live ? 8000 : 2500) : 20000);
    return () => window.clearInterval(timer);
  }, [hasActive, live, pollJobs]);

  useEffect(() => {
    let socket: WebSocket | null = null;
    let retry = 0;
    let timer = 0;
    let closed = false;

    const connect = () => {
      const scheme = window.location.protocol === "https:" ? "wss" : "ws";
      socket = new WebSocket(`${scheme}://${window.location.host}/ws/telemetry`);
      socket.onopen = () => {
        retry = 0;
        setLive(true);
      };
      socket.onmessage = (event) => {
        let msg: TelemetryMessage;
        try {
          msg = JSON.parse(event.data) as TelemetryMessage;
        } catch {
          return;
        }
        if (msg.type === "fleet_update" && msg.data?.accounts) {
          setFleet(normalizeFleet(msg.data));
          setFleetError(null);
        } else if (msg.type === "job_update" && msg.data?.id) {
          trackJob(normalizeJob(msg.data));
        } else if (msg.type === "toast") {
          const d = msg.data as string | Record<string, unknown> | null;
          if (typeof d === "string") toast("info", d);
          else if (d) {
            const level = String(d.level ?? d.type ?? d.severity ?? "info");
            const tone: ToastTone =
              level.startsWith("warn") ? "warning" : level === "error" ? "error" : level === "success" ? "success" : "info";
            const title = String(d.title ?? d.message ?? d.text ?? "Fleet notice");
            const body = d.title ? (d.message ?? d.body ?? d.text) : d.body;
            toast(tone, title, typeof body === "string" ? body : undefined);
          }
        }
      };
      socket.onclose = () => {
        setLive(false);
        if (closed) return;
        timer = window.setTimeout(connect, Math.min(15000, 1000 * 2 ** retry++));
      };
    };

    connect();
    return () => {
      closed = true;
      window.clearTimeout(timer);
      socket?.close();
    };
  }, [toast, trackJob]);

  const toggleStar = useCallback(
    async (item: GalleryItem) => {
      try {
        const updated = await api.star(item.id);
        setGallery((list) => list.map((x) => (x.id === updated.id ? updated : x)));
        setGalleryVersion((v) => v + 1);
      } catch (e) {
        toast("error", "Could not change the star", errorText(e));
      }
    },
    [toast],
  );

  const removeItem = useCallback(
    async (item: GalleryItem) => {
      try {
        await api.deleteItem(item.id);
        setGallery((list) => list.filter((x) => x.id !== item.id));
        setGalleryVersion((v) => v + 1);
        toast("success", "Deleted");
        return true;
      } catch (e) {
        toast("error", "Could not delete", errorText(e));
        return false;
      }
    },
    [toast],
  );

  const jobs = useMemo(() => Object.values(jobMap).sort((a, b) => b.created_at - a.created_at), [jobMap]);

  const value: Studio = {
    tab, setTab, handoff, send, catalog, fleet, fleetError, setFleet, reloadFleet, live, jobs, trackJob,
    gallery, galleryLoaded, galleryError, galleryVersion, reloadGallery, toggleStar, removeItem,
    toasts, toast, dismissToast,
  };

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
