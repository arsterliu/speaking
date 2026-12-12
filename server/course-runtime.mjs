// Stable execution contract, deliberately independent of source text and formatting.
// This identifier names the currently published runtime. Change it only for an
// incompatible execution contract; content and speech keep their own signatures.
export const courseRuntimeHash = 'f124575e987a1405af6ff87ffbae8db524a7b822367e4d65268eb78a24b33125';
export const isCourseRuntimeCompatible = hash => hash === courseRuntimeHash;
