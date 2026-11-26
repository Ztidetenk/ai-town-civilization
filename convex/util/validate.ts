import type { GenericValidator, PropertyValidators } from 'convex/values';

/**
 * Runtime validation of a value against a Convex validator.
 *
 * Engine inputs arrive through `sendInput`, whose `args` is `v.any()`, and the validators
 * passed to `inputHandler` only provide TypeScript types. Without this, a client (or an
 * LLM-generated action) could send any shape at all into a handler. `Game.handleInput`
 * calls `validateArgs` before every handler.
 *
 * Deliberately stricter than Convex in one way: numbers must be finite, since NaN or
 * Infinity coordinates would poison pathfinding and distance checks.
 *
 * Returns an error message, or null if the value is valid.
 */
export function validateArgs(validators: PropertyValidators, args: unknown): string | null {
  if (!isPlainObject(args)) {
    return `expected an object of arguments, got ${describe(args)}`;
  }
  return validateFields(validators as Record<string, GenericValidator>, args, 'args');
}

export function validateValue(validator: GenericValidator, value: unknown, path = 'value'): string | null {
  const vd = validator as any;
  switch (vd.kind as string) {
    case 'any':
      return null;
    case 'string':
      return typeof value === 'string' ? null : mismatch(path, 'a string', value);
    case 'id':
      // Game IDs (`p:3`) are typed with `v.id(...)` in a few places, so only check the type.
      return typeof value === 'string' ? null : mismatch(path, 'an ID string', value);
    case 'float64':
      return typeof value === 'number' && Number.isFinite(value)
        ? null
        : mismatch(path, 'a finite number', value);
    case 'int64':
      return typeof value === 'bigint' ? null : mismatch(path, 'a bigint', value);
    case 'boolean':
      return typeof value === 'boolean' ? null : mismatch(path, 'a boolean', value);
    case 'null':
      return value === null ? null : mismatch(path, 'null', value);
    case 'bytes':
      return value instanceof ArrayBuffer ? null : mismatch(path, 'bytes', value);
    case 'literal':
      return value === vd.value ? null : mismatch(path, JSON.stringify(vd.value), value);
    case 'array': {
      if (!Array.isArray(value)) return mismatch(path, 'an array', value);
      for (let i = 0; i < value.length; i++) {
        const err = validateValue(vd.element, value[i], `${path}[${i}]`);
        if (err) return err;
      }
      return null;
    }
    case 'object': {
      if (!isPlainObject(value)) return mismatch(path, 'an object', value);
      return validateFields(vd.fields, value, path);
    }
    case 'record': {
      if (!isPlainObject(value)) return mismatch(path, 'an object', value);
      for (const [k, v] of Object.entries(value)) {
        const keyErr = validateValue(vd.key, k, `${path} key`);
        if (keyErr) return keyErr;
        const err = validateValue(vd.value, v, `${path}.${k}`);
        if (err) return err;
      }
      return null;
    }
    case 'union': {
      for (const member of vd.members as GenericValidator[]) {
        if (validateValue(member, value, path) === null) return null;
      }
      return `${path}: ${describe(value)} doesn't match any allowed shape`;
    }
    default:
      return `${path}: unsupported validator kind ${vd.kind}`;
  }
}

function validateFields(
  fields: Record<string, GenericValidator>,
  value: Record<string, unknown>,
  path: string,
): string | null {
  for (const key of Object.keys(value)) {
    if (!(key in fields) && value[key] !== undefined) {
      return `${path}: unexpected field "${key}"`;
    }
  }
  for (const [key, field] of Object.entries(fields)) {
    const fieldValue = value[key];
    if (fieldValue === undefined) {
      if ((field as any).isOptional === 'optional') continue;
      return `${path}.${key} is required`;
    }
    const err = validateValue(field, fieldValue, `${path}.${key}`);
    if (err) return err;
  }
  return null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof ArrayBuffer)
  );
}

function mismatch(path: string, expected: string, value: unknown) {
  return `${path}: expected ${expected}, got ${describe(value)}`;
}

function describe(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  if (typeof value === 'string') {
    return JSON.stringify(value.length > 40 ? value.slice(0, 40) + '…' : value);
  }
  if (typeof value === 'number') return String(value);
  return typeof value;
}
