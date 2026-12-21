// The plugin on the page: while an owner's page is open and connected, it asks the server for a fresh snapshot now
// and every 10 seconds, one request at a time. It draws nothing. Anyone else's page holds nothing.
import { defineFacet } from "@earendil-works/pi-roam/v1";
import { pageHold, useAction, useHeld, useMe } from "@earendil-works/pi-roam/v1/web";
import { useEffect } from "react";
import { Publish } from "./contract.ts";

export const REFRESH_MS = 10_000;

export default defineFacet((_host, self) => {
	pageHold(self, PublishHold);
});

/** The page's one hold on `Publish`, for an owner only. */
export function PublishHold() {
	const me = useMe();
	const owner = me?.kind === "person" && me.owner;
	const hold = useHeld(Publish, owner ? {} : undefined, []);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const { overlap } = useAction(held);
	useEffect(() => {
		if (held === undefined) return;
		let busy = false;
		let stopped = false;
		const tick = () => {
			if (busy || stopped) return;
			busy = true;
			void overlap((ctx) => held.plain.refresh({}, ctx)).finally(() => {
				busy = false;
			});
		};
		tick();
		const timer = setInterval(tick, REFRESH_MS);
		return () => {
			stopped = true;
			clearInterval(timer);
		};
	}, [held, overlap]);
	return null;
}
