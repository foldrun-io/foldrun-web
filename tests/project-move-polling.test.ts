import assert from "node:assert/strict";
import { mock, test } from "node:test";
import * as react from "react";

const effects: (() => void | (() => void))[] = [];
const updated = Promise.withResolvers<string>();
mock.module("react", {
  namedExports: {
    ...react,
    useRef: (current: unknown) => ({ current }),
    useEffect: (effect: () => void | (() => void)) => { effects.push(effect); },
    useState: (initial: unknown) => [initial, (value: { status: string }) => updated.resolve(value.status)],
  },
});

test("a sender with Settings open polls a requested receipt and sees execution start", async (t) => {
  const { ProjectMove } = await import("../components/project-move.tsx");
  const requested = { id: "pm-test", project: "desk", status: "requested" as const, direction: "outgoing" as const, expiresAt: "2026-12-28T00:00:00Z" };
  t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.equal(url, "/v1/organization/project-moves/pm-test");
    return Response.json({ ...requested, status: "moving" });
  });
  t.mock.timers.enable({ apis: ["setInterval"] });
  ProjectMove({ tenant: "sender", workspace: "desk", userId: "admin", offersEnabled: true, initialOffer: requested });
  assert.equal(effects.length, 2);
  const stop = effects[1]();
  assert.equal(typeof stop, "function");
  try {
    t.mock.timers.tick(5_000);
    assert.equal(await updated.promise, "moving");
  } finally {
    stop?.();
  }
});
