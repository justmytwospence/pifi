import type { ConfigStatus } from "@pifi/protocol";
import { Download, RefreshCw } from "lucide-react";
import { useState } from "react";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { ErrorState, LoadingState } from "../../components/ui/states";
import { toast } from "../../components/ui/Toast";
import { formatTime } from "../../lib/time";
import { apiPost, apiText, errorMessage } from "../../sync/api";
import { CONFIG_PATH, useConfigStatus } from "../config/useConfigStatus";
import { KeyValues, SectionPage } from "./shared";

const STATE_LABEL = { ok: "OK", error: "Error", off: "Not in use" } as const;

export function configCounts(m: ConfigStatus["managed"]): [string, number][] {
  return [
    ["Automations", m.automations.length],
    ["Scopes", m.scopes.length],
    ["Profiles", m.profiles.length],
    ["Rules", m.rules.length],
    ["Projects", Object.keys(m.projects).length],
    ["Hosts", Object.keys(m.hosts).length],
    ["Settings sections", Object.keys(m.settings).length],
  ];
}

/** Settings › Configuration: the state of pifi.yaml (configuration as code). */
export function ConfigurationSection() {
  const { status, data, loading, setData, reload } = useConfigStatus();
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);

  const doReload = async () => {
    setBusy(true);
    try {
      setData(await apiPost<ConfigStatus>(`${CONFIG_PATH}/reload`));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const doExport = async () => {
    setExporting(true);
    try {
      const yaml = await apiText(`${CONFIG_PATH}/export`);
      const url = URL.createObjectURL(new Blob([yaml], { type: "text/yaml" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = "pifi.yaml";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setExporting(false);
    }
  };

  return (
    <SectionPage
      title="Configuration"
      description="PiFi can be configured as code from a pifi.yaml file."
      testId="configuration-section"
    >
      {!data && loading ? (
        <LoadingState label="Loading configuration…" />
      ) : status.state === "off" ? (
        <Card title="Not in use">
          <p className="text-sm">
            Set PIFI_CONFIG to a pifi.yaml file or to a folder of YAML files on the coordinator, and
            restart it. Whatever the file declares is applied by PiFi and locked in this app; see
            docs/configuration.md.
          </p>
        </Card>
      ) : (
        <>
          {status.restartNeeded && (
            <div
              role="status"
              className="rounded-md border border-border bg-warning-soft px-3 py-2 text-sm"
            >
              Server settings changed: restart PiFi to apply them
            </div>
          )}
          <Card
            title="Status"
            actions={
              <>
                <Button
                  icon={<RefreshCw className="size-4" />}
                  disabled={busy}
                  onClick={() => void doReload()}
                >
                  Reload
                </Button>
                <Button
                  icon={<Download className="size-4" />}
                  disabled={exporting}
                  onClick={() => void doExport()}
                >
                  Export current configuration
                </Button>
              </>
            }
          >
            <KeyValues
              items={[
                ["Source", <code key="s">{status.source ?? "None"}</code>],
                ["State", STATE_LABEL[status.state]],
                ["Applied", status.appliedAt ? formatTime(status.appliedAt) : "Never"],
                ["Hash", status.hash ? <code key="h">{status.hash.slice(0, 12)}</code> : "None"],
              ]}
            />
            {status.error && (
              <ErrorState
                compact
                className="mt-3"
                title="The last good configuration stays in force"
                error={
                  new Error(
                    `${status.error.file ? `${status.error.file}${status.error.line ? `:${status.error.line}` : ""}: ` : ""}${status.error.message}`,
                  )
                }
                onRetry={reload}
              />
            )}
            {status.warnings.length > 0 && (
              <ul className="mt-3 list-disc pl-5 text-sm text-muted">
                {status.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            )}
          </Card>
          <Card title="Set in the file">
            <KeyValues items={configCounts(status.managed).map(([k, n]) => [k, String(n)])} />
          </Card>
        </>
      )}
    </SectionPage>
  );
}
