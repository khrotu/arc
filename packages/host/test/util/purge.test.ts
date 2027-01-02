import { describe, it, expect } from "vitest";
import { purgeSessionState, registerPurgeHook } from "../../src/util/purge";
describe("purge hooks", () => {
  it("calls registered hooks with the reason, isolates throws, and stops after unsubscribe", () => {
    const seen: string[] = [];
    const offA = registerPurgeHook((reason) => { seen.push(`a:${reason}`); });
    const offB = registerPurgeHook(() => { throw new Error("boom"); });
    const offC = registerPurgeHook((reason) => { seen.push(`c:${reason}`); });
    try {
      purgeSessionState();
      purgeSessionState("manual");
      expect(seen).toEqual(["a:session-end", "c:session-end", "a:manual", "c:manual"]);
      offA();
      offB();
      offC();
      purgeSessionState("after");
      expect(seen).toHaveLength(4);
    } finally {
      offA();
      offB();
      offC();
    }
  });
});