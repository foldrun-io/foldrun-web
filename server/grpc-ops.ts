// A gRPC tool's methods, for its Test box (FOL-680): which it may call and
// the fields each request takes. Read the way the runtime reads them (core
// grpc-tools.ts), from the tool file and the .proto files beside it, so the
// box offers exactly the methods a run gets. In the Test box's own shape
// (graphql-ops.ts): a method the .proto marks a read is a "query", which the
// test may call; any other is a "mutation", which it never calls.

import fs from "node:fs";
import path from "node:path";
import matter from "@/lib/matter";
import { graphqlFileReader } from "@/lib/graphql-tools";
import { grpcFromTool, isGrpcTool, resolveGrpc, rootOf } from "@/lib/grpc-tools";
import type { TestOperation } from "@/server/graphql-ops";

/**
 * The methods of a gRPC tool with .proto files; `[]` for one that asks the
 * server by reflection (its test lists what the server offers), undefined
 * for any other tool or a file that cannot be read.
 */
export function grpcTestOperations(content: string, toolFile: string): TestOperation[] | undefined {
  let data: Record<string, unknown>;
  try {
    data = matter(content).data as Record<string, unknown>;
  } catch {
    return undefined;
  }
  if (!isGrpcTool(data)) return undefined;
  const spec = grpcFromTool(data, graphqlFileReader(path.dirname(toolFile)));
  if (!spec || !spec.protos.length) return [];
  try {
    const { methods, descriptor } = resolveGrpc(spec);
    const root = rootOf(descriptor ?? {});
    return methods.map((m) => ({
      // The full name: two packages may both have Service/Method, and the
      // test must call the one picked (grpc-test.ts reads it first).
      name: `${m.service}/${m.name}`,
      kind: m.readOnly ? "query" : "mutation",
      variables: root.lookupType(m.input).fieldsArray.map((f) => ({ name: f.name, type: `${f.repeated ? "repeated " : ""}${f.type}`, required: false })),
    }));
  } catch {
    return [];
  }
}

/** The same, for a tool file on disk. */
export function grpcTestOperationsOf(toolFile: string): TestOperation[] | undefined {
  try {
    return grpcTestOperations(fs.readFileSync(toolFile, "utf8"), toolFile);
  } catch {
    return undefined;
  }
}
