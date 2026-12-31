// ESLint for the fire web app. Syntax-level rules only: type checking is `tsc` (TypeScript 7). The
// ESLint packages live in ./lint with their own TypeScript 5, because typescript-eslint needs the
// compiler API that TypeScript 7 no longer ships; they are loaded from there.
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const fromLint = createRequire(new URL("./lint/package.json", import.meta.url));
const load = async (name) => (await import(pathToFileURL(fromLint.resolve(name)).href)).default;
const js = await load("@eslint/js");
const globals = await load("globals");
const tseslint = await load("typescript-eslint");

const noNetwork = "fire makes no network requests (connect-src 'none').";
/** Everything that can send a request. The page's policy does not stop WebRTC, so this rule is the only guard for it. */
const network = ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "WebTransport", "RTCPeerConnection", "Worker"];

export default tseslint.config(
  { ignores: ["dist/**", "node_modules/**", "lint/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      globals: { ...globals.browser, ...globals.node },
    },
    rules: {
      // the product promise: the page makes no network requests after load
      "no-restricted-globals": ["error", ...network.map((name) => ({ name, message: noNetwork }))],
      // the same names as a property: window.fetch, new globalThis.WebSocket
      "no-restricted-syntax": [
        "error",
        { selector: `MemberExpression > Identifier.property[name=/^(${network.join("|")})$/]`, message: noNetwork },
      ],
      "no-eval": "error",
      "no-restricted-properties": ["error", { object: "navigator", property: "sendBeacon", message: noNetwork }],
      eqeqeq: ["error", "always"],
      "no-var": "error",
      "prefer-const": "error",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "@typescript-eslint/no-explicit-any": "error",
    },
  },
  {
    // tests and build files run in Node and may read files freely
    files: ["**/*.test.ts", "scripts/**", "*.ts", "*.mjs"],
    rules: { "no-restricted-globals": "off", "no-restricted-syntax": "off" },
  },
);
