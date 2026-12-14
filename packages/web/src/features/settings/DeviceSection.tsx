import { useState } from "react";
import { currentDeviceId, useAuth } from "../../app/auth";
import { useDensity } from "../../app/density";
import { NavigationEditor } from "../../app/NavigationEditor";
import { themeFor } from "../../app/themeRegistry";
import { useBreakpoint, useCoarsePointer } from "../../app/useBreakpoint";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { RadioCards } from "../../components/ui/RadioCards";
import { SwitchRow } from "../../components/ui/Switch";
import { TextArea } from "../../components/ui/TextArea";
import { TextLink } from "../../components/ui/TextLink";
import { ThemePicker } from "../../components/ui/ThemePicker";
import { usePrefs } from "../../prefs";
import { useSyncStore } from "../../sync/store";
import { validateOverrides } from "../keymap/keymap";
import { usePalette } from "../palette/registry";
import { DEVICE_KIND_LABEL } from "./ClientsSection";
import { KeyValues, SectionPage } from "./shared";

/** Settings › This device: preferences stored only in this browser. */
export function DeviceSection() {
  const sendWithEnter = usePrefs((s) => s.sendWithEnter);
  const transcriptDetail = usePrefs((s) => s.transcriptDetail);
  const vimEditing = usePrefs((s) => s.vimEditing);
  const followUpMode = usePrefs((s) => s.followUpMode);
  const densityPref = usePrefs((s) => s.density);
  const density = useDensity();
  const densityFit = usePrefs((s) => s.densityFit);
  const textAlign = usePrefs((s) => s.textAlign);
  const themeMode = usePrefs((s) => s.themeMode);
  const lightTheme = usePrefs((s) => s.lightTheme);
  const darkTheme = usePrefs((s) => s.darkTheme);
  const setPref = usePrefs((s) => s.set);
  const bp = useBreakpoint();
  const coarse = useCoarsePointer();
  useAuth((s) => s.me);
  const id = currentDeviceId();
  const device = useSyncStore((s) => (id ? s.devices[id] : undefined));

  return (
    <SectionPage
      title="This device"
      description="These preferences are stored in this browser only; your other devices keep their own."
    >
      <Card
        title="Navigation"
        description="Which pages the phone's bottom bar shows, and the order of all of them."
        testId="navigation-settings"
      >
        <NavigationEditor />
      </Card>
      <Card title="Display">
        <div className="flex flex-col gap-5">
          <RadioCards
            legend="Appearance"
            value={themeMode}
            onChange={(v) => setPref("themeMode", v)}
            options={[
              {
                value: "system",
                label: "System",
                explanation: "Follows this device's light or dark setting.",
              },
              { value: "light", label: "Light", explanation: "Always use the light theme." },
              { value: "dark", label: "Dark", explanation: "Always use the dark theme." },
            ]}
          />
          <ThemePicker
            legend="Light theme"
            scheme="light"
            value={themeFor(lightTheme, "light").id}
            onChange={(id) => setPref("lightTheme", id)}
            hint="Used when the appearance is light."
          />
          <ThemePicker
            legend="Dark theme"
            scheme="dark"
            value={themeFor(darkTheme, "dark").id}
            onChange={(id) => setPref("darkTheme", id)}
            hint="Used when the appearance is dark. The terminal always uses this theme, since Pi draws for a dark background."
          />
          <RadioCards
            legend="Density"
            value={density}
            onChange={(v) => setPref("density", v)}
            hint={
              <>
                {densityPref === null ? (
                  "Following this device's default."
                ) : (
                  <TextLink onClick={() => setPref("density", null)}>
                    Use this device's default
                  </TextLink>
                )}
              </>
            }
            options={[
              {
                value: "compact",
                label: "Compact",
                explanation:
                  "Sessions take two lines and cards show their essentials, with smaller reading text, so more fits on screen. The default on phones.",
              },
              {
                value: "standard",
                label: "Standard",
                explanation:
                  "Adds each session's latest reply and each card's details. The default on larger screens.",
              },
              {
                value: "comfortable",
                label: "Comfortable",
                explanation:
                  "Adds where sessions run, longer previews, task objectives and message times, with larger reading text.",
              },
            ]}
          />
          <SwitchRow
            label="Use a roomier layout when everything fits"
            description="Session lists and boards with room to spare show more about each item, and return to this density as they fill up. Conversations always use this density."
            checked={densityFit}
            onChange={(v) => setPref("densityFit", v)}
          />
          <RadioCards
            legend="Text alignment"
            value={textAlign}
            onChange={(v) => setPref("textAlign", v)}
            hint="For replies and documents. Code, tables and headings keep their own alignment."
            options={[
              {
                value: "justify",
                label: "Justified",
                explanation:
                  "Lines fill the width evenly, with long words hyphenated, like a book or e-reader.",
              },
              {
                value: "start",
                label: "Left",
                explanation: "Lines end where their last word does, with no hyphenation.",
              },
            ]}
          />
        </div>
      </Card>
      <Card title="Composer">
        <div className="flex flex-col gap-3">
          <SwitchRow
            label="Send with Enter"
            description="On desktop, Enter sends the message and Shift+Enter inserts a newline. When off, Enter inserts a newline; send with the Send button."
            checked={sendWithEnter}
            onChange={(v) => setPref("sendWithEnter", v)}
          />
          <RadioCards
            legend="Vim editing"
            value={vimEditing}
            onChange={(v) => setPref("vimEditing", v)}
            hint="Normal, Insert and Visual modes in the prompt box. Escape switches to Normal; Escape again leaves the box. Not available on touch screens."
            options={[
              {
                value: "pi",
                label: "Follow Pi",
                explanation: "On when this session's Pi edits with pi-vim.",
              },
              { value: "on", label: "On", explanation: "Always, in every session." },
              { value: "off", label: "Off", explanation: "Never." },
            ]}
          />
          <p className="text-sm text-muted">
            On mobile, Return always inserts a newline and messages are sent with the Send button.
            {bp === "mobile" || coarse ? " That applies on this device now." : ""}
          </p>
          <RadioCards
            legend="While Pi is working"
            value={followUpMode}
            onChange={(v) => setPref("followUpMode", v)}
            hint="Cmd+Enter on a Mac, the Pi follow-up key (Alt+Enter by default), or the + menu, does the other."
            options={[
              {
                value: "queue",
                label: "Queue",
                explanation: "Send queues your message. Pi reads it when the current turn ends.",
              },
              {
                value: "steer",
                label: "Steer",
                explanation:
                  "Send delivers your message now, between Pi's tool calls, when the session supports it.",
              },
            ]}
          />
        </div>
      </Card>
      <KeyboardCard />
      <Card title="Transcript">
        <RadioCards
          legend="Tool activity"
          value={transcriptDetail}
          onChange={(v) => setPref("transcriptDetail", v)}
          options={[
            {
              value: "detailed",
              label: "Detailed",
              explanation: "Every tool call stays visible as its own line.",
            },
            {
              value: "normal",
              label: "Normal",
              explanation:
                "A finished turn folds its tool calls into one line. The reply always shows.",
            },
            {
              value: "summary",
              label: "Summary",
              explanation: "A running turn folds too: one line that says what Pi is doing.",
            },
          ]}
        />
      </Card>
      <Card title="Identity">
        <KeyValues
          items={[
            ["Name", device?.name ?? "Unknown"],
            ["Kind", device ? DEVICE_KIND_LABEL[device.kind] : "Unknown"],
            [
              "Device ID",
              <span key="id" className="break-all font-mono">
                {id ?? "Unknown"}
              </span>,
            ],
          ]}
        />
      </Card>
    </SectionPage>
  );
}

function KeyboardCard() {
  const vimNavigation = usePrefs((s) => s.vimNavigation);
  const overrides = usePrefs((s) => s.keymapOverrides);
  const setPref = usePrefs((s) => s.set);
  const saved = JSON.stringify(overrides, null, 2);
  const [text, setText] = useState(saved === "{}" ? "" : saved);
  const result = validateOverrides(text);
  const changed = text.trim() !== (saved === "{}" ? "" : saved);
  return (
    <Card title="Keyboard">
      <div className="flex flex-col gap-3">
        <SwitchRow
          label="Vim-style navigation"
          description="Plain-letter keys outside text fields: j and k, gg, the Space leader menu, f link hints, marks and folds."
          checked={vimNavigation}
          onChange={(v) => setPref("vimNavigation", v)}
        />
        <div className="flex flex-col gap-1 text-sm">
          <span className="font-medium" id="custom-keys-label">
            Custom keys
          </span>
          <TextArea
            aria-labelledby="custom-keys-label"
            value={text}
            onChange={(e) => setText(e.target.value)}
            minRows={4}
            spellCheck={false}
            className="font-mono text-xs"
            placeholder={'{ "global": { "session.back": ["alt+b"] } }'}
          />
        </div>
        <p className={result.ok ? "text-sm text-muted" : "text-sm text-danger"} role="status">
          {result.ok ? (changed ? "Valid. Save to apply." : "Applied.") : result.error}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="primary"
            disabled={!result.ok || !changed}
            onClick={() => result.ok && setPref("keymapOverrides", result.value)}
          >
            Save
          </Button>
          <Button
            onClick={() => {
              setText("");
              setPref("keymapOverrides", {});
            }}
          >
            Reset
          </Button>
          <Button onClick={() => usePalette.getState().setHelpOpen(true)}>
            Show all shortcuts
          </Button>
        </div>
      </div>
    </Card>
  );
}
