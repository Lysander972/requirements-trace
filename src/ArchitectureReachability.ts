export class ArchitectureReachability {
  private readonly successors = new Map<string, Set<string>>();

  public connect(source: string, target: string): void {
    const targets = this.successors.get(source);
    if (targets) targets.add(target);
    else this.successors.set(source, new Set([target]));
  }

  public expand(seeds: ReadonlySet<string>): Set<string> {
    return new Set(this.predecessors(seeds).keys());
  }

  public predecessors(seeds: Iterable<string>): ReadonlyMap<string, string> {
    const previous = new Map<string, string>();
    for (const seed of seeds) previous.set(seed, seed);
    for (const source of previous.keys()) {
      const targets = this.successors.get(source);
      if (!targets) continue;
      for (const target of targets) {
        if (!previous.has(target)) previous.set(target, source);
      }
    }
    return previous;
  }

  public static path(
    previous: ReadonlyMap<string, string>,
    target: string,
  ): string[] {
    const chain = [target];
    let current = target;
    for (;;) {
      const parent = previous.get(current);
      if (parent === undefined) throw new Error("不可达节点 " + target);
      if (parent === current) return chain.reverse();
      chain.push(parent);
      current = parent;
    }
  }
}
