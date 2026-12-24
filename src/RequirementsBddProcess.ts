import type { GherkinBlock } from "./ExecutableRequirements.ts";
import { project } from "./Project.ts";
export class RequirementsBddProcess {
  public static async run(
    repositoryFullPath: string,
    blocks: readonly GherkinBlock[],
  ): Promise<number> {
    if (!blocks.length) return 0;
    return project().execute(repositoryFullPath, blocks);
  }
}
