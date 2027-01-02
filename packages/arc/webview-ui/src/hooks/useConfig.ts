import { useEffect, useRef, useState } from "react";
import type { RpcClient } from "../rpc";
export function useConfig<T>(client: RpcClient, key: string, fallback: T, coerce?: (v: unknown) => T, defer?: boolean): [T, (v: T) => void, (v?: T) => void] {
  const [value, setValue] = useState<T>(fallback);
  const touched = useRef(false);
  const ref = useRef(value);
  ref.current = value;
  useEffect(() => {
    let live = true;
    void client.request(key).then((v) => {
      if (!live || v === undefined || touched.current) return;
      setValue(coerce ? coerce(v) : (v as T));
    });
    const off = client.onType("config/changed", (e) => {
      if ((e as { key?: unknown }).key !== key) return;
      const next = (e as { value?: unknown }).value;
      if (next === undefined) return;
      setValue(coerce ? coerce(next) : (next as T));
    });
    return () => { live = false; off(); };
  }, [client, key]);
  return [value,
    (v: T) => { touched.current = true; setValue(v); if (!defer) client.send({ type: "config/set", key, value: v }); },
    (v?: T) => { const next = v === undefined ? ref.current : v; touched.current = true; setValue(next); client.send({ type: "config/set", key, value: next }); }];
}
export function asEnum<T extends string>(known: readonly T[], fallback: T): (v: unknown) => T {
  return (v: unknown) => (known as readonly string[]).includes(String(v)) ? (v as T) : fallback;
}
export function asBoolean(v: unknown): boolean {
  return v === true;
}
export function asBooleanDefaultTrue(v: unknown): boolean {
  return v !== false;
}
export function asNumber(fallback: number): (v: unknown) => number {
  return (v: unknown) => (typeof v === "number" ? v : fallback);
}
export function asString(fallback = ""): (v: unknown) => string {
  return (v: unknown) => (typeof v === "string" ? v : fallback);
}