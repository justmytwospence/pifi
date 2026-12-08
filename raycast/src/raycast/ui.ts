import { Color, Icon, type Image } from "@raycast/api";
import { CONNECTIVITY_TONE, RUNTIME_TONE, type Tone } from "../lib/format.ts";
import type { AttentionItem, Connectivity, RuntimeState, TaskState } from "../lib/types.ts";

export const TONE_COLOR: Record<Tone, Color> = {
  green: Color.Green,
  blue: Color.Blue,
  orange: Color.Orange,
  red: Color.Red,
  yellow: Color.Yellow,
  purple: Color.Purple,
  secondary: Color.SecondaryText,
};

const RUNTIME_ICON: Record<RuntimeState, Icon> = {
  starting: Icon.CircleProgress25,
  idle: Icon.CircleFilled,
  running: Icon.CircleProgress75,
  waiting_input: Icon.QuestionMarkCircle,
  interrupted: Icon.Pause,
  failed: Icon.XMarkCircle,
  stopped: Icon.Stop,
};

export function runtimeIcon(runtime: RuntimeState): Image.ImageLike {
  return { source: RUNTIME_ICON[runtime], tintColor: TONE_COLOR[RUNTIME_TONE[runtime]] };
}

export function connectivityIcon(c: Connectivity): Image.ImageLike {
  const icon = c === "connected" ? Icon.CheckCircle : c === "reconnecting" ? Icon.Repeat : Icon.XMarkCircle;
  return { source: icon, tintColor: TONE_COLOR[CONNECTIVITY_TONE[c]] };
}

export function severityIcon(severity: AttentionItem["severity"]): Image.ImageLike {
  switch (severity) {
    case "critical":
      return { source: Icon.ExclamationMark, tintColor: Color.Red };
    case "warning":
      return { source: Icon.Warning, tintColor: Color.Orange };
    default:
      return { source: Icon.Info, tintColor: Color.Blue };
  }
}

const TASK_ICON: Record<TaskState, Icon> = {
  backlog: Icon.Tray,
  ready: Icon.Circle,
  in_progress: Icon.CircleProgress50,
  review: Icon.Eye,
  done: Icon.CheckCircle,
  canceled: Icon.XMarkCircle,
};

const TASK_TONE: Record<TaskState, Color> = {
  backlog: Color.SecondaryText,
  ready: Color.Blue,
  in_progress: Color.Orange,
  review: Color.Purple,
  done: Color.Green,
  canceled: Color.SecondaryText,
};

export const taskIcon = (state: TaskState): Image.ImageLike => ({
  source: TASK_ICON[state],
  tintColor: TASK_TONE[state],
});

export const PRIORITY_ICON: Image.ImageLike[] = [
  { source: Icon.ExclamationMark, tintColor: Color.Red },
  { source: Icon.ArrowUp, tintColor: Color.Orange },
  { source: Icon.Minus, tintColor: Color.SecondaryText },
  { source: Icon.ArrowDown, tintColor: Color.SecondaryText },
];
