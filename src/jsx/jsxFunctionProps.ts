/**
 * Static inherited list of function-valued data properties. A function for
 * one of these props is passed literally instead of executed as a binding
 * reader. Use an explicit observable handle for a reactive function value.
 *
 * ```ts
 * static readonly [jsxFunctionProps] = ['filter'] as const;
 * ```
 *
 * Events, refs and constructor factories without setters already have their
 * own classification and need no entry here.
 */
export const jsxFunctionProps: unique symbol = Symbol('jsxFunctionProps');
