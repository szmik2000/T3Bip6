export function BasePage(opts) {
  opts.request = function (req) { return globalThis.__mockRequest(req); };
  opts.onFile = () => {};
  opts.offFile = () => {};
  return opts;
}
