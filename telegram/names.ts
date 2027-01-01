/** The user's own names for agents, such as "codex = Codex · work; acp-x = X", by the id of the agent. */
export function ownNames(setting: string): Map<string, string> {
  return new Map(setting.split(/[;\n]/).flatMap((one) => {
    const [id, ...name] = one.split("="), words = name.join("=").trim();
    return id!.trim() && words ? [[id!.trim(), words] as const] : [];
  }));
}
