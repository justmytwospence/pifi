import { Action, ActionPanel, Form, Icon, useNavigation } from "@raycast/api";
import { FormValidation, useForm } from "@raycast/utils";
import { promptSession } from "../lib/api.ts";
import type { PromptMode } from "../lib/types.ts";
import { connect } from "./connection.ts";
import { runMutation } from "./mutations.ts";

interface Values {
  text: string;
  mode: string;
}

export function SendPromptForm({
  sessionId,
  title,
  onSent,
}: {
  sessionId: string;
  title: string;
  onSent?: () => void;
}) {
  const { pop } = useNavigation();
  const { handleSubmit, itemProps } = useForm<Values>({
    initialValues: { text: "", mode: "prompt" },
    validation: { text: FormValidation.Required },
    async onSubmit(values) {
      const mode = values.mode as PromptMode;
      const sent = await runMutation(
        {
          title: "Sending",
          success: mode === "prompt" ? "Prompt Sent" : mode === "steer" ? "Steering Sent" : "Follow-Up Queued",
          failure: "Could Not Send",
          onSuccess: () => onSent?.(),
        },
        async () => promptSession((await connect()).client, sessionId, values.text, mode),
      );
      if (sent) pop();
    },
  });

  return (
    <Form
      navigationTitle={title}
      actions={
        <ActionPanel>
          <Action.SubmitForm title="Send" icon={Icon.Message} onSubmit={handleSubmit} />
        </ActionPanel>
      }
    >
      <Form.TextArea
        title="Message"
        placeholder="What should the agent do?"
        enableMarkdown={false}
        {...itemProps.text}
      />
      <Form.Dropdown
        title="Delivery"
        info="Prompt starts a turn. Steer redirects a running turn. Follow-up waits until the current turn is done."
        {...itemProps.mode}
      >
        <Form.Dropdown.Item value="prompt" title="Prompt" />
        <Form.Dropdown.Item value="steer" title="Steer Running Turn" />
        <Form.Dropdown.Item value="followUp" title="Follow-Up After Turn" />
      </Form.Dropdown>
    </Form>
  );
}
