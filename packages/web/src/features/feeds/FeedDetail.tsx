import { ExternalLink } from "lucide-react";
import { useParams } from "react-router";
import { useBackTo } from "../../app/useBackTo";
import { Button } from "../../components/ui/Button";
import { Screen } from "../../components/ui/Screen";
import { StatusGlyph } from "../../components/ui/StatusGlyph";
import { EmptyState } from "../../components/ui/states";
import { toast } from "../../components/ui/Toast";
import { useSyncStore } from "../../sync/store";
import { feedStatus } from "./FeedRows";
import { feedStatusText, findFeedRow } from "./model";
import { poll, useSessionFeeds } from "./store";

/**
 * `/code/external/:hostId/:sourceId/:externalId`: a session another runtime owns, read-only. It says what it is doing
 * and opens it in its runtime; PiFi neither shows its transcript nor acts on it. Never a PiFi session (no presence,
 * no last-session memory).
 */
export default function FeedDetail() {
  const { hostId = "", sourceId = "", externalId = "" } = useParams();
  const feeds = useSessionFeeds();
  const hosts = useSyncStore((s) => s.hosts);
  const back = useBackTo("/code");
  const row = findFeedRow(feeds, hosts, hostId, sourceId, externalId);
  if (!row) {
    return (
      <Screen title="Session" back={{ label: "Back", onBack: back }}>
        <EmptyState
          title="Source unavailable"
          description="This session's runtime is not reporting to PiFi right now. Its host may be offline, or nobody has it open."
          action={{ label: "Retry", onClick: () => void poll() }}
          secondaryAction={{ label: "Back", onClick: back }}
        />
      </Screen>
    );
  }
  const status = feedStatus(row);
  return (
    <Screen
      title={row.title}
      titleText={row.title}
      subtitle={`${row.label} on ${row.hostName}`}
      subtitleText={`${row.label} on ${row.hostName}`}
      back={{ label: "Back", onBack: back }}
    >
      <div
        data-testid="feed-detail"
        className="flex max-w-xl flex-col gap-4 px-screen py-4 md:px-6"
      >
        <p className="flex items-center gap-2 text-sm">
          <StatusGlyph status={status} />
          <span>{feedStatusText(row)}</span>
          {row.waiting === null && <span className="text-muted">· requests unknown</span>}
        </p>
        <p className="text-sm text-muted">
          Last activity {new Date(row.touchedAt).toLocaleString()}. {row.label} runs this session:
          PiFi shows its status and leaves its conversation, answers and read marks to it.
        </p>
        {row.url ? (
          <a
            href={row.url}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="feed-open"
            className="inline-flex w-fit items-center gap-1.5 rounded-lg bg-accent px-3 py-2 text-sm font-medium text-accent-fg"
          >
            <ExternalLink aria-hidden className="size-4" />
            Open in {row.label}
          </a>
        ) : (
          <div className="flex flex-col gap-2">
            <p data-testid="feed-open-local" className="text-sm">
              Open this session in {row.label} on {row.hostName}.
            </p>
            <Button
              size="sm"
              className="w-fit"
              onClick={() =>
                void navigator.clipboard
                  .writeText(row.id)
                  .then(() => toast.success("Session ID copied"))
                  .catch(() => toast.error("Could not copy"))
              }
            >
              Copy session ID
            </Button>
          </div>
        )}
      </div>
    </Screen>
  );
}
