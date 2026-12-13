// A character sheet save sends only what the user changed: a list of
// { path: ['derivedAttributes', 'hitPoints', 'current'], value: 7 }.
// The server applies the list to the stored sheet, so two people editing
// different fields of one sheet don't overwrite each other.
// Arrays (weapons, gear, skill specialties...) are changed as a whole.

const MAX_CHANGES = 500;
const MAX_PATH_DEPTH = 8;
const MAX_KEY_LENGTH = 200;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isValidKey = (key) =>
  typeof key === 'string' && key.length > 0 && key.length <= MAX_KEY_LENGTH && !FORBIDDEN_KEYS.has(key);

// Returns an error message, or null if the list is well-formed
export const validateChanges = (changes) => {
  if (!Array.isArray(changes)) return 'Changes must be an array';
  if (changes.length === 0) return 'No changes';
  if (changes.length > MAX_CHANGES) return 'Too many changes';

  for (const change of changes) {
    if (!isPlainObject(change)) return 'Each change must be an object';
    const { path, value } = change;
    if (!Array.isArray(path) || path.length === 0 || path.length > MAX_PATH_DEPTH) {
      return 'Each change needs a path of 1 to 8 keys';
    }
    if (!path.every(isValidKey)) return 'Invalid key in change path';
    if (value === undefined) return 'Each change needs a value';
  }

  return null;
};

// Returns a copy of data with the changes applied; data itself is not modified
export const applyChanges = (data, changes) => {
  const result = structuredClone(isPlainObject(data) ? data : {});

  for (const { path, value } of changes) {
    let target = result;
    for (const key of path.slice(0, -1)) {
      if (!isPlainObject(target[key])) {
        target[key] = {};
      }
      target = target[key];
    }
    target[path[path.length - 1]] = structuredClone(value);
  }

  return result;
};
