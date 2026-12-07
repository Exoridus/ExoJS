import type { AssetAnalysisContext } from '#assets/formats/contract';

/** Whether a parsed JSON value is a plain object. */
export const isJsonRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** An optional JSON object; absent or `null` reads as empty, anything else that is no object fails the analysis. */
export const jsonRecord = (context: AssetAnalysisContext, value: unknown, what: string): Record<string, unknown> => {
  if (value === undefined || value === null) {
    return {};
  }

  return isJsonRecord(value) ? value : context.fail(`"${what}" is not an object`);
};

/** A JSON array of objects; absent reads as empty when `optional`, and fails the analysis otherwise. */
export const jsonRecords = (
  context: AssetAnalysisContext,
  value: unknown,
  what: string,
  optional = false,
): Array<Record<string, unknown>> => {
  if (value === undefined && optional) {
    return [];
  }

  if (!Array.isArray(value)) {
    return context.fail(`"${what}" is not an array`);
  }

  return value.map((entry: unknown, index) => (isJsonRecord(entry) ? entry : context.fail(`${what}[${index}] is not an object`)));
};

/** A required string property of a JSON object. */
export const jsonString = (context: AssetAnalysisContext, record: Record<string, unknown>, key: string, what: string): string => {
  const value = record[key];

  return typeof value === 'string' ? value : context.fail(`${what} has no string "${key}"`);
};

/** The `key` of every entry of an optional JSON array of objects, such as the names of a list of layers. */
export const jsonNames = (context: AssetAnalysisContext, list: unknown, what: string, key = 'name'): string[] => {
  if (list === undefined || list === null) {
    return [];
  }

  return jsonRecords(context, list, what).map((entry, index) => jsonString(context, entry, key, `${what}[${index}]`));
};
