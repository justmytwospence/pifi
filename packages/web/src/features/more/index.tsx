import { Pencil } from "lucide-react";
import { useState } from "react";
import { NavBadge } from "../../app/NavBadge";
import { NavigationEditor } from "../../app/NavigationEditor";
import { useNavLayout } from "../../app/navigation";
import { useBreakpoint } from "../../app/useBreakpoint";
import { Button } from "../../components/ui/Button";
import { List, ListRow } from "../../components/ui/List";
import { Sheet } from "../../components/ui/Overlay";
import { Screen } from "../../components/ui/Screen";
import { usePalette } from "../palette/registry";

/** Mobile "More": the destinations that are not in the bottom bar, and Edit to choose them. */
export default function MoreView() {
  const { more } = useNavLayout();
  const [editing, setEditing] = useState(false);
  // Keyboard shortcuts only matter with a keyboard: not on a phone.
  const phone = useBreakpoint() === "mobile";
  const edit = (
    <Button
      size="sm"
      variant="ghost"
      icon={<Pencil className="size-4" />}
      onClick={() => setEditing(true)}
    >
      Edit
    </Button>
  );
  return (
    <Screen
      largeTitle
      title="More"
      actions={
        phone
          ? [
              {
                id: "edit",
                label: "Edit",
                icon: <Pencil />,
                symbol: "pencil",
                onPress: () => setEditing(true),
              },
            ]
          : [{ id: "edit", label: "Edit", node: edit }]
      }
    >
      <div className="mx-auto flex w-full max-w-xl flex-col gap-3 px-4 pt-3 pb-4 phone:px-0 phone:pt-0">
        <div
          tabIndex={-1}
          data-keyboard-scope
          data-keyboard-default
          className="focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
        >
          <List variant="inset" label="More navigation">
            {more.map(({ id, to, label, description, icon: Icon, badge }) => (
              <ListRow
                key={id}
                to={to}
                data-keyboard-item
                leading={<Icon aria-hidden />}
                title={label}
                subtitle={description}
                trailing={badge && <NavBadge kind={badge} compact={false} />}
                chevron
              />
            ))}
          </List>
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
      <Sheet
        open={editing}
        onClose={() => setEditing(false)}
        title="Edit navigation"
        description="Choose the bottom bar and the order of every page."
        footer={
          <Button variant="primary" onClick={() => setEditing(false)}>
            Done
          </Button>
        }
      >
        <NavigationEditor />
      </Sheet>
    </Screen>
  );
}
