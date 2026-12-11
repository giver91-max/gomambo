/**
 * SEC-12: every admin server action starts with the shared admin check from
 * src/lib/admin-guard.ts. A server action is a POST anyone can send to any
 * page, so neither the middleware nor the /admin layout protects it — and
 * before this rule seven admin actions checked no role at all.
 *
 * Read from the source, not run: the check is that the FIRST thing each
 * exported action awaits is checkAdmin() or requireAdmin() (synchronous input
 * validation may come before it), and that no admin module carries a role
 * check or guard of its own again.
 *
 *   npm run test:card
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const ADMIN_DIR = join(ROOT, "src/app/admin");

/** Admin-only actions that live outside src/app/admin. */
const ADMIN_ACTIONS_ELSEWHERE: { file: string; fn: string }[] = [
  { file: "src/app/dashboard/notifications/actions.ts", fn: "deleteAdminNotification" },
];

/** Admin route handlers: the guard must run before the service role is created. */
const ADMIN_ROUTES = ["src/app/admin/plik/route.ts"];

const GUARD_IMPORT = /import\s*\{[^}]*\b(checkAdmin|requireAdmin)\b[^}]*\}\s*from\s*"@\/lib\/admin-guard"/;
const GUARD_CALL = /^await\s+(checkAdmin|requireAdmin)\s*\(/;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

/** Source without comments, so a commented-out call or an "await" in prose cannot count. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

function isServerModule(source: string): boolean {
  return /^\s*["']use server["'];?/.test(stripComments(source));
}

/**
 * The exported async functions of a module and, for each, the first awaited
 * expression after its declaration. The text after one export up to the next
 * holds its body first, so an action that awaits nothing of its own is
 * reported with whatever a later helper awaits — or with nothing.
 */
function exportedActions(source: string): { name: string; firstAwait: string | null }[] {
  const code = stripComments(source);
  const decl = /export\s+async\s+function\s+(\w+)/g;
  const starts = [...code.matchAll(decl)];
  return starts.map((match, i) => {
    const from = match.index! + match[0].length;
    const to = i + 1 < starts.length ? starts[i + 1].index! : code.length;
    const chunk = code.slice(from, to);
    const at = chunk.search(/\bawait\b/);
    return { name: match[1], firstAwait: at < 0 ? null : chunk.slice(at, at + 40).replace(/\s+/g, " ") };
  });
}

const adminServerModules = walk(ADMIN_DIR)
  .filter((path) => /\.(ts|tsx)$/.test(path))
  .filter((path) => isServerModule(readFileSync(path, "utf8")));

test("the admin server modules are found", () => {
  // A walk that finds nothing would make every check below pass vacuously.
  assert.ok(adminServerModules.length >= 14, `only ${adminServerModules.length} found`);
  assert.ok(adminServerModules.some((p) => p.endsWith("admin/cars/actions.ts")));
});

for (const path of adminServerModules) {
  const file = relative(ROOT, path);
  const source = readFileSync(path, "utf8");

  test(`${file}: imports the shared guard and has no check of its own`, () => {
    assert.match(source, GUARD_IMPORT);
    const code = stripComments(source);
    assert.doesNotMatch(code, /function\s+(requireAdmin|checkAdmin|isAdmin|adminGate|sessionClient)\b/);
    assert.doesNotMatch(code, /role\s*[!=]==\s*["']admin["']/);
  });

  const actions = exportedActions(source);
  test(`${file}: exports at least one action`, () => {
    assert.ok(actions.length > 0);
  });
  for (const { name, firstAwait } of actions) {
    test(`${file}: ${name} starts with the admin guard`, () => {
      assert.ok(firstAwait !== null, `${name} awaits nothing`);
      assert.match(firstAwait, GUARD_CALL, `${name} first awaits: ${firstAwait}`);
    });
  }
}

for (const { file, fn } of ADMIN_ACTIONS_ELSEWHERE) {
  test(`${file}: ${fn} starts with the admin guard`, () => {
    const source = readFileSync(join(ROOT, file), "utf8");
    assert.match(source, GUARD_IMPORT);
    const action = exportedActions(source).find((a) => a.name === fn);
    assert.ok(action, `${fn} not found`);
    assert.ok(action.firstAwait !== null, `${fn} awaits nothing`);
    assert.match(action.firstAwait, GUARD_CALL, `${fn} first awaits: ${action.firstAwait}`);
  });
}

for (const file of ADMIN_ROUTES) {
  test(`${file}: checks the admin before using the service role`, () => {
    const code = stripComments(readFileSync(join(ROOT, file), "utf8"));
    assert.match(code, GUARD_IMPORT);
    const guard = code.search(/await\s+checkAdmin\s*\(/);
    const serviceRole = code.search(/createAdminClient\s*\(/);
    assert.ok(guard >= 0, "no checkAdmin() call");
    assert.ok(serviceRole < 0 || guard < serviceRole, "createAdminClient() before checkAdmin()");
  });
}

test("the guard helpers themselves exist where the actions import them from", () => {
  const guard = readFileSync(join(ROOT, "src/lib/admin-guard.ts"), "utf8");
  assert.match(guard, /export\s+async\s+function\s+checkAdmin\s*\(/);
  assert.match(guard, /export\s+async\s+function\s+requireAdmin\s*\(/);
  // The same aal2 rule as is_admin(): a role alone is not enough.
  assert.match(guard, /sessionPassesMfa\s*\(/);
});

test("no second admin guard module (require-admin.ts) was added", () => {
  assert.throws(() => statSync(join(ROOT, "src/lib/require-admin.ts")));
});
