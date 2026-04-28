import type { ProjectConfig } from "../types.js";

export class ProjectRegistry {
  private readonly projectsByName: Map<string, ProjectConfig>;

  constructor(projects: ProjectConfig[]) {
    this.projectsByName = new Map(projects.map((project) => [project.name, project]));
  }

  list(): ProjectConfig[] {
    return [...this.projectsByName.values()];
  }

  get(name: string): ProjectConfig | null {
    return this.projectsByName.get(name) ?? null;
  }

  upsert(project: ProjectConfig): void {
    this.projectsByName.set(project.name, project);
  }

  remove(name: string): boolean {
    return this.projectsByName.delete(name);
  }

  require(name: string): ProjectConfig {
    const project = this.get(name);
    if (!project) {
      throw new Error(`Unknown project: ${name}`);
    }
    return project;
  }
}
