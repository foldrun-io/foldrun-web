// A GraphQL tool's named operations, for its Test box (FOL-679): which
// queries it can run and the variables each takes. Read the way the runtime
// reads them (core graphql-tools.ts), from the tool file and the .graphql
// files beside it, so the box offers exactly the tools a run gets.

import fs from "node:fs";
import path from "node:path";
import matter from "@/lib/matter";
import { graphqlFileReader, graphqlFromTool, isGraphqlTool, resolveGraphql } from "@/lib/graphql-tools";

/** One operation as the Test box shows it. */
export interface TestOperation {
  name: string;
  kind: "query" | "mutation";
  variables: { name: string; type: string; required: boolean }[];
}

/**
 * The operations a GraphQL tool file lists; `[]` for one with no
 * `operations:` (its test reads the schema), undefined for any other tool or
 * a file that cannot be read.
 */
export function graphqlTestOperations(content: string, toolFile: string): TestOperation[] | undefined {
  let data: Record<string, unknown>;
  try {
    data = matter(content).data as Record<string, unknown>;
  } catch {
    return undefined;
  }
  if (!isGraphqlTool(data)) return undefined;
  const spec = graphqlFromTool(data, graphqlFileReader(path.dirname(toolFile)));
  if (!spec.listed) return [];
  try {
    return resolveGraphql(spec).operations.map((o) => ({ name: o.name, kind: o.kind, variables: o.variables }));
  } catch {
    return [];
  }
}

/** The same, for a tool file on disk. */
export function graphqlTestOperationsOf(toolFile: string): TestOperation[] | undefined {
  try {
    return graphqlTestOperations(fs.readFileSync(toolFile, "utf8"), toolFile);
  } catch {
    return undefined;
  }
}
