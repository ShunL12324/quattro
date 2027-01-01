// Measures that the blocks, the platforms and the lines of the crystal map share. Lengths are scene units.
import type { MapScene } from "./contract";

export const lastOf = <T>(list: readonly T[]): T => list[list.length - 1];
export type Point = [number, number, number];
export type Flat = [number, number];
export type Route = MapScene["routes"][number];
export type Tier = MapScene["tiers"][number];
export const FLOOR = -0.3;
export const BLOCK = { width: 1.66, one: 0.66, depth: 0.6, high: 0.57 };
export const RAMP = 0.45;
export const TOWER = { width: 2.3, depth: 2, base: 0.3, plate: 0.148 };
