import {
  type Checkout,
  type CopyProjectSettingRequest,
  type EventEnvelope,
  PiFiError,
  type ProjectSettingsManifest,
  ProjectSettingsReadResult,
  type ProjectSettingsTarget,
  ProjectSettingsWatchResult,
  ProjectSettingsWriteResult,
} from "@pifi/protocol";
import type { Logger } from "pino";
import type { AuthedDevice } from "./auth.js";
import type { EventHub } from "./event-hub.js";
import type { HostHub } from "./host-hub.js";
import type { Store } from "./store.js";

/** Device kinds that may copy a settings file: a person in a signed-in browser, not a token. */
const COPY_DEVICE_KINDS = new Set(["browser", "pwa"]);

function sameManifest(a: ProjectSettingsManifest | undefined, b: ProjectSettingsManifest): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b);
}

/**
 * Per-project Pi settings, which hosts own (docs/plugin-boundaries.md). Core records each
 * checkout's manifest (file names, sizes, hashes) as its host reports it, and copies one file
 * between two hosts only when a person in a browser confirms that file and both hashes. The files
 * are opaque: no plugin's names or formats are known here.
 */
export class ProjectSettingsService {
  /** The watch list last sent to each connected host, to resend only when it changes. */
  private readonly sent = new Map<string, string>();
  private readonly unsubscribe: (() => void)[] = [];

  constructor(
    private readonly deps: { store: Store; hub: EventHub; hostHub: HostHub; log: Logger },
  ) {}

  start(): void {
    const { hub } = this.deps;
    const connected = ({ hostId }: { hostId: string }) => {
      this.sent.delete(hostId);
      void this.sync(hostId);
    };
    const disconnected = ({ hostId }: { hostId: string }) => this.sent.delete(hostId);
    const event = (e: EventEnvelope) => {
      if (e.type !== "checkout.updated") return;
      const hostId = (e.data as Checkout).hostId;
      if (this.sent.has(hostId)) void this.sync(hostId);
    };
    const reported = (r: {
      hostId: string;
      commonDir: string;
      settings: ProjectSettingsManifest;
    }) => this.record(r.hostId, r.commonDir, r.settings);
    hub.on("host.connected", connected);
    hub.on("host.disconnected", disconnected);
    hub.on("event", event);
    hub.on("projectSettings.reported", reported);
    this.unsubscribe.push(
      () => hub.off("host.connected", connected),
      () => hub.off("host.disconnected", disconnected),
      () => hub.off("event", event),
      () => hub.off("projectSettings.reported", reported),
    );
  }

  stop(): void {
    for (const off of this.unsubscribe.splice(0)) off();
    this.sent.clear();
  }

  private targets(hostId: string): ProjectSettingsTarget[] {
    const byCommonDir = new Map<string, ProjectSettingsTarget>();
    for (const c of this.deps.store.checkouts.list("host_id = ?", [hostId])) {
      if (!byCommonDir.has(c.commonDir))
        byCommonDir.set(c.commonDir, { commonDir: c.commonDir, root: c.path });
    }
    return [...byCommonDir.values()].sort((a, b) => a.commonDir.localeCompare(b.commonDir));
  }

  /** Tell a host which checkouts to report, and record what it has now. */
  async sync(hostId: string): Promise<void> {
    const { hostHub, log } = this.deps;
    if (!hostHub.supportsProjectSettings(hostId)) return;
    const targets = this.targets(hostId);
    const key = JSON.stringify(targets);
    if (this.sent.get(hostId) === key) return;
    this.sent.set(hostId, key);
    try {
      const raw = await hostHub.request(hostId, {
        type: "projectSettings.watch",
        checkouts: targets,
      });
      for (const r of ProjectSettingsWatchResult.parse(raw).reports)
        this.record(hostId, r.commonDir, r.settings);
    } catch (err) {
      if (this.sent.get(hostId) === key) this.sent.delete(hostId);
      log.warn({ err, hostId }, "project settings watch failed");
    }
  }

  /** Store a host's report on its checkouts with this common dir. */
  record(hostId: string, commonDir: string, settings: ProjectSettingsManifest): void {
    const { store } = this.deps;
    store.tx(() => {
      for (const c of store.checkouts.list("host_id = ?", [hostId])) {
        if (c.commonDir !== commonDir || sameManifest(c.piSettings, settings)) continue;
        store.putCheckout({ ...c, piSettings: settings });
      }
    });
  }

  /**
   * Copy one settings file from one checkout's host to another's. Only a browser device may ask
   * (a CLI token a session can read must not loosen another host's gate), both checkouts must
   * belong to the project and live on different hosts, and both hashes must still be what the
   * person confirmed. The content passes through memory only; nothing is stored.
   */
  async copy(
    device: AuthedDevice,
    projectId: string,
    req: CopyProjectSettingRequest,
  ): Promise<Checkout> {
    const { store, hostHub, log } = this.deps;
    if (!COPY_DEVICE_KINDS.has(device.kind)) {
      throw new PiFiError("forbidden", "Copy project settings from a signed-in browser");
    }
    store.projects.require(projectId);
    const from = store.checkouts.require(req.fromCheckoutId);
    const to = store.checkouts.require(req.toCheckoutId);
    if (from.projectId !== projectId || to.projectId !== projectId) {
      throw new PiFiError("invalid_request", "Both checkouts must belong to this project");
    }
    if (from.hostId === to.hostId) {
      throw new PiFiError("invalid_request", "Copy between checkouts on different hosts");
    }
    if (req.sourceSha256 === req.targetSha256) return to;
    for (const c of [from, to]) {
      if (!hostHub.supportsProjectSettings(c.hostId)) {
        const name = store.hosts.get(c.hostId)?.name ?? c.hostId;
        throw new PiFiError(
          hostHub.isConnected(c.hostId) ? "unsupported_capability" : "host_unreachable",
          hostHub.isConnected(c.hostId)
            ? `Host ${name} does not report project settings; upgrade PiFi there`
            : `Host ${name} is not connected`,
          { hostId: c.hostId },
        );
      }
    }
    const read = ProjectSettingsReadResult.parse(
      await hostHub.request(from.hostId, {
        type: "projectSettings.read",
        checkout: { commonDir: from.commonDir, root: from.path },
        file: req.file,
      }),
    );
    if (read.sha256 !== req.sourceSha256) {
      throw new PiFiError(
        "conflict",
        `${req.file} changed on the source host since you compared it`,
      );
    }
    const written = ProjectSettingsWriteResult.parse(
      await hostHub.request(to.hostId, {
        type: "projectSettings.write",
        checkout: { commonDir: to.commonDir, root: to.path },
        file: req.file,
        contentBase64: read.contentBase64,
        sha256: read.sha256,
        expectedSha256: req.targetSha256,
      }),
    );
    log.info(
      {
        deviceId: device.id,
        projectId,
        file: req.file,
        fromHostId: from.hostId,
        toHostId: to.hostId,
        sha256: read.sha256,
        replacedSha256: req.targetSha256,
      },
      "copied a project settings file between hosts",
    );
    this.record(to.hostId, to.commonDir, written.settings);
    return store.checkouts.require(to.id);
  }
}
