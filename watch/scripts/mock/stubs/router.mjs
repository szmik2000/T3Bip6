import { rt } from "./rt.mjs";
export function push(o) { rt.routes.push(["push", o]); }
export function replace(o) { rt.routes.push(["replace", o]); }
export function back() { rt.routes.push(["back"]); }
export function exit() { rt.routes.push(["exit"]); }
export function home() { rt.routes.push(["home"]); }
