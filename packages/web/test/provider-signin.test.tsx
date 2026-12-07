import type { ProviderSignIn } from "@pifi/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../src/features/settings/providerSignInApi", () => ({
  listProviders: vi.fn(),
  startProviderSignIn: vi.fn(),
  providerSignInStatus: vi.fn(),
  answerProviderSignIn: vi.fn(),
  cancelProviderSignIn: vi.fn(),
}));

const { ProviderFlowView, ProviderRows } = await import("../src/features/settings/ProviderSignIn");

const flow = (over: Partial<ProviderSignIn> = {}): ProviderSignIn => ({
  flowId: "f1",
  providerId: "anthropic",
  providerName: "Anthropic",
  method: "oauth",
  state: "waiting",
  steps: [{ kind: "auth_url", url: "https://claude.ai/oauth", instructions: null }],
  prompt: {
    id: "p1",
    type: "manual_code",
    message: "Paste the code",
    placeholder: null,
    options: null,
  },
  message: null,
  ...over,
});

const render = (f: ProviderSignIn) =>
  renderToStaticMarkup(
    <ProviderFlowView
      flow={f}
      error={null}
      hostName="NUC"
      method="oauth"
      value=""
      setValue={() => {}}
      posting={false}
      onAnswer={() => {}}
      onCancel={() => {}}
      onRetry={() => {}}
      onClose={() => {}}
    />,
  );

describe("provider sign-in", () => {
  it("shows the sign-in link and a field for the pasted code", () => {
    const html = render(flow());
    expect(html).toContain("Open the sign-in page");
    expect(html).toContain('href="https://claude.ai/oauth"');
    expect(html).toContain("Paste the code");
    expect(html).toContain("paste the code");
  });

  it("says where the sign-in applies once it is done", () => {
    expect(render(flow({ state: "signed_in", steps: [], prompt: null }))).toContain(
      "Signed in to Anthropic. Sessions on NUC use it from their next message.",
    );
  });

  it("lists each provider's state and ways in", () => {
    const html = renderToStaticMarkup(
      <ProviderRows
        providers={[
          {
            id: "anthropic",
            name: "Anthropic",
            oauth: true,
            apiKey: true,
            configured: true,
            source: "stored",
          },
          { id: "zed", name: "Zed", oauth: false, apiKey: true, configured: false, source: null },
        ]}
        onSignIn={() => {}}
      />,
    );
    expect(html).toContain("Signed in");
    expect(html).toContain("Not signed in");
    expect(html).toContain("Use an API key");
  });
});
