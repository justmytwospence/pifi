import { z } from "zod";

export const CatalogRepository = z.strictObject({
  authority: z.string().min(1),
  externalId: z.string().min(1),
  owner: z.string().min(1),
  name: z.string().min(1),
  webUrl: z.url({ protocol: /^https$/ }),
  cloneUrl: z.url({ protocol: /^https$/ }),
  defaultBranch: z.string().nullable(),
});
export type CatalogRepository = z.infer<typeof CatalogRepository>;

export const CatalogAccountType = z.enum(["personal", "organization"]);
export type CatalogAccountType = z.infer<typeof CatalogAccountType>;

export const CatalogConnectionKind = z.enum(["github_app", "pat"]);
export type CatalogConnectionKind = z.infer<typeof CatalogConnectionKind>;

export const CatalogSelection = z.strictObject({
  owners: z.array(z.string().min(1).max(39)).max(50),
  repositories: z.array(z.string().min(1).max(140)).max(500),
});
export type CatalogSelection = z.infer<typeof CatalogSelection>;

export const CatalogConnectionStatus = z.object({
  id: z.string(),
  kind: CatalogConnectionKind.default("github_app"),
  authority: z.string().min(1).default("github.com"),
  account: z.string(),
  accountType: CatalogAccountType,
  state: z.enum(["pending", "ready", "stale", "suspended", "removed", "disconnected"]),
  lastSyncedAt: z.string().nullable(),
  lastError: z.string().nullable(),
  installUrl: z.string().nullable(),
  manageUrl: z.string().nullable(),
  selection: CatalogSelection.nullable().optional(),
});
export type CatalogConnectionStatus = z.infer<typeof CatalogConnectionStatus>;

export const CatalogAvailableOwner = z.object({
  login: z.string(),
  type: CatalogAccountType,
});
export type CatalogAvailableOwner = z.infer<typeof CatalogAvailableOwner>;

export const CatalogAvailableInventory = z.object({
  account: z.string(),
  owners: z.array(CatalogAvailableOwner),
  repositories: z.array(CatalogRepository),
});
export type CatalogAvailableInventory = z.infer<typeof CatalogAvailableInventory>;

export const ConnectPatRequest = z.strictObject({
  token: z.string().trim().min(10).max(512),
  selection: CatalogSelection.optional(),
});
export type ConnectPatRequest = z.infer<typeof ConnectPatRequest>;

export const UpdateCatalogSelectionRequest = z.strictObject({
  selection: CatalogSelection,
});
export type UpdateCatalogSelectionRequest = z.infer<typeof UpdateCatalogSelectionRequest>;

export const CheckoutPreviewRequest = z.strictObject({
  hostId: z.string().min(1),
  folderName: z.string().min(1).max(128).optional(),
});
export const CheckoutProvisionRequest = z.strictObject({ previewId: z.string().min(1).max(128) });

export const isListedProject = (project: { catalog?: { state: string } }): boolean =>
  project.catalog?.state === "listed";
