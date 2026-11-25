// Lets the node tests import the app's TypeScript modules as the app does:
// src/lib/card uses extensionless relative imports (resolved by the bundler
// and tsc), which Node's ESM loader refuses. This resolve hook retries such
// a specifier with ".ts". Run the tests with `npm run test:card`, i.e.:
//
//   node --experimental-strip-types --disable-warning=MODULE_TYPELESS_PACKAGE_JSON \
//     --import ./scripts/tests/register.mjs --test scripts/tests/*.test.mts
//
// (Node ≥ 22.6; from Node 23.6 type stripping is on by default and the flag
// is a no-op.)
import { register } from "node:module";

register(
  "data:text/javascript," +
    encodeURIComponent(`
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context);
  } catch (err) {
    const relative = specifier.startsWith("./") || specifier.startsWith("../");
    if (relative && !/\\.[cm]?[jt]sx?$/.test(specifier) && err && err.code === "ERR_MODULE_NOT_FOUND") {
      return next(specifier + ".ts", context);
    }
    throw err;
  }
}
`),
  import.meta.url
);
