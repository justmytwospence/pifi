export function isMcpAttentionNotice(text: string): boolean {
  return text.trimStart().startsWith("MCP servers need attention:");
}
