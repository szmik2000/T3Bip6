import { rt } from "./rt.mjs";
export const localStorage = {
  getItem: (k) => (k in rt.storage ? rt.storage[k] : null),
  setItem: (k, v) => { rt.storage[k] = String(v); },
  removeItem: (k) => { delete rt.storage[k]; },
};
