export function fault(code, message, status = 400) {
  return Object.assign(new Error(message), { code, status });
}

export function requireValue(condition, code, message, status = 400) {
  if (!condition) throw fault(code, message, status);
}
