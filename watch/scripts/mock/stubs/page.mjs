import { rt } from "./rt.mjs";
export function scrollTo({ y }) { rt.scrollTop = y; }
export function getScrollTop() { return rt.scrollTop; }
