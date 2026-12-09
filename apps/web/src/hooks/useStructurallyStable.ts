import { useRef } from 'react';

/**
 * Whether two plain values hold the same data: primitives by `Object.is`,
 * arrays and typed arrays entry by entry, plain objects key by key. Anything
 * else (a Map, a class instance, a function) is equal only to itself, so an
 * unexpected shape reads as changed rather than as the same.
 */
export function structurallyEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (
    typeof left !== 'object' ||
    typeof right !== 'object' ||
    left === null ||
    right === null
  ) {
    return false;
  }
  if (ArrayBuffer.isView(left) || ArrayBuffer.isView(right)) {
    if (
      !ArrayBuffer.isView(left) ||
      !ArrayBuffer.isView(right) ||
      left.constructor !== right.constructor ||
      left instanceof DataView ||
      right instanceof DataView
    ) {
      return false;
    }
    const a = left as unknown as ArrayLike<number | bigint>;
    const b = right as unknown as ArrayLike<number | bigint>;
    if (a.length !== b.length) return false;
    for (let index = 0; index < a.length; index += 1) {
      if (!Object.is(a[index], b[index])) return false;
    }
    return true;
  }
  // Arrays and plain objects, by their own keys: every one, symbols and
  // non-enumerables included, each with the same enumerability, so a hole
  // (`[, x]`) never matches a value, an inherited entry never stands in for
  // an own one, and a key spread would leave out never matches one it keeps.
  const prototype = Object.getPrototypeOf(left) as unknown;
  if (
    prototype !== Object.getPrototypeOf(right) ||
    (prototype !== Array.prototype &&
      prototype !== Object.prototype &&
      prototype !== null) ||
    Array.isArray(left) !== Array.isArray(right)
  ) {
    return false;
  }
  const leftKeys = Reflect.ownKeys(left);
  if (leftKeys.length !== Reflect.ownKeys(right).length) return false;
  const enumerable = Object.prototype.propertyIsEnumerable;
  return leftKeys.every(
    (key) =>
      Object.prototype.hasOwnProperty.call(right, key) &&
      enumerable.call(left, key) === enumerable.call(right, key) &&
      structurallyEqual(
        (left as Record<PropertyKey, unknown>)[key],
        (right as Record<PropertyKey, unknown>)[key]
      )
  );
}

/**
 * `value`, as the same reference for as long as its data stays the same.
 * For derived data that is recomputed on every document change (a save, a
 * sync stamp) but rarely differs, so effects keyed on it rebuild only on a
 * real change.
 */
export function useStructurallyStable<T>(value: T): T {
  const ref = useRef(value);
  if (!structurallyEqual(ref.current, value)) ref.current = value;
  return ref.current;
}
