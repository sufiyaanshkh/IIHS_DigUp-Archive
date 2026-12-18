"use client";

import Image from "next/image";
import {
  Archive,
  AudioLines,
  ClipboardCheck,
  Clock,
  FileText,
  Image as ImageIcon,
  Layers,
  Monitor,
  RefreshCw,
  Search,
  Settings,
  Shield,
  Upload,
  Users,
  Video,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

type PersonEntry = {
  id: string;
  name: string;
  count?: number;
};

type CommandPaletteProps = {
  open: boolean;
  onClose: () => void;
  people?: PersonEntry[];
  recentQueries?: string[];
  canUpload?: boolean;
  canIndex?: boolean;
  canPeople?: boolean;
  canReview?: boolean;
  canSettings?: boolean;
  canAdmin?: boolean;
  onSelectQuery: (query: string) => void;
  onSelectPerson?: (personId: string) => void;
  onSelectKind: (kind: string) => void;
  onOpenUpload?: () => void;
  onStartIndexing?: () => void;
  onNavigate: (href: string) => void;
};

type PaletteItem = {
  id: string;
  section: string;
  label: string;
  keywords: string;
  meta?: string;
  icon?: LucideIcon;
  person?: PersonEntry;
  onSelect: () => void;
};

const kindEntries: Array<{ id: string; label: string; icon: LucideIcon }> = [
  { id: "all", label: "All kinds", icon: Layers },
  { id: "image", label: "Images", icon: ImageIcon },
  { id: "screenshot", label: "Screenshots", icon: Monitor },
  { id: "document", label: "Documents", icon: FileText },
  { id: "video", label: "Video", icon: Video },
  { id: "audio", label: "Audio", icon: AudioLines },
];

function initialsFor(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function CommandPaletteSheet({
  onClose,
  people = [],
  recentQueries = [],
  canUpload = false,
  canIndex = false,
  canPeople = false,
  canReview = false,
  canSettings = false,
  canAdmin = false,
  onSelectQuery,
  onSelectPerson,
  onSelectKind,
  onOpenUpload,
  onStartIndexing,
  onNavigate,
}: Omit<CommandPaletteProps, "open">) {
  const [filter, setFilter] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [failedAvatars, setFailedAvatars] = useState<Record<string, boolean>>({});
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const allItems = useMemo<PaletteItem[]>(() => {
    const items: PaletteItem[] = [];

    if (canUpload && onOpenUpload) {
      items.push({
        id: "action-upload",
        section: "Quick Actions",
        label: "Upload files to archive",
        keywords: "upload add import files folder",
        icon: Upload,
        onSelect: () => {
          onOpenUpload();
          onClose();
        },
      });
    }

    if (canIndex && onStartIndexing) {
      items.push({
        id: "action-index",
        section: "Quick Actions",
        label: "Start indexing sync",
        keywords: "index sync scan refresh archive",
        icon: RefreshCw,
        onSelect: () => {
          onStartIndexing();
          onClose();
        },
      });
    }

    if (onSelectPerson) {
      for (const person of people) {
        items.push({
          id: `person-${person.id}`,
          section: "People",
          label: person.name,
          keywords: `person face ${person.name}`,
          meta: person.count != null ? String(person.count) : undefined,
          person,
          onSelect: () => {
            onSelectPerson(person.id);
            onClose();
          },
        });
      }
    }

    for (const query of recentQueries) {
      const trimmed = query.trim();
      if (!trimmed) continue;
      items.push({
        id: `recent-${trimmed}`,
        section: "Recent Searches",
        label: trimmed,
        keywords: `recent search history ${trimmed}`,
        icon: Clock,
        onSelect: () => {
          onSelectQuery(trimmed);
          onClose();
        },
      });
    }

    for (const kind of kindEntries) {
      items.push({
        id: `kind-${kind.id}`,
        section: "Filter by Kind",
        label: kind.label,
        keywords: `filter kind type ${kind.id} ${kind.label}`,
        icon: kind.icon,
        onSelect: () => {
          onSelectKind(kind.id);
          onClose();
        },
      });
    }

    items.push(
      {
        id: "nav-archive",
        section: "Navigate",
        label: "Search Archive",
        keywords: "navigate search home archive",
        meta: "/archive",
        icon: Search,
        onSelect: () => {
          onNavigate("/archive");
          onClose();
        },
      },
      {
        id: "nav-all-archive",
        section: "Navigate",
        label: "All Archive",
        keywords: "navigate browse folders all archive",
        meta: "/all-archive",
        icon: Archive,
        onSelect: () => {
          onNavigate("/all-archive");
          onClose();
        },
      },
    );

    if (canPeople || canReview) {
      items.push({
        id: "nav-people",
        section: "Navigate",
        label: "People",
        keywords: "navigate people faces directory",
        meta: "/people",
        icon: Users,
        onSelect: () => {
          onNavigate("/people");
          onClose();
        },
      });
    }

    if (canReview) {
      items.push({
        id: "nav-review",
        section: "Navigate",
        label: "People Review",
        keywords: "navigate review queue faces verify",
        meta: "/people/review",
        icon: ClipboardCheck,
        onSelect: () => {
          onNavigate("/people/review");
          onClose();
        },
      });
    }

    if (canSettings) {
      items.push({
        id: "nav-settings",
        section: "Navigate",
        label: "Settings",
        keywords: "navigate settings preferences account",
        meta: "/settings",
        icon: Settings,
        onSelect: () => {
          onNavigate("/settings");
          onClose();
        },
      });
    }

    if (canAdmin) {
      items.push({
        id: "nav-admin",
        section: "Navigate",
        label: "Admin",
        keywords: "navigate admin users governance",
        meta: "/admin",
        icon: Shield,
        onSelect: () => {
          onNavigate("/admin");
          onClose();
        },
      });
    }

    return items;
  }, [
    canUpload,
    canIndex,
    canPeople,
    canReview,
    canSettings,
    canAdmin,
    people,
    recentQueries,
    onOpenUpload,
    onStartIndexing,
    onSelectPerson,
    onSelectQuery,
    onSelectKind,
    onNavigate,
    onClose,
  ]);

  const filteredItems = useMemo(() => {
    const term = filter.trim().toLocaleLowerCase();
    if (!term) return allItems;
    const matched = allItems.filter(
      (item) =>
        item.label.toLocaleLowerCase().includes(term) ||
        item.keywords.toLocaleLowerCase().includes(term) ||
        item.section.toLocaleLowerCase().includes(term),
    );
    const directSearch: PaletteItem = {
      id: `search-direct-${term}`,
      section: "Quick Actions",
      label: `Search archive for “${filter.trim()}”`,
      keywords: term,
      icon: Search,
      onSelect: () => {
        onSelectQuery(filter.trim());
        onClose();
      },
    };
    return [directSearch, ...matched];
  }, [allItems, filter, onSelectQuery, onClose]);

  const safeActiveIndex =
    filteredItems.length > 0
      ? Math.max(0, Math.min(filteredItems.length - 1, activeIndex))
      : 0;

  const groupedSections = useMemo(() => {
    const order = [
      "Quick Actions",
      "People",
      "Recent Searches",
      "Filter by Kind",
      "Navigate",
    ];
    const map = new Map<string, Array<{ item: PaletteItem; flatIndex: number }>>();
    filteredItems.forEach((item, flatIndex) => {
      const bucket = map.get(item.section);
      if (bucket) bucket.push({ item, flatIndex });
      else map.set(item.section, [{ item, flatIndex }]);
    });
    return order
      .filter((section) => map.has(section))
      .map((section) => ({ section, entries: map.get(section)! }));
  }, [filteredItems]);

  function handleKeyDown(event: React.KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      if (filteredItems.length > 0) {
        setActiveIndex((safeActiveIndex + 1) % filteredItems.length);
      }
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (filteredItems.length > 0) {
        setActiveIndex((safeActiveIndex - 1 + filteredItems.length) % filteredItems.length);
      }
    } else if (event.key === "Enter") {
      event.preventDefault();
      filteredItems[safeActiveIndex]?.onSelect();
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onKeyDown={handleKeyDown}
      className="fixed inset-0 z-50 flex items-start justify-center bg-ink/55 px-4 pt-[11vh]"
    >
      <div className="flex w-full max-w-xl flex-col overflow-hidden rounded-lg border border-rule-grey/80 bg-white text-ink shadow-[0_16px_40px_rgba(34,34,34,0.22)]">
        {/* Filter input */}
        <div className="flex items-center gap-2.5 border-b border-rule-grey/50 bg-sand-light px-4 py-3">
          <Search aria-hidden="true" className="size-4 shrink-0 text-brick" />
          <input
            ref={inputRef}
            type="text"
            value={filter}
            onChange={(event) => {
              setFilter(event.target.value);
              setActiveIndex(0);
            }}
            placeholder="Jump to people, filters, recent searches, or pages…"
            aria-label="Filter commands"
            className="min-w-0 flex-1 bg-transparent text-sm text-ink placeholder:text-ink/45 focus:outline-none"
          />
          <kbd className="rounded border border-rule-grey/60 bg-white px-1.5 py-0.5 font-mono text-[10px] text-ink/60">
            Esc
          </kbd>
        </div>

        {/* Results list */}
        <div
          role="listbox"
          aria-label="Command palette options"
          className="max-h-[58vh] overflow-y-auto divide-y divide-rule-grey/30"
        >
          {groupedSections.length === 0 ? (
            <div className="px-4 py-8 text-center text-sm text-ink/55">
              No matching commands.
            </div>
          ) : (
            groupedSections.map(({ section, entries }) => (
              <div key={section} className="py-1">
                <div className="bg-sand-light/45 px-4 py-1 text-[11px] font-semibold tracking-[0.04em] text-ink/60">
                  {section}
                </div>
                <ul className="py-0.5">
                  {entries.map(({ item, flatIndex }) => {
                    const active = flatIndex === safeActiveIndex;
                    const Icon = item.icon;
                    return (
                      <li key={item.id} role="option" aria-selected={active}>
                        <button
                          type="button"
                          onMouseEnter={() => setActiveIndex(flatIndex)}
                          onClick={item.onSelect}
                          className={`flex w-full items-center justify-between gap-3 border-l-2 px-4 py-2 text-left text-sm transition-colors ${
                            active
                              ? "border-brick bg-warm-sand text-ink"
                              : "border-transparent bg-white text-ink/85 hover:bg-sand-light/60"
                          }`}
                        >
                          <span className="flex min-w-0 items-center gap-2.5">
                            {item.person ? (
                              <span className="relative inline-flex size-5 shrink-0 items-center justify-center overflow-hidden rounded-full border border-rule-grey/55 bg-warm-sand text-[10px] font-semibold text-brick">
                                {!failedAvatars[item.person.id] ? (
                                  <Image
                                    src={`/api/faces/people/${encodeURIComponent(item.person.id)}/avatar`}
                                    alt=""
                                    width={20}
                                    height={20}
                                    unoptimized
                                    onError={() =>
                                      setFailedAvatars((prev) => ({
                                        ...prev,
                                        [item.person!.id]: true,
                                      }))
                                    }
                                    className="size-full object-cover"
                                  />
                                ) : (
                                  initialsFor(item.person.name)
                                )}
                              </span>
                            ) : Icon ? (
                              <Icon
                                aria-hidden="true"
                                className={`size-4 shrink-0 ${
                                  active ? "text-brick" : "text-ink/55"
                                }`}
                                strokeWidth={1.75}
                              />
                            ) : null}
                            <span className="truncate font-medium">{item.label}</span>
                          </span>
                          {item.meta ? (
                            <span className="shrink-0 font-mono text-xs tabular-nums text-ink/55">
                              {item.meta}
                            </span>
                          ) : null}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))
          )}
        </div>

        {/* Footer keyboard legend */}
        <footer className="flex items-center justify-between border-t border-rule-grey/50 bg-sand-light/70 px-4 py-2 text-[11px] text-ink/60">
          <div className="flex items-center gap-3 font-mono">
            <span>↑↓ Navigate</span>
            <span>↵ Select</span>
            <span>Esc Close</span>
          </div>
          <span className="font-serif text-xs text-ink/70">IIHS Media Archive</span>
        </footer>
      </div>
    </div>
  );
}

export function CommandPalette(props: CommandPaletteProps) {
  if (!props.open) return null;
  return <CommandPaletteSheet {...props} />;
}
