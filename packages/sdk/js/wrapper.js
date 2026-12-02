'use strict';

const { mapToSzError } = require('./errors');

function wrapFunction(fn) {
  return function wrapped(...args) {
    try {
      const result = fn.apply(this, args);
      if (result && typeof result.then === 'function') {
        return result.catch((err) => {
          throw mapToSzError(err);
        });
      }
      return result;
    } catch (err) {
      throw mapToSzError(err);
    }
  };
}

function wrapClass(NativeClass, methodNames) {
  for (const name of methodNames) {
    const original = NativeClass.prototype[name];
    if (typeof original !== 'function') {
      continue;
    }
    NativeClass.prototype[name] = wrapFunction(original);
  }
  return NativeClass;
}

// Maps errors thrown by a native constructor. A Proxy keeps the class itself (prototype,
// `instanceof`, static members); only `new` goes through the trap.
function wrapConstructor(NativeClass) {
  return new Proxy(NativeClass, {
    construct(target, args, newTarget) {
      try {
        return Reflect.construct(target, args, newTarget);
      } catch (err) {
        throw mapToSzError(err);
      }
    },
  });
}

module.exports = { wrapFunction, wrapClass, wrapConstructor };
