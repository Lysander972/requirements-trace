import { Option } from "effect";
import ts from "typescript";

export interface SourceRange {
  readonly start: number;
  readonly end: number;
}

export interface SourceFragment extends SourceRange {
  readonly content: string;
}

export class SourceText {
  private constructor() {}

  public static mergeSourceFragments(
    source: string,
    fragments: readonly SourceFragment[],
    replacements: readonly SourceFragment[] = [],
  ): string {
    if (fragments.length === 0) return "";
    const ranges: SourceRange[] = [...fragments];
    ranges.sort((left: SourceRange, right: SourceRange): number => {
      if (left.start !== right.start) return left.start - right.start;
      return left.end - right.end;
    });
    const merged: SourceRange[] = [];
    for (const range of ranges) {
      const previous: Option.Option<SourceRange> = Option.fromNullishOr(
        merged.at(-1),
      );
      if (Option.isNone(previous) || range.start > previous.value.end)
        merged.push({ start: range.start, end: range.end });
      else if (range.end > previous.value.end)
        merged[merged.length - 1] = { ...previous.value, end: range.end };
    }
    const parts: string[] = [];
    let previousEnd: Option.Option<number> = Option.none();
    for (const range of merged) {
      if (Option.isSome(previousEnd)) {
        let gapEnd: number = previousEnd.value;
        while (
          gapEnd < range.start &&
          ts.isWhiteSpaceLike(Number(source.codePointAt(gapEnd)))
        )
          gapEnd++;
        parts.push(
          gapEnd === range.start
            ? source.slice(previousEnd.value, range.start)
            : "\n",
        );
      }
      parts.push(SourceText.replaceRange(source, range, replacements));
      previousEnd = Option.some(range.end);
    }
    return parts.join("");
  }

  private static replaceRange(
    source: string,
    range: SourceRange,
    replacements: readonly SourceFragment[],
  ): string {
    const parts: string[] = [];
    let start: number = range.start;
    for (const replacement of replacements) {
      if (replacement.start < start || replacement.end > range.end) continue;
      parts.push(source.slice(start, replacement.start), replacement.content);
      start = replacement.end;
    }
    parts.push(source.slice(start, range.end));
    return parts.join("");
  }
}
