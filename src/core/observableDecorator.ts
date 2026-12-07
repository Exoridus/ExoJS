import { Observable } from './Observable';

/**
 * Observe an instance auto-accessor using standard decorators:
 * `@observable accessor health = 100`. The property reads as its ordinary
 * value. Public and private instance accessors are supported; fields, static
 * members, getter-only properties and legacy decorators are rejected.
 * Auto-accessors live on the prototype and are not enumerable own data fields.
 */
export const observable = <This extends object, Value>(
  _target: ClassAccessorDecoratorTarget<This, Value>,
  context: ClassAccessorDecoratorContext<This, Value> & { readonly static: false },
): ClassAccessorDecoratorResult<This, Value> => {
  if (context.kind !== 'accessor' || context.static) {
    throw new TypeError('@observable supports instance auto-accessors only.');
  }

  const cells = new WeakMap<This, Observable<Value>>();

  const cellFor = (instance: This): Observable<Value> => {
    const cell = cells.get(instance);

    if (cell === undefined) {
      throw new TypeError(`@observable ${String(context.name)} was accessed before its initializer ran.`);
    }

    return cell;
  };

  return {
    init(this: This, value: Value): Value {
      cells.set(this, new Observable(value));

      return value;
    },
    get(this: This): Value {
      return cellFor(this).value;
    },
    set(this: This, value: Value): void {
      cellFor(this).value = value;
    },
  };
};
