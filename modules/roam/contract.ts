// What the plugin declares: the Selection it lists the owner's sessions with, and the one call the owner's page makes.
// Data only: every facet imports it.
import { method, obj, Server } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { feedPlugin } from "./plugin.ts";

/**
 * Every live session the viewer sees, in id order (no sort keys: the key's order, stable for paging). Held as the
 * owner, never as the server: a person's Selection lists only what that person may see, and listing wakes no worker.
 */
export const VisibleSessions = feedPlugin.selection("visible-sessions", {
	kinds: [SessionWorkspace],
	depth: "everything",
	sort: [],
});

/**
 * The owner's page asks for a fresh snapshot (`refresh`), at most one at a time. It sends no data: the server reads
 * what the signed-in machine owner sees. Owner-only; refused for anyone else.
 */
export const Publish = feedPlugin.remote("publish", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	methods: { refresh: method(obj({})) },
});
