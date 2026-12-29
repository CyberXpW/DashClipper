import { useEffect, useState } from "react";
import { motionListPacks } from "../api";
import type { MotionPack } from "../types";

let cache: MotionPack[] | null = null;
let pending: Promise<MotionPack[]> | null = null;

export function loadMotionPacks(force = false): Promise<MotionPack[]> {
  if (cache && !force) return Promise.resolve(cache);
  if (!pending || force) {
    pending = motionListPacks()
      .then((list) => {
        cache = list;
        return list;
      })
      .finally(() => {
        pending = null;
      });
  }
  return pending;
}

export function useMotionPacks(): { packs: MotionPack[]; err: string | null } {
  const [packs, setPacks] = useState<MotionPack[]>(cache ?? []);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    loadMotionPacks()
      .then((list) => alive && setPacks(list))
      .catch((e) => alive && setErr(String(e)));
    return () => {
      alive = false;
    };
  }, []);
  return { packs, err };
}
