import type { ProjectRootResolution } from './project-root.js'
import { effectiveProtectedList } from './branch-protection.js'

export interface ProjectBlock {
  root: string
  app_name: string | null
  org_slug: string | null
  rsct_version: string | null
  protected_branches: string[]
  test_framework: string | null
}

export function projectBlock(resolution: ProjectRootResolution): ProjectBlock {
  return {
    root: resolution.root,
    app_name: resolution.config?.app?.name ?? null,
    org_slug: resolution.config?.app?.org ?? null,
    rsct_version: resolution.config?.rsct_version ?? null,
    protected_branches: resolution.rsct_installed
      ? effectiveProtectedList(resolution.config ?? undefined).list
      : [],
    test_framework: resolution.config?.test_framework ?? null,
  }
}
