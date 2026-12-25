# SpecGuard - OpenAPI Breaking-Change Diff (browser demo)

**Live demo: https://loaitayem.github.io/specguard-openapi-diff/**

Paste a released (base) and a candidate (head) OpenAPI 3.0 / 3.1 spec, as YAML or JSON, and see every breaking change straight away. Everything runs in your browser. Your specs are never uploaded, and the page's Content-Security-Policy (`connect-src 'none'`) means it cannot make network requests even by mistake, so unreleased internal APIs are safe to paste.

This is the try-before-you-install companion to the SpecGuard VS Code extension. The demo and the extension share the same OpenAPI parser and diff engine.

## In VS Code: free and Pro

The free extension lints OpenAPI 3.0 and 3.1 files as you type, with line-accurate problems: missing titles, broken local `$ref`, duplicate `operationId`, path parameters that do not match. It runs offline and stays free.

**SpecGuard Pro, $24 once** adds the part that protects your clients:
- the breaking-change diff between two versions of a spec (paths, parameters, request and response schemas, enums), as a table inside VS Code;
- typed DTOs generated from the spec: TypeScript, Zod and Python Pydantic v2;
- Markdown, JSON and SARIF reports for CI.

[Install SpecGuard from the VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=loaitayem.specguard-openapi-diff) · [Buy Pro ($24, one-time)](https://buy.polar.sh/polar_cl_2gtsmDTLnBuYzvAlwm77RkrLO0kyDNIygrZOb28E4xC). Pro activation needs extension version 1.0.2 or later; until the Marketplace shows it, install the [1.0.2 file from Releases](https://github.com/loaitayem/specguard-openapi-diff/releases/tag/v1.0.2) with Install from VSIX. Then run **SpecGuard: Activate / Manage Pro License** and paste the key from your receipt. The only network call Pro makes is the license check with Polar.

## What it does

- **Side-by-side Base / Head editors** with 3 one-click presets: *Breaking API Release* (removed endpoint, removed response field, narrowed enum, new required parameter), *Backward-Compatible Feature Release*, and *Malformed Spec Error*.
- **Live counters** for Breaking, Non-Breaking and Warnings, updated as you type.
- **Filterable change list**: severity buttons plus a text filter; each change shows the method, path, location, rule id (`SG-DIFF-xxx`) and the reason.
- **Markdown changelog**: copy to clipboard or download as `specguard-changelog.md`.
- **Clear errors** for empty, malformed or non-OpenAPI input, with the line number and which side failed.

## Limits

- Findings are static analysis, not a guarantee. Review them before you release.
- Only local `$ref`s are resolved. Inputs over 300,000 characters are rejected.
- Severities follow the extension's rules: removed paths or methods, new required parameters, narrowed enums, removed or retyped response fields and similar are *breaking*; additions are *non-breaking*; deprecations and removed optional items are *warnings*.

## SpecGuard for VS Code

Works offline with zero telemetry. **Free**: OpenAPI 3.0 / 3.1 linting with line-accurate diagnostics. **Pro ($24, one-time)**: the breaking-change diff between specs, TypeScript / Zod / Python Pydantic v2 client DTO codegen, and Markdown / JSON / SARIF reports for CI. The extension is packaged and not yet published; a Marketplace link will be added here upon release.

## Run it locally

No build step and no dependencies. Serve the folder with any static server:

```sh
python3 -m http.server 8080
# open http://127.0.0.1:8080/
```

All asset paths are relative (`./app.js`), so the site also works under a GitHub Pages project path such as `/specguard-openapi-diff/`.

## Develop and test

Node 22 or newer for the tests; Google Chrome for the browser check.

```sh
node --test test/site.test.mjs      # unit, security and hygiene tests
node test/verify-chrome.mjs         # headless Chrome end-to-end, at / and at /specguard-openapi-diff/
node scripts/hygiene.mjs            # prints HYGIENE_CLEAN
node scripts/bundle-core.mjs        # regenerate core-bundle.js from the extension's src/core (see script header)
```

`core-bundle.js` is the canonical copy for this site. It is generated from the extension's parser, linter and diff engine plus `src/glue.js`, with comments and indentation removed and the extension-only webview and SARIF formatters left out. It has no `require()` calls, `eval` or dynamic code. All page DOM is built with `createElement` and `textContent`; the code never assigns HTML strings, so pasted text such as `<img src=x onerror=alert(1)>` is only ever displayed as text.

## AI-assisted development

This project, including its code, tests and documentation, was developed with AI assistance and then checked by automated tests. Read the source before depending on it.

## License

Free to use, not to resell. See `LICENSE`.

## Scan a whole repository

This check is one of the six engines in GuardSuite: EnvGuard, SpecGuard, ActionGuard, DockerGuard, SQLGuard and KubeGuard, run together offline over a repository with CI gates and HTML, SARIF, CSV and JSON reports. Try the free in-browser playground at https://loaitayem.github.io/guardsuite-cli/ or get the Pro command line tool ($29, one-time) at https://loaitayem.itch.io/guardsuite-cli.

© 2026 FABROQ LLC. Terms of use: see [LICENSE](LICENSE).
