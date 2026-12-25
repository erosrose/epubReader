/** Compile-time assertion helpers for V7 type tests (no runtime output). */

export type Assert<T extends true> = T;
export type IsAssignable<From, To> = [From] extends [To] ? true : false;
export type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
export type Not<T extends boolean> = T extends true ? false : true;
