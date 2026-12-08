import { rt } from "./rt.mjs";
export function showToast(o) { rt.toasts.push(o && o.content); }
export function onGesture() {}
export function offGesture() {}
export const GESTURE_UP = 1, GESTURE_DOWN = 2, GESTURE_LEFT = 3, GESTURE_RIGHT = 4;
export function createModal() { return { show() {} }; }
