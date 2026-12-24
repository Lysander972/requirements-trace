import type { supportCodeLibraryBuilder } from "@cucumber/cucumber";

export interface RequirementSteps {
  readonly Before: typeof supportCodeLibraryBuilder.methods.Before;
  readonly After: typeof supportCodeLibraryBuilder.methods.After;
  readonly When: typeof supportCodeLibraryBuilder.methods.When;
  readonly Then: typeof supportCodeLibraryBuilder.methods.Then;
}
