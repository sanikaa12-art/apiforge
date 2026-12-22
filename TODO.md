# APIForge — TODO (prioritized)

Ordered by value. All core features, tests and the production build, Docker and CI are done; see PROJECT_STATUS.md.

## P1 — Deployment (needs owner approval + free Render account)
1. Deploy via `render.yaml` (free plans), set ENCRYPTION_KEY + CORS_ORIGIN.

## P2 — Optional enhancements (only if budget allows)
- Optional: Claude generation (`AI_PROVIDER=claude`) once API credits are available.
- Seed demo data inside the Docker stack (compile seed.ts into dist).
- Multipart/form-data request bodies.
- External `$ref` resolution in OpenAPI import.
- Team workspaces / sharing.

## Known limitations — test generator
Each of these can make a generated test fail on a correct API, or pass without checking what it claims to.
- **`pattern` is ignored.** A field with `pattern: "^[A-Z]{3}$"` still gets `"sample"`, and the length boundary tests send `"aaa"`. One invalid field can get the whole request rejected and hide bugs in other fields. Needs its own change.
- **`minItems` is ignored.** Example arrays always contain one item.
- **`multipleOf` is ignored.** `minimum: 10, multipleOf: 10` gives 11.
- **Unicode and SQL/XSS tests ignore `maxLength`.** On a short field the payload is rejected for its length, so its content is never tested.
- **"Empty field should be rejected" is a guess.** It runs for required strings without `minLength`, although the spec allows an empty string there, so a correct API can fail it.
- **OpenAPI 3.1 numeric exclusive limits are ignored.** `exclusiveMinimum: 18` gets no boundary tests, and the example value can break the limit.
- **The default limit of 12 tests per endpoint can drop boundary tests.** On endpoints with several fields, the first fields use up the edge-case slots. Raising the limit to 25 helps; the order of edge tests should be reviewed.
