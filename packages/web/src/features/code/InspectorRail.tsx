import { PanelRightOpen } from "lucide-react";
import { CountBadge } from "../../components/ui/Badge";
import type { InspectorTab } from "./context";
import type { InspectorTabInfo } from "./inspectorTabs";

/**
 * The collapsed inspector: one icon per tab down the right edge, as the navigation rail does on
 * the left. An icon opens the inspector on that tab.
 */
export function InspectorRail({
  tabs,
  onOpen,
  onExpand,
}: {
  tabs: InspectorTabInfo[];
  onOpen: (tab: InspectorTab) => void;
  onExpand: () => void;
}) {
  return (
    <nav
      aria-label="Inspector tabs"
      data-testid="inspector-rail"
      data-keyboard-scope
      tabIndex={-1}
      className="flex w-[52px] shrink-0 flex-col border-l border-border bg-bg"
    >
      <ul className="flex min-h-0 flex-1 flex-col items-center gap-1 overflow-y-auto px-1.5 py-2 [scrollbar-width:none]">
        {tabs.map((t) => {
          const Icon = t.icon;
          return (
            <li key={t.id}>
              <button
                type="button"
                data-keyboard-item
                title={t.label}
                aria-label={t.label}
                onClick={() => onOpen(t.id)}
                className="tap relative flex size-11 items-center justify-center rounded-lg text-muted hover:bg-surface-2 hover:text-text"
              >
                <Icon aria-hidden className="size-5 shrink-0" />
                {t.count !== undefined && (
                  <CountBadge
                    count={t.count}
                    label={t.countLabel ?? ""}
                    tone={t.tone}
                    className="absolute -top-0.5 -right-0.5"
                  />
                )}
              </button>
            </li>
          );
        })}
      </ul>
      <div className="flex justify-center border-t border-border px-1.5 py-2">
        <button
          type="button"
          title="Expand inspector"
          aria-label="Expand inspector"
          onClick={onExpand}
          className="tap flex size-11 items-center justify-center rounded-lg text-muted hover:bg-surface-2 hover:text-text"
        >
          <PanelRightOpen aria-hidden className="size-5 shrink-0" />
        </button>
      </div>
    </nav>
  );
}
