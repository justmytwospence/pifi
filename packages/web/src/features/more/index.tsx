import { useEffect, useState } from "react";
import { NavBadge } from "../../app/NavBadge";
import { DESTINATIONS, MORE_GROUPS } from "../../app/navigation";
import { BACK_STATE } from "../../app/useBackTo";
import { useBreakpoint } from "../../app/useBreakpoint";
import { Button } from "../../components/ui/Button";
import { ListRow, ListSection } from "../../components/ui/List";
import { Screen } from "../../components/ui/Screen";
import { getOverseer } from "../desk/api";
import { usePalette } from "../palette/registry";
import { NotificationEntry } from "../settings/NotificationsSection";

/**
 * An enabled assistant keeps a way to its switch, so it is never a running service nobody can
 * find. Read once when More opens.
 */
function useAssistantEnabled(): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let live = true;
    getOverseer().then(
      (s) => live && setEnabled(s?.settings?.enabled === true),
      () => {},
    );
    return () => {
      live = false;
    };
  }, []);
  return enabled;
}

/** "More": everything that is not Sessions or Projects. */
export default function MoreView() {
  // Keyboard shortcuts only matter with a keyboard: not on a phone.
  const phone = useBreakpoint() === "mobile";
  const assistant = useAssistantEnabled();
  return (
    <Screen largeTitle title="More">
      <div className="mx-auto flex w-full max-w-xl flex-col gap-3 px-4 pt-3 pb-4 phone:px-0 phone:pt-0">
        <div
          tabIndex={-1}
          data-keyboard-scope
          data-keyboard-default
          className="flex flex-col gap-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
        >
          {MORE_GROUPS.map((group) => (
            <ListSection key={group.label} title={group.label}>
              {group.ids.map((navId) => {
                const { to, label, description, icon: Icon, badge } = DESTINATIONS[navId];
                return (
                  <ListRow
                    key={to}
                    to={to}
                    state={BACK_STATE}
                    data-keyboard-item
                    leading={<Icon aria-hidden />}
                    title={label}
                    subtitle={description}
                    trailing={badge && <NavBadge kind={badge} compact={false} />}
                    chevron
                  />
                );
              })}
              {group.label === "Manage" && (
                <>
                  <NotificationEntry />
                  {assistant && (
                    <ListRow
                      to="/settings/ask"
                      state={BACK_STATE}
                      data-keyboard-item
                      title="Ask PiFi"
                      subtitle="Enabled: where it runs and what wakes it"
                      chevron
                    />
                  )}
                </>
              )}
            </ListSection>
          ))}
        </div>
        <Button variant="secondary" onClick={() => usePalette.getState().openSessions()}>
          Go to session
        </Button>
        {!phone && (
          <Button variant="secondary" onClick={() => usePalette.getState().setHelpOpen(true)}>
            Keyboard shortcuts
          </Button>
        )}
      </div>
    </Screen>
  );
}
