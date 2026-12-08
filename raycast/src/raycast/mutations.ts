import { Alert, Toast, confirmAlert, showToast } from "@raycast/api";
import { showFailureToast } from "@raycast/utils";
import { describeError } from "../lib/client.ts";

/**
 * Run a mutation with an animated toast, then a success or failure toast.
 * Resolves true on success. `onSuccess` runs after the success toast (refresh, navigation).
 */
export async function runMutation<T>(
  options: {
    title: string;
    success: string | ((result: T) => string);
    failure: string;
    /** A button on the success toast, such as Open in PiFi. */
    primaryAction?: (result: T) => Toast.ActionOptions | undefined;
    onSuccess?: (result: T) => void | Promise<void>;
  },
  work: () => Promise<T>,
): Promise<boolean> {
  const toast = await showToast({ style: Toast.Style.Animated, title: options.title });
  try {
    const result = await work();
    toast.style = Toast.Style.Success;
    toast.title = typeof options.success === "function" ? options.success(result) : options.success;
    const action = options.primaryAction?.(result);
    if (action) toast.primaryAction = action;
    await options.onSuccess?.(result);
    return true;
  } catch (error) {
    toast.hide();
    await showFailureToast(error, { title: options.failure, message: describeError(error) });
    return false;
  }
}

/** A native confirmation. Destructive ones use the red primary button. */
export function confirm(options: {
  title: string;
  message: string;
  primary: string;
  destructive?: boolean;
}): Promise<boolean> {
  return confirmAlert({
    title: options.title,
    message: options.message,
    primaryAction: {
      title: options.primary,
      style: options.destructive ? Alert.ActionStyle.Destructive : Alert.ActionStyle.Default,
    },
  });
}
