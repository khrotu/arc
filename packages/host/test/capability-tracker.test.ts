import { describe, it, expect, vi, afterEach } from "vitest";
import { CapsTracker } from "../src/providers/capability-tracker";
afterEach(() => {
  vi.useRealTimers();
});
describe("CapsTracker", () => {
  it("tracks unsupported features per model and feature", () => {
    const tracker = new CapsTracker();
    expect(tracker.isSupported("m1", "responses")).toBe(true);
    tracker.markUnsupported("m1", "responses");
    expect(tracker.isSupported("m1", "responses")).toBe(false);
    expect(tracker.isSupported("m1", "stream_options")).toBe(true);
    expect(tracker.isSupported("m2", "responses")).toBe(true);
  });
  it("expires entries after the configured TTL", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const tracker = new CapsTracker();
    tracker.ttlMs = 100;
    tracker.markUnsupported("m1", "responses");
    expect(tracker.isSupported("m1", "responses")).toBe(false);
    vi.setSystemTime(1_100);
    expect(tracker.isSupported("m1", "responses")).toBe(false);
    vi.setSystemTime(1_101);
    expect(tracker.isSupported("m1", "responses")).toBe(true);
    tracker.markUnsupported("m1", "responses");
    expect(tracker.isSupported("m1", "responses")).toBe(false);
  });
  it("caps the tracked map size at 500 and evicts the oldest entries", () => {
    const tracker = new CapsTracker();
    tracker.markUnsupported("m0", "x");
    for (let i = 1; i <= 500; i++) tracker.markUnsupported(`m${i}`, "x");
    expect(tracker.isSupported("m0", "x")).toBe(true);
    expect(tracker.isSupported("m1", "x")).toBe(false);
    tracker.markUnsupported("m501", "x");
    expect(tracker.isSupported("m1", "x")).toBe(true);
    expect(tracker.isSupported("m2", "x")).toBe(false);
    expect(tracker.isSupported("m501", "x")).toBe(false);
  });
});