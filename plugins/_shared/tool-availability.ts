/** Whether the selected DSH tool root offers a tool to an Agent. */
interface ToolReader<Scope> { get(name: string, scope?: Scope): unknown }
interface DeclaredStep { readonly declarations: readonly { readonly name: string }[] }

/**
 * Resolve a tool as the Agent's selected root offers it. A call made inside a
 * model step reads that step's declarations, so the answer matches what the
 * model was shown. A missing root or an ambiguous name counts as unavailable.
 * @param tools - The native `ctx.tools` registry.
 * @param name - Tool entry name.
 * @param agent - Viewing Agent; omission selects the unscoped view.
 * @param step - The model step of the current execution, when one exists.
 * @returns Whether the tool can be called directly.
 */
export function toolOffered<Scope>(tools: ToolReader<Scope>, name: string, agent?: Scope, step?: DeclaredStep): boolean {
  if (step) return step.declarations.some(tool => tool.name === name);
  try {
    return tools.get(name, agent) !== undefined;
  } catch {
    return false;
  }
}
