/** Project views use the main directory of each native DSH environment. */
export interface WorkspaceRegistryView<T> {
  environments: { mainDirectory(id: string): string }
  list(): readonly (Omit<T, 'path'> & { defaultEnvironmentId: string })[]
}

export function workspacePaths<Id extends string, Session extends string, Env extends string>(registry: {
  environments: { mainDirectory(id: Env): string }
  list(): readonly { id: Id; title: string; sessionIds: readonly Session[]; defaultEnvironmentId: Env }[]
}) {
  return registry.list().map(({ id, title, sessionIds, defaultEnvironmentId }) => ({
    id, title, sessionIds, path: registry.environments.mainDirectory(defaultEnvironmentId),
  }))
}
