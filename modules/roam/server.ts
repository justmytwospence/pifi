// The plugin on the server: the owner's Selection of sessions, and `Publish`, which reads what the signed-in machine
// owner sees (as them, never as the server) and writes the snapshot PiFi reads. Nothing is written back to Pi Roam;
// nothing wakes a session's worker; with no owner page asking, the snapshot ages out on PiFi's side.
import { defineFacet, forbidden, PI_WORKSPACE, RequestInbox, SelectionList } from "@earendil-works/pi-roam/v1";
import { admitOwner, People, ServerRuntime, serveSelections } from "@earendil-works/pi-roam/v1/server";
import { Publish, VisibleSessions } from "./contract.ts";
import { project, type RequestIn, SCAN_MAX, type SessionRowIn } from "./project.ts";
import { enabled, publish } from "./publish.ts";

/** The Selection's paging window, the plugin's own. */
const SCREEN = "pifi.sessions.feed";
/** What PiFi calls this source; its host agent's config must name the same. */
export const SOURCE = { sourceId: "roam", label: "Pi Roam" } as const;

/** One refresh at a time for the whole server: several owner tabs share it. */
let running: Promise<void> | null = null;

export default defineFacet((host) => {
	serveSelections(host, [VisibleSessions]);
	host.serve(
		Publish,
		(_params, principal, _admitted, self) => {
			const runtime = self.registry(ServerRuntime);
			const people = self.get(People, {});
			// Held as this object's principal: the signed-in owner's own view.
			const list = self.get(SelectionList, {
				screen: SCREEN,
				selection: VisibleSessions.name,
				workspace: PI_WORKSPACE,
			});
			const inbox = self.get(RequestInbox, {});
			return {
				refresh: async (_args, ctx) => {
					if (principal.kind !== "person") throw forbidden("pifi.sessions: only the machine's owner publishes");
					const owner = await people.owner({}, ctx);
					if (owner.person !== principal.person)
						throw forbidden("pifi.sessions: only the machine's owner publishes");
					const dataDir = runtime.value.dataDir;
					if (!(await enabled(dataDir))) return;
					if (running) return running;
					running = (async () => {
						const followed = await list.list.watch(ctx);
						followed.start(async () => {});
						let rows: readonly SessionRowIn[];
						let rowsPartial: boolean;
						try {
							for (;;) {
								const { rows: loaded, moreAfter } = list.list.value;
								if (!moreAfter || loaded.length >= SCAN_MAX) {
									rows = loaded.slice(0, SCAN_MAX) as unknown as SessionRowIn[];
									rowsPartial = moreAfter || loaded.length > SCAN_MAX;
									break;
								}
								await list.more(ctx);
							}
						} finally {
							await followed.stop();
						}
						const requests: RequestIn[] = [];
						let after: string | undefined;
						let requestsPartial = false;
						do {
							const page = await inbox.actionablePage({ limit: 100, ...(after === undefined ? {} : { after }) }, ctx);
							requests.push(...(page.rows as unknown as RequestIn[]));
							after = page.next;
							if (requests.length >= SCAN_MAX) {
								requestsPartial = after !== undefined;
								break;
							}
						} while (after !== undefined);
						// The owner may have turned export off meanwhile.
						if (!(await enabled(dataDir))) return;
						await publish(project(rows, requests, Date.now(), { ...SOURCE, rowsPartial, requestsPartial }));
					})().finally(() => {
						running = null;
					});
					return running;
				},
			};
		},
		{ admit: admitOwner },
	);
});
