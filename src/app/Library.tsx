import { Fragment } from "preact";
import { useMemo, useRef, useState } from "preact/hooks";
import { searchCatalog, type CatalogEntry } from "../firmware/catalog";
import { SORT_LABELS, sortCatalog, sortOptions, statsFor, statsParts, type RepoStats, type SortKey } from "../firmware/stats";
import type { LibraryEntry } from "../storage/db";
import type { Controller, Download } from "./controller";
import { Icon } from "./icons";
import { useStore } from "./store";

const PAGE = 40;

type Tab = "device" | "catalog";
type Filter = "all" | "tested" | "new";

export function formatSize(bytes: number): string {
  return bytes >= 1 << 20 ? `${(bytes / (1 << 20)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function progressText(d: Download): string {
  if (!d.total) return d.received ? formatSize(d.received) : "Starting…";
  return `${Math.round((d.received / d.total) * 100)}%`;
}

export function Library({ app }: { app: Controller }) {
  const library = useStore(app.store, (s) => s.library);
  const [tab, setTab] = useState<Tab>(() => (app.state.library.length ? "device" : "catalog"));
  return (
    <div class="library">
      <OpenBar app={app} />
      <div class="tabs" role="tablist" aria-label="Firmware">
        <button type="button" role="tab" id="tab-device" aria-controls="panel-device" aria-selected={tab === "device"} onClick={() => setTab("device")}>
          On this device <span class="count">{library.length}</span>
        </button>
        <button type="button" role="tab" id="tab-catalog" aria-controls="panel-catalog" aria-selected={tab === "catalog"} onClick={() => setTab("catalog")}>
          Catalog
        </button>
      </div>
      {tab === "device" ? (
        <div role="tabpanel" id="panel-device" aria-labelledby="tab-device">
          <DeviceList app={app} entries={library} onBrowse={() => setTab("catalog")} />
        </div>
      ) : (
        <div role="tabpanel" id="panel-catalog" aria-labelledby="tab-catalog">
          <CatalogList app={app} />
        </div>
      )}
    </div>
  );
}

/** Watching a build needs the File System Access API (Chromium on computers). */
const canWatch = typeof window !== "undefined" && "showOpenFilePicker" in window;

async function pickBuild(app: Controller): Promise<void> {
  try {
    const [handle] = await window.showOpenFilePicker!({
      types: [{ description: "FM-1 firmware", accept: { "application/octet-stream": [".fwsc"] } }],
    });
    if (handle) await app.watchBuild(handle);
  } catch (e) {
    if ((e as DOMException).name !== "AbortError") app.toast(`The build could not be opened: ${(e as Error).message}`, "error");
  }
}

function OpenBar({ app }: { app: Controller }) {
  const file = useRef<HTMLInputElement>(null);
  const watching = useStore(app.store, (s) => s.watching);
  const [showLink, setShowLink] = useState(false);
  const [url, setUrl] = useState("");
  return (
    <div class="open-bar">
      <div class="open-actions">
        <button type="button" class="button" onClick={() => file.current?.click()}>
          <Icon name="upload" /> Open a .fwsc file
        </button>
        <button type="button" class="button ghost" aria-expanded={showLink} onClick={() => setShowLink(!showLink)}>
          <Icon name="link" /> From a link
        </button>
        {canWatch && !watching && (
          <button type="button" class="button ghost" onClick={() => void pickBuild(app)}>
            <Icon name="refresh" /> Watch a build
          </button>
        )}
        {/* No accept filter: iOS greys out file types it does not know. */}
        <input
          ref={file}
          type="file"
          class="visually-hidden"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => {
            const f = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (f) void app.openFile(f);
          }}
        />
      </div>
      {watching && (
        <p class="watching" role="status">
          <Icon name="refresh" /> Playing <strong>{watching}</strong> again whenever it changes.
          <button type="button" class="button ghost" onClick={() => app.stopWatching()}>
            Stop watching
          </button>
        </p>
      )}
      {showLink && (
        <form
          class="link-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (url.trim()) void app.openUrl(url.trim());
          }}
        >
          <label class="visually-hidden" for="package-url">Package link</label>
          <input
            id="package-url"
            type="url"
            inputMode="url"
            placeholder="https://…/firmware.fwsc"
            value={url}
            onInput={(e) => setUrl(e.currentTarget.value)}
            required
          />
          <button type="submit" class="button">Open</button>
        </form>
      )}
      <p class="hint">Files you open stay on this device and play offline. Drop a file anywhere to open it.</p>
    </div>
  );
}

function DeviceList({ app, entries, onBrowse }: { app: Controller; entries: LibraryEntry[]; onBrowse: () => void }) {
  const currentId = useStore(app.store, (s) => s.current?.id ?? null);
  const [confirm, setConfirm] = useState<string | null>(null);
  if (!entries.length) {
    return (
      <div class="empty">
        <p>No firmware on this device yet.</p>
        <button type="button" class="button" onClick={onBrowse}>Browse the catalog</button>
      </div>
    );
  }
  return (
    <ul class="fw-list">
      {entries.map((e) => (
        <li key={e.id} class={`fw${e.id === currentId ? " current" : ""}`}>
          <div class="fw-main">
            <div class="fw-title">
              <strong>{e.name}</strong> {e.version && <span class="fw-version">{e.version}</span>}
            </div>
            <div class="fw-meta">
              {[e.author, e.source === "catalog" ? "Catalog" : e.source === "file" ? "Your file" : e.source === "dev" ? "Your build" : "Link", formatSize(e.size)]
                .filter(Boolean)
                .join(" · ")}
            </div>
          </div>
          <div class="fw-actions">
            {confirm === e.id ? (
              <>
                <button type="button" class="button danger small" onClick={() => { setConfirm(null); void app.remove(e); }}>
                  Remove
                </button>
                <button type="button" class="button ghost small" onClick={() => setConfirm(null)}>Keep</button>
              </>
            ) : (
              <>
                <button type="button" class="icon-button" aria-label={`Remove ${e.name}`} onClick={() => setConfirm(e.id)}>
                  <Icon name="trash" />
                </button>
                <button type="button" class="button play" onClick={() => void app.play(e)}>
                  <Icon name="play" size={18} /> {e.id === currentId ? "Restart" : "Play"}
                </button>
              </>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

function CatalogList({ app }: { app: Controller }) {
  const catalog = useStore(app.store, (s) => s.catalog);
  const catalogFailed = useStore(app.store, (s) => s.catalogFailed);
  const hub = useStore(app.store, (s) => s.hub);
  const library = useStore(app.store, (s) => s.library);
  const downloads = useStore(app.store, (s) => s.downloads);
  const online = useStore(app.store, (s) => s.online);
  const repoStats = useStore(app.store, (s) => s.repoStats);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  // null: the default for the moment (Best match while searching, else Popular or Suggested).
  const [picked, setPicked] = useState<SortKey | null>(null);
  const [shown, setShown] = useState(PAGE);

  const hasStats = !!repoStats && Object.keys(repoStats).length > 0;
  const options = sortOptions(hasStats, query.trim() !== "");
  const sort = picked && options.includes(picked) ? picked : options[0]!;
  const results = useMemo(() => {
    const all = catalog?.firmwares ?? [];
    const filtered = all.filter((f) => (filter === "all" ? true : filter === "new" ? f.untested : !f.untested));
    return sortCatalog(searchCatalog(filtered, query), sort, repoStats);
  }, [catalog, query, filter, sort, repoStats]);
  const newCount = useMemo(() => catalog?.firmwares.filter((f) => f.untested).length ?? 0, [catalog]);
  const owned = useMemo(() => new Map(library.filter((e) => e.catalogId).map((e) => [e.catalogId!, e])), [library]);

  if (!catalog && catalogFailed) {
    return (
      <div class="empty">
        <p>The firmware list did not load.</p>
        <button type="button" class="button" onClick={() => void app.loadCatalog()}>Try again</button>
      </div>
    );
  }
  if (!catalog) return <p class="empty">Loading the firmware list…</p>;
  return (
    <div class="catalog">
      <div class="catalog-tools">
        <div class="search">
          <Icon name="search" size={18} />
          <label class="visually-hidden" for="catalog-search">Search firmware</label>
          <input
            id="catalog-search"
            type="search"
            placeholder={`Search ${catalog.firmwares.length} firmwares`}
            value={query}
            onInput={(e) => { setQuery(e.currentTarget.value); setShown(PAGE); }}
          />
          <label class="visually-hidden" for="catalog-sort">Sort by</label>
          <select
            id="catalog-sort"
            class="sort"
            value={sort}
            onChange={(e) => { setPicked(e.currentTarget.value as SortKey); setShown(PAGE); }}
          >
            {options.map((k) => <option key={k} value={k}>{SORT_LABELS[k]}</option>)}
          </select>
        </div>
        <div class="chips" role="group" aria-label="Show">
          {(["all", "tested", "new"] as const).map((f) => (
            <button key={f} type="button" class={`chip${filter === f ? " on" : ""}`} aria-pressed={filter === f} onClick={() => { setFilter(f); setShown(PAGE); }}>
              {f === "all" ? "All" : f === "tested" ? "Tested here" : `New on the Hub${newCount ? ` (${newCount})` : ""}`}
            </button>
          ))}
        </div>
        <p class="hint hub-status">
          {hub === "live" && "Up to date with the FM-1 Firmware Hub."}
          {hub === "loading" && "Checking the FM-1 Firmware Hub for updates…"}
          {hub === "offline" && (online ? "The Hub could not be reached; showing the saved list." : "Offline: showing the saved list. Firmware on this device still plays.")}
          {hub !== "loading" && online && (
            <button type="button" class="link-button" onClick={() => void app.refreshHub()}>Refresh</button>
          )}
        </p>
      </div>
      {results.length === 0 ? (
        <p class="empty">{query.trim() ? <>Nothing matches “{query}”.</> : "Nothing to show here."}</p>
      ) : (
        <ul class="fw-list">
          {results.slice(0, shown).map((f) => (
            <CatalogRow key={f.id} app={app} entry={f} have={owned.get(f.id)} download={downloads[f.id]} online={online} stats={statsFor(f, repoStats)} />
          ))}
        </ul>
      )}
      {results.length > shown && (
        <button type="button" class="button ghost more" onClick={() => setShown(shown + PAGE)}>
          Show more ({results.length - shown} left)
        </button>
      )}
      <p class="hint credit">
        The catalog follows the <a href="https://thefirmwarehub.com/" target="_blank" rel="noopener">FM-1 Firmware Hub</a> and{" "}
        <a href="https://github.com/joakimeriksson/fm1-emu" target="_blank" rel="noopener">fm1-emu</a>'s tested list. Each
        firmware belongs to its author; follow its link for the manual and source.
      </p>
    </div>
  );
}

interface RowProps {
  app: Controller;
  entry: CatalogEntry;
  have: LibraryEntry | undefined;
  download: Download | undefined;
  online: boolean;
  stats: RepoStats | undefined;
}

function CatalogRow({ app, entry, have, download, online, stats }: RowProps) {
  const outdated = have && entry.version && have.version !== entry.version;
  const canFetch = online && !entry.byo;
  return (
    <li class="fw">
      <div class="fw-main">
        <div class="fw-title">
          <strong>{entry.name}</strong> {entry.version && <span class="fw-version">{entry.version}</span>}
          {have && !outdated && <span class="badge ok">On device</span>}
          {outdated && <span class="badge">Update: {have.version} → {entry.version}</span>}
          {entry.untested && <span class="badge warn">Untested</span>}
        </div>
        <div class="fw-meta">
          {entry.author}
          {entry.repo && (
            <>
              {entry.author ? " · " : ""}
              <a href={entry.repo} target="_blank" rel="noopener">Source & manual</a>
            </>
          )}
          {entry.install && (
            <>
              {" · "}
              <a href={entry.install} target="_blank" rel="noopener">Install on your FM-1</a>
            </>
          )}
          {stats && (
            <span class="fw-stats" title={`${stats.stars} stars on GitHub; latest release ${stats.updated}`}>
              {statsParts(stats).map((part) => <Fragment key={part}>{" · "}<span>{part}</span></Fragment>)}
            </span>
          )}
        </div>
        {entry.about && <p class="fw-about">{entry.about}</p>}
        {entry.byo && !have && <p class="hint">Download it from its maker, then open the .fwsc here.</p>}
      </div>
      <div class="fw-actions">
        {entry.byo && !have ? (
          <a class="button ghost small" href={entry.download ?? entry.repo} target="_blank" rel="noopener">
            Get the file <Icon name="external" size={16} />
          </a>
        ) : download ? (
          <span class="progress" role="status">{progressText(download)}</span>
        ) : (
          <>
            {canFetch && (!have || outdated) && (
              <button type="button" class="icon-button" aria-label={`Download ${entry.name} for offline use`} onClick={() => void app.download(entry)}>
                <Icon name="download" />
              </button>
            )}
            <button
              type="button"
              class="button play"
              disabled={!have && !canFetch}
              onClick={() => void (have && !outdated ? app.play(have) : app.playCatalog(entry))}
            >
              <Icon name="play" size={18} /> Play
            </button>
          </>
        )}
      </div>
    </li>
  );
}
