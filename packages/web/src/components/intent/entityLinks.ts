import { createContext, type ReactNode } from "react";

/**
 * Lets a page render in-app links in Markdown its own way (the Desk shows `/code/<id>` and
 * `/tasks/<id>` as live chips). Returns null to keep the ordinary link.
 */
export type EntityLinkRenderer = (href: string, children: ReactNode) => ReactNode | null;

export const EntityLinkContext = createContext<EntityLinkRenderer | null>(null);
