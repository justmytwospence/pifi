import type { AskContext } from "../palette/ask";

const GENERAL = [
  "What needs me right now?",
  "What happened since yesterday?",
  "Which hosts are offline?",
];

/** Questions worth asking about the page you are on (at most five, page-specific first). */
export function askSuggestions(pathname: string, context: AskContext | null): string[] {
  const page: string[] = [];
  if (/^\/code\/[^/]+/.test(pathname) && context) {
    page.push(
      "Why is this stuck?",
      "What else touches the same files?",
      "Summarize what happened here",
    );
  } else if (/^\/tasks\/[^/]+/.test(pathname) && context) {
    page.push("Where does this task stand?", "What is it waiting on?");
  } else if (/^\/board(\/|$)/.test(pathname)) {
    page.push("What's blocked, and on what?", "What should I review first?");
  } else if (/^\/attention(\/|$)/.test(pathname)) {
    page.push("What should I deal with first?");
  } else if (/^\/(tasks|queue)(\/|$)/.test(pathname)) {
    page.push("Why is anything waiting?");
  } else if (/^\/automations(\/|$)/.test(pathname)) {
    page.push("Which automations failed lately?");
  }
  return [...new Set([...page, ...GENERAL])].slice(0, 5);
}
