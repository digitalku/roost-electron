/**
 * The parsed shape of a query.
 *
 * Values are **already normalised** here — sizes in bytes, dates in unix
 * seconds, durations in milliseconds — so the compiler only has to place them,
 * and every unit and format question is answered in one place.
 */

/** A comparison against a number. Both ends of a range are inclusive. */
export type Compare =
  | { readonly op: "eq" | "lt" | "le" | "gt" | "ge"; readonly value: number }
  | { readonly op: "between"; readonly low: number; readonly high: number };

/** A yes-or-no property of an asset. */
export const FLAGS = [
  "favorite",
  "tagged",
  "untagged",
  "rated",
  "unrated",
  /**
   * In no folder at all (ADR-0068): the sidebar's *No folder* row.
   *
   * No `filed` beside it, unlike `tagged`: `-is:unfiled` asks that question,
   * and a flag nothing would draw is grammar a later build must keep for ever.
   */
  "unfiled",
  /**
   * Found already here by the last import run (ADR-0075): the place the
   * duplicates dialog's *Show them* opens.
   *
   * The one flag that reads no column. It tests membership of a set the engine
   * holds for its session, `temp.found_assets`, so it says nothing about an
   * asset that a rebuild could recover, and a fresh connection finds nothing.
   */
  "found",
  /**
   * In the trash (ADR-0022).
   *
   * The one flag that changes the *scope* of a query rather than narrowing it:
   * every query is scoped to live assets unless it mentions this one. See
   * `compile.ts`, which is where that happens.
   */
  "trashed",
  /**
   * Attached as somebody's caption track (ADR-0025).
   *
   * The second flag that changes a query's *scope*. The rule is about
   * **attachment, not format**: an `.srt` imported on its own is an ordinary
   * text asset and appears like one; it leaves the grid at the moment it
   * becomes a caption track, and comes back with this.
   */
  "subtitle",
  /** Has at least one caption track — the question nobody can ask today. */
  "captioned",
] as const;

export type Flag = (typeof FLAGS)[number];

/** Fields whose value is a string compared for equality or membership. */
export const NAME_FIELDS = ["tag", "folder", "infolder", "group", "ext"] as const;

export type NameField = (typeof NAME_FIELDS)[number];

/** Fields whose value is a number, after units are resolved. */
export const NUMERIC_FIELDS = [
  "size",
  "width",
  "height",
  "duration",
  "rating",
  "created",
  "imported",
] as const;

export type NumericField = (typeof NUMERIC_FIELDS)[number];

/** One condition. */
export type Term =
  /**
   * `tag` is an exact name, compared case-insensitively as the schema does.
   * `folder` is a path such as `Design/Icons`, matching the folder and
   * everything beneath it; `infolder` is the same path matching **only** that
   * folder, which is what *Show subfolder contents* turns off (ADR-0036).
   * `group` reaches an asset through the tags in that group, since a group
   * arranges tags rather than containing assets.
   */
  | { readonly field: NameField; readonly value: string }
  | { readonly field: NumericField; readonly compare: Compare }
  | { readonly field: "flag"; readonly flag: Flag }
  /**
   * Free text, matched against the full-text index over what a person wrote
   * (ADR-0027). A bare word is matched as the **start** of a word, so `olahrag`
   * finds *olahraga*; a quoted phrase is `exact`, its words whole (ADR-0057 §7).
   */
  | { readonly field: "text"; readonly value: string; readonly exact: boolean };

/** A query tree. */
export type Expr =
  | { readonly kind: "all" }
  | { readonly kind: "term"; readonly term: Term }
  | { readonly kind: "not"; readonly expr: Expr }
  | { readonly kind: "and"; readonly branches: readonly Expr[] }
  | { readonly kind: "or"; readonly branches: readonly Expr[] };
